import "server-only";
import { prisma } from "@/lib/db";
import { authContextForUser, type AuthContext } from "@/lib/auth/context";
import { TOOLS } from "@/lib/tools";
import { getGeminiClient, getGeminiModel, hasGemini } from "@/lib/agent/client";
import { logActivity } from "@/lib/runtime/persist";
import { tagOf } from "@/lib/runtime/registry";
import {
  getWorld,
  tick as tickWorld,
  resolveTargets,
  effectiveSpeed,
  type RuntimeAgent,
  type AgentAction,
  type DomainCompletion,
} from "@/lib/runtime/world";
import { SPEED_MAX } from "@/lib/sim/constants";

const g = globalThis as unknown as {
  __simScheduler?: { interval: ReturnType<typeof setInterval> | null; routeIds: Map<number, string>; lastTick: number; ticking: boolean };
};

function state() {
  if (!g.__simScheduler) g.__simScheduler = { interval: null, routeIds: new Map(), lastTick: Date.now(), ticking: false };
  return g.__simScheduler;
}

// Default ETA-slip tolerance: a route running >15% slower than its plan (so its
// ETA drifts past projection) trips the trigger. A held/zero-speed route slips
// without bound and always fires.
const ETA_SLIP_DEFAULT = 0.15;

export async function startScheduler() {
  const s = state();
  if (s.interval) return;
  // cache route index → id for persistence
  try {
    const routes = await prisma.route.findMany({ select: { id: true, index: true } });
    s.routeIds = new Map(routes.map((r) => [r.index, r.id]));
  } catch {
    /* routes may not be seeded yet */
  }
  getWorld().running = true;
  s.lastTick = Date.now();
  const period = Number(process.env.SIM_TICK_MS ?? 500);
  s.interval = setInterval(() => void onTick(), period);
}

export function stopScheduler() {
  const s = state();
  if (s.interval) clearInterval(s.interval);
  s.interval = null;
  getWorld().running = false;
}

async function onTick() {
  const s = state();
  if (s.ticking) return; // never overlap
  s.ticking = true;
  try {
    const now = Date.now();
    const dt = Math.min(1.5, (now - s.lastTick) / 1000 || 0);
    s.lastTick = now;

    const { completions } = tickWorld(dt);
    if (completions.length) await persistCompletions(completions);

    const w = getWorld();
    if (w.paused) return;
    for (const agent of w.agents.values()) {
      if (agent.status !== "ACTIVE") continue;
      try {
        if (agent.triggerType === "MONITOR") await runMonitor(agent, now);
        else if (agent.triggerType === "SCHEDULE") await runSchedule(agent, now);
        else if (agent.triggerType === "EVENT") await runEvent(agent, now);
      } catch {
        /* one bad agent must not stop the tick */
      }
    }
  } finally {
    s.ticking = false;
  }
}

// ── completions → DB (events, runs, analytics) ───────────────────────────────
async function persistCompletions(completions: DomainCompletion[]) {
  const s = state();
  const w = getWorld();
  for (const c of completions) {
    const routeId = s.routeIds.get(c.routeIndex);
    // free per-run bookkeeping regardless of DB availability
    for (const a of w.agents.values()) {
      for (const key of [...a.appliedRuns]) if (key.startsWith(`${c.routeIndex}:`)) a.appliedRuns.delete(key);
    }
    if (!routeId) continue;
    try {
      await prisma.routeRun.create({
        data: {
          routeId,
          seq: c.runSeq,
          baseSpeed: c.baseSpeed,
          outcome: c.outcome,
          attributes: c.attributes,
          endedAt: new Date(),
        },
      });
      await prisma.intervention.updateMany({
        where: { routeId, runSeq: c.runSeq, active: true },
        data: { active: false },
      });
      if (c.outcome === "FAILED") {
        await prisma.simEvent.create({ data: { type: "FAILED", routeId, runSeq: c.runSeq, payload: {} } });
        await logActivity({ color: "#ff5b5b", tag: "SIM", text: `route ${pad(c.routeIndex)} delivery FAILED`, level: "ALERT" });
      }
      await prisma.route.update({ where: { id: routeId }, data: { currentRunSeq: c.runSeq + 1 } }).catch(() => {});
    } catch {
      /* ignore persistence hiccups */
    }
  }
}

