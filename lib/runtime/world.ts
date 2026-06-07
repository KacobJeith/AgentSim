import "server-only";
import {
  DEFAULT_LANE_COUNT,
  SPEED_MAX,
  randomBaseSpeed,
  speedColor,
  TOUCH_MS,
  RUN_COOLDOWN_MS,
  type StateSnapshot,
  type RouteSnapshot,
} from "@/lib/sim/constants";
import type { CompiledExpr } from "@/lib/runtime/expr";

// ── Live entities (in-memory; never persisted per tick) ──────────────────────
export type Run = {
  seq: number;
  baseSpeed: number; // progress/sec
  progress: number; // 0..1
  startedAt: number; // epoch ms
  attributes: Record<string, number>;
  doomed: boolean; // injected to fail on completion
};

export type Lane = {
  index: number;
  label: string;
  status: "ACTIVE" | "HELD" | "CLOSED";
  run: Run;
  count: number;
  cooldownUntil?: number; // epoch ms; while set+future the lane is idle between runs
  parkedFail?: boolean; // finished as FAILED and parked at the line until an agent clears the flag
};

export type Effect = {
  id: string;
  agentId: string;
  kind: "speed" | "hold" | "flag";
  routeIndex: number;
  runSeq: number;
  factor?: number;
  color?: string;
  until?: number; // for timed holds (blockage)
};

export type RuntimeAgent = {
  id: string;
  ownerUserId: string;
  name: string;
  color: string;
  status: "DRAFT" | "ACTIVE" | "PAUSED" | "DECOMMISSIONED";
  triggerType: "MONITOR" | "EVENT" | "SCHEDULE";
  triggerConfig: Record<string, unknown>;
  spec: { summary?: string; actions: AgentAction[] };
  capability: "READ" | "WRITE" | "READ_WRITE";
  canDefineData: boolean;
  // scheduler bookkeeping
  lastEvalAt: number;
  lastFireAt: number;
  eventCursor: string | null;
  appliedRuns: Set<string>; // `${routeIndex}:${runSeq}` already acted on
};

export type AgentAction =
  | { type: "tool"; tool: string; args: Record<string, unknown> }
  | { type: "generate"; prompt: string; into: { tool: string; field: string; args: Record<string, unknown> } };

export type CompiledField = {
  id: string;
  key: string;
  entity: string;
  type: string;
  compute: "ON_RUN_START" | "EACH_TICK" | "ON_EVENT" | "MANUAL";
  expr: CompiledExpr;
};

export type DomainCompletion = {
  routeIndex: number;
  runSeq: number;
  baseSpeed: number;
  outcome: "DELIVERED" | "FAILED";
  attributes: Record<string, number>;
};

type World = {
  laneCount: number;
  lanes: Lane[];
  effects: Effect[];
  agents: Map<string, RuntimeAgent>;
  fields: CompiledField[];
  touch: ({ color: string; at: number } | null)[];
  warnUntil: number[];
  failFlash: number[];
  failHold: boolean[]; // persistent per-lane failure flag; only an agent clears it (never time-based)
  running: boolean;
  paused: boolean;
  speedMul: number;
  totalDelivered: number;
  completionTimes: number[];
  metrics: StateSnapshot["metrics"];
  initialized: boolean;
  lastTickAt: number; // epoch ms of the last integration tick; lets snapshot() extrapolate to now
};

const g = globalThis as unknown as { __simWorld?: World };

function makeRun(seq: number): Run {
  return {
    seq,
    baseSpeed: randomBaseSpeed(),
    progress: Math.random() * 0.5,
    startedAt: Date.now(),
    attributes: {},
    doomed: false,
  };
}

function buildLanes(n: number): Lane[] {
  const lanes: Lane[] = [];
  for (let i = 0; i < n; i++) {
    lanes.push({
      index: i,
      label: `RT-${String(i).padStart(3, "0")}`,
      status: "ACTIVE",
      run: makeRun(1),
      count: 0,
    });
  }
  return lanes;
}