// ── trigger evaluators ───────────────────────────────────────────────────────
async function runMonitor(agent: RuntimeAgent, now: number) {
  const evalEvery = num(agent.triggerConfig.evalEveryMs, 1500);
  if (now - agent.lastEvalAt < evalEvery) return;
  agent.lastEvalAt = now;

  const condition = String(agent.triggerConfig.condition ?? "pace_below");
  const value = num(agent.triggerConfig.value, 0.33);
  const targets = matchMonitor(condition, value);

  const ctx = await actorCtx(agent);
  for (const idx of targets) {
    const seq = getWorld().lanes[idx]?.run.seq ?? 0;
    const key = `${idx}:${seq}`;
    if (agent.appliedRuns.has(key)) continue; // act once per run
    agent.appliedRuns.add(key);
    await fireActions(agent, ctx, idx);
    await logActivity({ agentId: agent.id, userId: agent.ownerUserId, color: agent.color, tag: tagOf(agent.name), text: monitorLine(agent, condition, idx) });
  }
}

async function runSchedule(agent: RuntimeAgent, now: number) {
  const every = num(agent.triggerConfig.everyMs, 18000);
  if (now - agent.lastFireAt < every) return;
  agent.lastFireAt = now;
  const target = String(agent.triggerConfig.target ?? `random:${num(agent.triggerConfig.count, 3)}`);
  const targets = resolveTargets(target);
  const ctx = await actorCtx(agent);
  for (const idx of targets) {
    await fireActions(agent, ctx, idx);
    await logActivity({ agentId: agent.id, userId: agent.ownerUserId, color: agent.color, tag: tagOf(agent.name), text: scheduleLine(agent, idx) });
  }
}

async function runEvent(agent: RuntimeAgent, now: number) {
  const onEvent = String(agent.triggerConfig.onEvent ?? "FAILED");
  const since = agent.eventCursor ? new Date(agent.eventCursor) : new Date(now - 5000);
  let events: Array<{ id: string; routeId: string; createdAt: Date }> = [];
  try {
    events = await prisma.simEvent.findMany({
      where: { type: onEvent as never, createdAt: { gt: since } },
      orderBy: { createdAt: "asc" },
      take: 20,
      select: { id: true, routeId: true, createdAt: true },
    });
  } catch {
    return;
  }
  if (!events.length) return;
  agent.eventCursor = events[events.length - 1].createdAt.toISOString();
  const s = state();
  const indexById = new Map([...s.routeIds.entries()].map(([i, id]) => [id, i]));
  const ctx = await actorCtx(agent);
  for (const ev of events) {
    const idx = indexById.get(ev.routeId);
    if (idx == null) continue;
    await fireActions(agent, ctx, idx);
    await logActivity({ agentId: agent.id, userId: agent.ownerUserId, color: agent.color, tag: tagOf(agent.name), text: `${onEvent.toLowerCase()} on route ${pad(idx)} → ${eventLine(agent)}` });
  }
}

// ── action execution ─────────────────────────────────────────────────────────
async function fireActions(agent: RuntimeAgent, ctx: AuthContext, routeIndex: number) {
  for (const action of agent.spec.actions ?? []) {
    if (action.type === "tool") {
      await execTool(action.tool, substitute(action.args, routeIndex), ctx);
    } else if (action.type === "generate") {
      const body = await generateText(action.prompt, routeIndex);
      const into = action.into;
      const args = substitute(into.args, routeIndex);
      args[into.field] = body;
      await execTool(into.tool, args, ctx);
    }
  }
}

/** Parse args through the tool's Zod schema (applies defaults), then execute. */
async function execTool(toolName: string, args: Record<string, unknown>, ctx: AuthContext) {
  const tool = TOOLS[toolName];
  if (!tool) return;
  const parsed = tool.inputSchema.safeParse(args);
  if (!parsed.success) return;
  try {
    await tool.execute(parsed.data, ctx);
  } catch {
    /* tool self-authorization or transient failure — ignore in runtime */
  }
}

async function actorCtx(agent: RuntimeAgent): Promise<AuthContext> {
  const base = await authContextForUser(agent.ownerUserId);
  return { ...base, actingAgent: { id: agent.id, color: agent.color } };
}

function substitute(args: Record<string, unknown>, idx: number): Record<string, unknown> {
  const lane = getWorld().lanes[idx];
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (v === "$route") out[k] = `lane:${idx}`;
    else if (v === "$route_index") out[k] = idx;
    else if (v === "$customer") out[k] = `cust-${lane?.label ?? "RT-" + pad(idx)}@demo`;
    else if (typeof v === "string" && v.includes("$route_label")) out[k] = v.replaceAll("$route_label", lane?.label ?? `RT-${pad(idx)}`);
    else out[k] = v;
  }
  return out;
}