export function getWorld(): World {
  if (!g.__simWorld) {
    const n = DEFAULT_LANE_COUNT;
    g.__simWorld = {
      laneCount: n,
      lanes: buildLanes(n),
      effects: [],
      agents: new Map(),
      fields: [],
      touch: new Array(n).fill(null),
      warnUntil: new Array(n).fill(0),
      failFlash: new Array(n).fill(0),
      failHold: new Array(n).fill(false),
      running: false,
      paused: false,
      speedMul: 1,
      totalDelivered: 0,
      completionTimes: [],
      metrics: { delivered: 0, throughput: 0, avgSpeed: 1, activeAgents: 0 },
      initialized: false,
      lastTickAt: Date.now(),
    };
  }
  // Backfill fields added after a long-lived world was first created (the world
  // persists on globalThis across dev HMR and requests, so a hot-reload won't
  // re-run the initializer above). Without this, newly-added arrays read as
  // undefined and crash snapshot()/tick().
  const w = g.__simWorld;
  if (!w.failHold || w.failHold.length !== w.laneCount) w.failHold = new Array(w.laneCount).fill(false);
  return w;
}

// ── effect math ──────────────────────────────────────────────────────────────
function activeEffectsOn(w: World, idx: number, runSeq: number): Effect[] {
  const now = Date.now();
  return w.effects.filter(
    (e) =>
      e.routeIndex === idx &&
      e.runSeq === runSeq &&
      (e.until == null || e.until > now),
  );
}

export function laneMultiplier(w: World, idx: number): number {
  const lane = w.lanes[idx];
  if (!lane) return 1;
  let m = 1;
  for (const e of activeEffectsOn(w, idx, lane.run.seq)) {
    if (e.kind === "speed" && e.factor != null) m *= e.factor;
  }
  return m;
}

export function laneHeld(w: World, idx: number): boolean {
  const lane = w.lanes[idx];
  if (!lane) return false;
  if (lane.status === "CLOSED") return true;
  return activeEffectsOn(w, idx, lane.run.seq).some((e) => e.kind === "hold");
}

export function effectiveSpeed(w: World, idx: number): number {
  const lane = w.lanes[idx];
  if (!lane) return 0;
  if (laneHeld(w, idx)) return 0;
  return lane.run.baseSpeed * laneMultiplier(w, idx);
}

// ── field evaluation ─────────────────────────────────────────────────────────
function fieldContext(w: World, lane: Lane): Record<string, number> {
  const eff = effectiveSpeed(w, lane.index);
  return {
    startedAt: lane.run.startedAt,
    now: Date.now(),
    progress: lane.run.progress,
    baseSpeed: lane.run.baseSpeed,
    effectiveSpeed: eff,
    distanceTotal: 1,
    distanceRemaining: Math.max(0, 1 - lane.run.progress),
    seq: lane.run.seq,
  };
}

function computeFields(w: World, lane: Lane, when: "ON_RUN_START" | "EACH_TICK") {
  if (!w.fields.length) return;
  const ctx = fieldContext(w, lane);
  for (const f of w.fields) {
    if (f.entity !== "RouteRun") continue;
    if (f.compute !== when) continue;
    try {
      const v = f.expr.eval(ctx);
      if (Number.isFinite(v)) lane.run.attributes[f.key] = v;
    } catch {
      /* skip bad field this tick */
    }
  }
}

export function setCompiledFields(fields: CompiledField[]) {
  const w = getWorld();
  w.fields = fields;
  // (re)compute ON_RUN_START fields for current runs so monitors have a baseline
  for (const lane of w.lanes) computeFields(w, lane, "ON_RUN_START");
}