async function generateText(prompt: string, idx: number): Promise<string> {
  const label = getWorld().lanes[idx]?.label ?? `RT-${pad(idx)}`;
  const filled = prompt.replaceAll("$route_label", label);
  if (hasGemini()) {
    try {
      const client = getGeminiClient();
      const res = await client.models.generateContent({ model: getGeminiModel(), contents: filled });
      const text = res.text?.trim();
      if (text) return text.slice(0, 280);
    } catch {
      /* fall through */
    }
  }
  return `Heads up — your delivery on ${label} hit a delay and our team is actively recovering it. We'll update you shortly.`;
}

// ── condition matching + log lines ───────────────────────────────────────────
function matchMonitor(condition: string, value: number): number[] {
  const w = getWorld();
  const all = [...Array(w.laneCount).keys()];
  if (condition === "all") return all;
  if (condition === "random") return resolveTargets(`random:${Math.round(value) || 3}`);
  if (condition === "slowest") return resolveTargets(`slowest:${Math.round(value) || 8}`);
  if (condition === "fastest") return resolveTargets(`fastest:${Math.round(value) || 8}`);
  if (condition === "eta_slip") {
    // `value` (compiled default 0.33) is the allowed fractional slip; clamp to a
    // sane 0..1 and fall back to ETA_SLIP_DEFAULT for nonsense values.
    const slack = value > 0 && value <= 1 ? value : ETA_SLIP_DEFAULT;
    return all.filter((i) => etaSlipFraction(i) > slack);
  }
  // pace_below: fraction of max speed below `value`
  return all.filter((i) => {
    const lane = w.lanes[i];
    if (!lane) return false;
    const frac = pace(i);
    return frac < value;
  });
}

function pace(idx: number): number {
  const w = getWorld();
  if (!w.lanes[idx]) return 1;
  return Math.min(1.4, effectiveSpeed(w, idx) / SPEED_MAX);
}

/**
 * Fractional ETA slip vs. the route's plan, derived live from lane state instead
 * of user-defined fields. The plan pace is the run's baseSpeed (progress/sec);
 * the actual pace is its effectiveSpeed (baseSpeed × multiplier, or 0 if held).
 *   - in-plan / ahead → 0
 *   - X% slower than plan → X (e.g. half speed → 1.0 = "100% behind")
 *   - stopped / held / zero speed → Infinity (ETA unbounded; always slipping)
 * Idle lanes (closed, parked after a failure, or in cooldown between runs) report 0.
 */
function etaSlipFraction(idx: number): number {
  const w = getWorld();
  const lane = w.lanes[idx];
  if (!lane) return 0;
  if (lane.status === "CLOSED" || lane.parkedFail) return 0;
  if (lane.cooldownUntil != null && Date.now() < lane.cooldownUntil) return 0;
  if (1 - lane.run.progress <= 1e-6) return 0; // effectively delivered
  const base = lane.run.baseSpeed;
  if (base <= 0) return 0;
  const eff = effectiveSpeed(w, idx);
  if (eff <= 0) return Infinity; // stopped/held → ETA unbounded
  return base / eff - 1; // fractional lateness vs plan
}

function monitorLine(agent: RuntimeAgent, condition: string, idx: number): string {
  const a = agent.spec.actions[0];
  const kind = a && a.type === "tool" ? a.tool : "notify";
  if (kind === "route_flag") {
    return condition === "eta_slip"
      ? `route ${pad(idx)} ETA slipping past projection → escalated to ground ops`
      : `route ${pad(idx)} running late → escalated to ground ops`;
  }
  if (kind === "route_boost") return `route ${pad(idx)} reassigned → faster driver`;
  if (kind === "route_throttle") return `route ${pad(idx)} metered for safety`;
  if (kind === "route_hold") return `route ${pad(idx)} held at depot`;
  return `acting on route ${pad(idx)}`;
}

function scheduleLine(agent: RuntimeAgent, idx: number): string {
  const a = agent.spec.actions[0];
  const kind = a && a.type === "tool" ? a.tool : "";
  if (kind === "inject_failure") return `disruption injected → route ${pad(idx)} delivery will fail`;
  if (kind === "route_blockage") return `blockage injected → route ${pad(idx)} halted`;
  return `disruption on route ${pad(idx)}`;
}

function eventLine(agent: RuntimeAgent): string {
  const a = agent.spec.actions[0];
  if (a && a.type === "generate") return `customer notification queued`;
  return `handled`;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}
function num(v: unknown, d: number): number {
  const n = typeof v === "number" ? v : parseFloat(String(v));
  return Number.isFinite(n) ? n : d;
}

export { type AgentAction };