// ── tick ─────────────────────────────────────────────────────────────────────
export function tick(dt: number): { completions: DomainCompletion[] } {
  const w = getWorld();
  const completions: DomainCompletion[] = [];
  w.lastTickAt = Date.now();
  if (w.paused) {
    recomputeMetrics(w);
    return { completions };
  }
  const now = w.lastTickAt;
  // prune expired timed effects
  w.effects = w.effects.filter((e) => e.until == null || e.until > now);

  let spSum = 0;
  for (const lane of w.lanes) {
    // Parked after a failed delivery: the lane holds at the finish line and the
    // cooldown does NOT run while the failure flag is raised. The sim checks
    // every tick; only once an agent has removed the flag does the cooldown
    // begin, after which the lane proceeds to restart naturally.
    if (lane.parkedFail) {
      if (w.failHold[lane.index]) continue; // flag still up — stay parked, no cooldown yet
      lane.parkedFail = false; // an agent cleared the flag → release the lane into cooldown
      lane.cooldownUntil = now + RUN_COOLDOWN_MS;
      continue; // idle through the freshly started cooldown
    }
    // Cooldown: lane sits idle after a completed run; the next run only
    // initializes once RUN_COOLDOWN_MS has elapsed.
    if (lane.cooldownUntil != null) {
      if (now < lane.cooldownUntil) continue; // still idle — no motion, no avg-speed contribution
      const nextSeq = lane.run.seq + 1;
      lane.run = makeRun(nextSeq);
      lane.run.progress = 0;
      computeFields(w, lane, "ON_RUN_START");
      lane.cooldownUntil = undefined;
    }
    if (!laneHeld(w, lane.index)) {
      const eff = effectiveSpeed(w, lane.index);
      lane.run.progress += eff * w.speedMul * dt;
      computeFields(w, lane, "EACH_TICK");
      if (lane.run.progress >= 1) {
        const outcome: "DELIVERED" | "FAILED" = lane.run.doomed ? "FAILED" : "DELIVERED";
        if (outcome === "DELIVERED") {
          lane.count++;
          w.totalDelivered++;
          w.completionTimes.push(now);
        } else {
          w.failFlash[lane.index] = now + 1600; // transient red flash (visual only)
          w.failHold[lane.index] = true; // persistent flag — only an agent clears it
        }
        completions.push({
          routeIndex: lane.index,
          runSeq: lane.run.seq,
          baseSpeed: lane.run.baseSpeed,
          outcome,
          attributes: { ...lane.run.attributes },
        });
        // end this run, clear its effects, then idle the lane until the next
        // run reinitializes (deferred to the cooldown expiry above).
        const oldSeq = lane.run.seq;
        w.effects = w.effects.filter(
          (e) => !(e.routeIndex === lane.index && e.runSeq === oldSeq),
        );
        if (lane.status === "HELD") lane.status = "ACTIVE";
        lane.run.progress = 1; // park at the finish line for the idle window
        if (outcome === "DELIVERED") {
          // Successful runs idle straight into the cooldown, then restart.
          lane.cooldownUntil = now + RUN_COOLDOWN_MS;
        } else {
          // Failed runs park until an agent removes the failure flag; the
          // cooldown only starts afterwards (handled at the top of the loop).
          lane.parkedFail = true;
        }
      }
    }
    spSum += Math.min(1.4, effectiveSpeed(w, lane.index) / SPEED_MAX);
  }

  recomputeMetrics(w, spSum);
  return { completions };
}

function recomputeMetrics(w: World, spSum?: number) {
  const now = Date.now();
  w.completionTimes = w.completionTimes.filter((t) => now - t < 5000);
  let sum = spSum;
  if (sum == null) {
    sum = 0;
    for (const lane of w.lanes) sum += Math.min(1.4, effectiveSpeed(w, lane.index) / SPEED_MAX);
  }
  let active = 0;
  for (const a of w.agents.values()) if (a.status === "ACTIVE") active++;
  w.metrics = {
    delivered: w.totalDelivered,
    throughput: Math.round((w.completionTimes.length / 5) * 60),
    avgSpeed: w.laneCount ? sum / w.laneCount : 1,
    activeAgents: active,
  };
}

// ── snapshot ─────────────────────────────────────────────────────────────────
export function snapshot(): StateSnapshot {
  const w = getWorld();
  const now = Date.now();
  const routes: RouteSnapshot[] = w.lanes.map((lane) => {
    const idx = lane.index;
    const eff = effectiveSpeed(w, idx);
    const mult = laneMultiplier(w, idx);
    const held = laneHeld(w, idx);
    const cooldown = lane.cooldownUntil != null && now < lane.cooldownUntil;
    const warn = w.warnUntil[idx] > now;
    // Time-consistent progress: integrate forward from the last tick to `now`
    // at the lane's current velocity so the client receives a fresh position
    // rather than one that's up to a full tick stale (removes periodic shifts).
    const sinceTick = Math.min(1.5, Math.max(0, (now - w.lastTickAt) / 1000));
    const moving = !w.paused && !held && !cooldown;
    const liveProgress = moving
      ? Math.min(1, lane.run.progress + eff * w.speedMul * sinceTick)
      : lane.run.progress;
    const tch = w.touch[idx] && now - w.touch[idx]!.at < TOUCH_MS ? w.touch[idx] : null;
    // Influencers ordered newest-first: index 0 is the current "display owner"
    // (the most recent agent to act on this route). Agents commonly respond to
    // one another (A flags → B reassigns), so a route can have several; the
    // latest becomes the owner while all remain attributed.
    const influencers = new Map<string, RuntimeAgent>();
    for (let k = w.effects.length - 1; k >= 0; k--) {
      const e = w.effects[k];
      if (e.routeIndex === idx && e.runSeq === lane.run.seq && !influencers.has(e.agentId)) {
        const a = w.agents.get(e.agentId);
        if (a) influencers.set(a.id, a);
      }
    }
    return {
      index: idx,
      label: lane.label,
      status: lane.status,
      progress: liveProgress,
      baseSpeed: lane.run.baseSpeed,
      effectiveSpeed: eff,
      speedPct: Math.round((eff / SPEED_MAX) * 100),
      multiplier: mult,
      count: lane.count,
      warn,
      failedFlash: w.failFlash[idx] > now,
      failHold: w.failHold[idx],
      touch: tch ? { color: tch.color, at: tch.at } : null,
      cooldown,
      influences: [...influencers.values()].map((a) => ({
        agentId: a.id,
        color: a.color,
        name: a.name,
      })),
    };
  });
  return {
    running: w.running,
    paused: w.paused,
    speedMul: w.speedMul,
    laneCount: w.laneCount,
    now,
    metrics: w.metrics,
    routes,
  };
}

// helper used by speed-color consumers on the server (e.g. labels)
export { speedColor };

// ── mutations (called by tools + scheduler) ──────────────────────────────────
let _eid = 0;
const newEffectId = () => `e${++_eid}`;

export function resolveTargets(spec: string): number[] {
  const w = getWorld();
  const n = w.laneCount;
  const idx = [...Array(n).keys()];
  spec = (spec || "all").toString().trim().toLowerCase();
  if (spec === "all") return idx;
  if (spec === "even") return idx.filter((i) => i % 2 === 0);
  if (spec === "odd") return idx.filter((i) => i % 2 === 1);
  const m = spec.match(/^(slowest|fastest|random|range|lane|list):(.+)$/);
  if (!m) return idx;
  const [, kind, rest] = m;
  if (kind === "slowest" || kind === "fastest") {
    const k = Math.max(1, Math.min(n, parseInt(rest) || 1));
    const sorted = idx.slice().sort((a, b) => effectiveSpeed(w, a) - effectiveSpeed(w, b));
    return kind === "slowest" ? sorted.slice(0, k) : sorted.slice(-k);
  }
  if (kind === "random") {
    const k = Math.max(1, Math.min(n, parseInt(rest) || 1));
    return idx.slice().sort(() => Math.random() - 0.5).slice(0, k);
  }
  if (kind === "range") {
    const mm = rest.match(/(\d+)\s*-\s*(\d+)/);
    if (mm) {
      const a = +mm[1], b = +mm[2];
      return idx.filter((i) => i >= Math.min(a, b) && i <= Math.max(a, b));
    }
  }
  if (kind === "lane") {
    const i = parseInt(rest);
    return i >= 0 && i < n ? [i] : [];
  }
  if (kind === "list") return rest.split(",").map((s) => parseInt(s)).filter((i) => i >= 0 && i < n);
  return idx;
}

export function touchLane(idx: number, color: string) {
  const w = getWorld();
  if (idx >= 0 && idx < w.laneCount) w.touch[idx] = { color, at: Date.now() };
}
export function raiseWarning(idx: number, ms = 4500) {
  const w = getWorld();
  if (idx >= 0 && idx < w.laneCount) w.warnUntil[idx] = Date.now() + ms;
}

export function currentRunSeq(idx: number): number {
  return getWorld().lanes[idx]?.run.seq ?? 0;
}
export function laneAttributes(idx: number): Record<string, number> {
  return getWorld().lanes[idx]?.run.attributes ?? {};
}

export function applySpeedEffect(agentId: string, idx: number, factor: number, color?: string, replace = false) {
  const w = getWorld();
  const lane = w.lanes[idx];
  if (!lane) return;
  // An absolute set (replace=true) drops any prior speed effect on this run so the
  // new factor fully overwrites it. Without this, speed effects stack
  // multiplicatively and a factor of 0 becomes an absorbing zero that no later
  // intervention can recover.
  if (replace) {
    w.effects = w.effects.filter((e) => !(e.kind === "speed" && e.routeIndex === idx && e.runSeq === lane.run.seq));
  }
  w.effects.push({ id: newEffectId(), agentId, kind: "speed", routeIndex: idx, runSeq: lane.run.seq, factor, color });
  touchLane(idx, color ?? w.agents.get(agentId)?.color ?? "#3fdcff");
}
export function applyHold(agentId: string, idx: number, durationMs?: number, color?: string) {
  const w = getWorld();
  const lane = w.lanes[idx];
  if (!lane) return;
  lane.status = "HELD";
  w.effects.push({
    id: newEffectId(),
    agentId,
    kind: "hold",
    routeIndex: idx,
    runSeq: lane.run.seq,
    until: durationMs ? Date.now() + durationMs : undefined,
    color,
  });
  touchLane(idx, color ?? w.agents.get(agentId)?.color ?? "#3fdcff");
}
export function releaseHold(agentId: string, idx: number) {
  const w = getWorld();
  const lane = w.lanes[idx];
  if (!lane) return;
  w.effects = w.effects.filter((e) => !(e.kind === "hold" && e.routeIndex === idx));
  if (lane.status === "HELD") lane.status = "ACTIVE";
  touchLane(idx, w.agents.get(agentId)?.color ?? "#3fdcff");
}
export function applyFlag(agentId: string, idx: number, color?: string) {
  const w = getWorld();
  const lane = w.lanes[idx];
  if (!lane) return;
  w.effects.push({ id: newEffectId(), agentId, kind: "flag", routeIndex: idx, runSeq: lane.run.seq, color });
  touchLane(idx, color ?? w.agents.get(agentId)?.color ?? "#3fdcff");
}
export function markFailure(agentId: string, idx: number) {
  const w = getWorld();
  const lane = w.lanes[idx];
  if (!lane) return;
  lane.run.doomed = true;
  touchLane(idx, w.agents.get(agentId)?.color ?? "#ff5b5b");
}
/**
 * Remove the failure flag a failed delivery left on a route. This is the only
 * way the flag clears — it never expires on its own. While the flag is up the
 * lane stays parked at the finish line; once an agent clears it the next tick
 * starts the cooldown and the route restarts naturally.
 */
export function clearFailure(agentId: string, idx: number): boolean {
  const w = getWorld();
  if (idx < 0 || idx >= w.laneCount) return false;
  if (!w.failHold[idx]) return false; // nothing to clear
  w.failHold[idx] = false; // drop the flag; tick() picks it up and begins cooldown
  w.failFlash[idx] = 0; // clean the transient flash too
  touchLane(idx, w.agents.get(agentId)?.color ?? "#3fdcff");
  return true;
}
export function cancelRun(agentId: string, idx: number) {
  // fail the current run immediately by pushing progress to completion as doomed
  const w = getWorld();
  const lane = w.lanes[idx];
  if (!lane) return;
  lane.run.doomed = true;
  lane.run.progress = 1; // will be finalized as FAILED next tick
  touchLane(idx, w.agents.get(agentId)?.color ?? "#ff5b5b");
}

export function clearAgentEffects(agentId: string) {
  const w = getWorld();
  w.effects = w.effects.filter((e) => e.agentId !== agentId);
}

// ── agent registry ───────────────────────────────────────────────────────────
export function upsertRuntimeAgent(a: Omit<RuntimeAgent, "lastEvalAt" | "lastFireAt" | "eventCursor" | "appliedRuns">) {
  const w = getWorld();
  const existing = w.agents.get(a.id);
  if (existing) {
    Object.assign(existing, a);
  } else {
    w.agents.set(a.id, {
      ...a,
      lastEvalAt: 0,
      lastFireAt: 0,
      eventCursor: null,
      appliedRuns: new Set(),
    });
  }
}
export function removeRuntimeAgent(id: string) {
  const w = getWorld();
  clearAgentEffects(id);
  w.agents.delete(id);
}
export function setRuntimeAgentStatus(id: string, status: RuntimeAgent["status"]) {
  const a = getWorld().agents.get(id);
  if (a) a.status = status;
}

// ── controls / tweaks ────────────────────────────────────────────────────────
export function setRunning(v: boolean) {
  getWorld().running = v;
}
export function setPaused(v: boolean) {
  getWorld().paused = v;
}
export function setSpeedMul(v: number) {
  getWorld().speedMul = v;
}
export function setLaneCount(n: number) {
  const w = getWorld();
  n = Math.max(1, Math.floor(n));
  if (n === w.laneCount) return;
  w.laneCount = n;
  w.lanes = buildLanes(n);
  w.effects = [];
  w.touch = new Array(n).fill(null);
  w.warnUntil = new Array(n).fill(0);
  w.failFlash = new Array(n).fill(0);
  w.failHold = new Array(n).fill(false);
  for (const a of w.agents.values()) a.appliedRuns = new Set();
  for (const lane of w.lanes) computeFields(w, lane, "ON_RUN_START");
}

/**
 * Reset the simulation to a fresh start — regenerate all lanes/runs, clear active
 * interventions and visual state, and zero out lifetime metrics — while KEEPING
 * deployed agents loaded (their `appliedRuns` bookkeeping is cleared so triggers
 * can fire again on the new runs). Lane count is preserved.
 */
export function restartWorld() {
  const w = getWorld();
  const n = w.laneCount;
  w.lanes = buildLanes(n);
  w.effects = [];
  w.touch = new Array(n).fill(null);
  w.warnUntil = new Array(n).fill(0);
  w.failFlash = new Array(n).fill(0);
  w.failHold = new Array(n).fill(false);
  w.totalDelivered = 0;
  w.completionTimes = [];
  w.metrics = { delivered: 0, throughput: 0, avgSpeed: 1, activeAgents: w.metrics.activeAgents };
  w.lastTickAt = Date.now();
  for (const a of w.agents.values()) a.appliedRuns = new Set();
  for (const lane of w.lanes) computeFields(w, lane, "ON_RUN_START");
}
