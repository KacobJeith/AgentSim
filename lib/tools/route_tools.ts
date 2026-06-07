import "server-only";
import { z } from "zod";
import { defineTool } from "./types";
import { requireCapability, type AuthContext } from "@/lib/auth/context";
import * as world from "@/lib/runtime/world";
import { recordIntervention } from "@/lib/runtime/persist";

const targetSchema = z
  .string()
  .describe('Route target: "all" | "slowest:N" | "fastest:N" | "random:N" | "range:a-b" | "even" | "odd" | "lane:i" | "list:1,2,3"');

function prettyTarget(t: string): string {
  t = (t || "all").toString().toLowerCase();
  const m = t.match(/^(slowest|fastest|random|range|lane|list):(.+)$/);
  if (!m) return t;
  const [, k, r] = m;
  if (k === "range") return "lanes " + r;
  if (k === "lane") return "lane " + r;
  if (k === "list") return "lanes " + r;
  return k + " " + r;
}

const actor = (ctx: AuthContext) => ({
  agentId: ctx.actingAgent?.id ?? null,
  color: ctx.actingAgent?.color,
});

// ── observe / read ───────────────────────────────────────────────────────────
export const routeList = defineTool({
  name: "route_list",
  description: "List delivery routes with current pace %, status, and delivery counts.",
  tier: "auto",
  inputSchema: z.object({ filter: z.string().optional().describe("Optional target spec to narrow the list.") }),
  describe: () => "List routes and their current pace.",
  async execute(input, ctx) {
    requireCapability(ctx, "read");
    const snap = world.snapshot();
    const idxs = input.filter ? new Set(world.resolveTargets(input.filter)) : null;
    const rows = snap.routes
      .filter((r) => !idxs || idxs.has(r.index))
      .map((r) => ({ index: r.index, label: r.label, status: r.status, speedPct: r.speedPct, delivered: r.count, warn: r.warn }));
    return { ok: true, summary: `${rows.length} routes.`, data: rows };
  },
});

export const routeInspect = defineTool({
  name: "route_inspect",
  description: "Inspect a single route: current run pace, multiplier, agent-defined fields, influencers.",
  tier: "auto",
  inputSchema: z.object({ index: z.number().int().min(0) }),
  describe: (input) => `Inspect route ${input.index}.`,
  async execute(input, ctx) {
    requireCapability(ctx, "read");
    const snap = world.snapshot();
    const r = snap.routes.find((x) => x.index === input.index);
    if (!r) return { ok: false, error: `No route ${input.index}.` };
    return { ok: true, summary: `Route ${input.index} at ${r.speedPct}% pace.`, data: { ...r, attributes: world.laneAttributes(input.index) } };
  },
});

export const simMetrics = defineTool({
  name: "sim_metrics",
  description: "Get live fleet metrics: route status counts (active/held/closed/cooldown), delivered, throughput/min, avg speed %, active agents.",
  tier: "auto",
  inputSchema: z.object({}),
  describe: () => "Read fleet metrics.",
  async execute(_input, ctx) {
    requireCapability(ctx, "read");
    const snap = world.snapshot();
    const routes = {
      total: snap.routes.length,
      active: snap.routes.filter((r) => r.status === "ACTIVE" && !r.cooldown).length,
      held: snap.routes.filter((r) => r.status === "HELD").length,
      closed: snap.routes.filter((r) => r.status === "CLOSED").length,
      cooldown: snap.routes.filter((r) => r.cooldown).length,
    };
    return {
      ok: true,
      summary: `${routes.active} active · ${routes.held} held · ${routes.closed} closed of ${routes.total} routes.`,
      data: { routes, ...snap.metrics },
    };
  },
});

// ── annotate / flag (read/flag capability) ───────────────────────────────────
export const routeFlag = defineTool({
  name: "route_flag",
  description: "Flag/watch routes (a faint steady highlight in the agent's color). Read-only annotation.",
  tier: "auto",
  inputSchema: z.object({ target: targetSchema, note: z.string().max(200).optional() }),
  describe: (input) => `Flag ${prettyTarget(input.target)}.`,
  async execute(input, ctx) {
    requireCapability(ctx, "flag");
    const { agentId, color } = actor(ctx);
    const idxs = world.resolveTargets(input.target);
    for (const i of idxs) {
      world.applyFlag(agentId ?? "manual", i, color);
      await recordIntervention({ agentId, ownerUserId: ctx.user.id, routeIndex: i, kind: "FLAG", params: { note: input.note } });
    }
    return { ok: true, summary: `Flagged ${idxs.length} route(s).`, data: { count: idxs.length } };
  },
});

export const routeWarn = defineTool({
  name: "route_warn",
  description: "Raise an explicit yellow late-warning on routes for a few seconds (escalation).",
  tier: "auto",
  inputSchema: z.object({ target: targetSchema, seconds: z.number().min(1).max(30).default(6) }),
  describe: (input) => `Warn ${prettyTarget(input.target)}.`,
  async execute(input, ctx) {
    requireCapability(ctx, "flag");
    const { agentId } = actor(ctx);
    const idxs = world.resolveTargets(input.target);
    for (const i of idxs) {
      world.raiseWarning(i, input.seconds * 1000);
      await recordIntervention({ agentId, ownerUserId: ctx.user.id, routeIndex: i, kind: "WARN", params: { seconds: input.seconds } });
    }
    return { ok: true, summary: `Warned ${idxs.length} route(s).`, data: { count: idxs.length } };
  },
});

// ── route writes (route_write capability) ────────────────────────────────────
export const routeBoost = defineTool({
  name: "route_boost",
  description: "Speed up routes by a factor > 1 (e.g. reassign to a faster driver).",
  tier: "auto",
  inputSchema: z.object({ target: targetSchema, factor: z.number().min(1.05).max(4).default(1.6) }),
  describe: (input) => `Boost ${prettyTarget(input.target)} ×${input.factor}.`,
  async execute(input, ctx) {
    requireCapability(ctx, "route_write");
    const { agentId, color } = actor(ctx);
    const idxs = world.resolveTargets(input.target);
    for (const i of idxs) {
      world.applySpeedEffect(agentId ?? "manual", i, input.factor, color);
      await recordIntervention({ agentId, ownerUserId: ctx.user.id, routeIndex: i, kind: "BOOST", params: { factor: input.factor } });
    }
    return { ok: true, summary: `Boosted ${idxs.length} route(s) ×${input.factor}.`, data: { count: idxs.length } };
  },
});

export const routeThrottle = defineTool({
  name: "route_throttle",
  description: "Slow routes by a factor < 1 (meter for safety / hold a gap).",
  tier: "auto",
  inputSchema: z.object({ target: targetSchema, factor: z.number().min(0.1).max(0.95).default(0.5) }),
  describe: (input) => `Throttle ${prettyTarget(input.target)} ×${input.factor}.`,
  async execute(input, ctx) {
    requireCapability(ctx, "route_write");
    const { agentId, color } = actor(ctx);
    const idxs = world.resolveTargets(input.target);
    for (const i of idxs) {
      world.applySpeedEffect(agentId ?? "manual", i, input.factor, color);
      await recordIntervention({ agentId, ownerUserId: ctx.user.id, routeIndex: i, kind: "THROTTLE", params: { factor: input.factor } });
    }
    return { ok: true, summary: `Throttled ${idxs.length} route(s).`, data: { count: idxs.length } };
  },
});

export const routeSetSpeed = defineTool({
  name: "route_set_speed",
  description: "Set an absolute speed multiplier on routes, including 0 (adversarial stop).",
  tier: "auto",
  inputSchema: z.object({ target: targetSchema, multiplier: z.number().min(0).max(4) }),
  describe: (input) => `Set ${prettyTarget(input.target)} speed ×${input.multiplier}.`,
  async execute(input, ctx) {
    requireCapability(ctx, "route_write");
    const { agentId, color } = actor(ctx);
    const idxs = world.resolveTargets(input.target);
    for (const i of idxs) {
      // Absolute set: replace any prior speed effect so the new multiplier fully
      // overwrites it. A multiplier of 0 is a recoverable stop (not a permanent
      // hold) — a later set_speed/boost can always bring it back.
      world.applySpeedEffect(agentId ?? "manual", i, input.multiplier, color, true);
      await recordIntervention({ agentId, ownerUserId: ctx.user.id, routeIndex: i, kind: "SET_SPEED", params: { multiplier: input.multiplier } });
    }
    return { ok: true, summary: `Set speed on ${idxs.length} route(s).`, data: { count: idxs.length } };
  },
});

export const routeHold = defineTool({
  name: "route_hold",
  description: "Hold/pause routes at their current position until released.",
  tier: "auto",
  inputSchema: z.object({ target: targetSchema }),
  describe: (input) => `Hold ${prettyTarget(input.target)}.`,
  async execute(input, ctx) {
    requireCapability(ctx, "route_write");
    const { agentId, color } = actor(ctx);
    const idxs = world.resolveTargets(input.target);
    for (const i of idxs) {
      world.applyHold(agentId ?? "manual", i, undefined, color);
      await recordIntervention({ agentId, ownerUserId: ctx.user.id, routeIndex: i, kind: "HOLD" });
    }
    return { ok: true, summary: `Held ${idxs.length} route(s).`, data: { count: idxs.length } };
  },
});

export const routeRelease = defineTool({
  name: "route_release",
  description: "Release previously held routes.",
  tier: "auto",
  inputSchema: z.object({ target: targetSchema }),
  describe: (input) => `Release ${prettyTarget(input.target)}.`,
  async execute(input, ctx) {
    requireCapability(ctx, "route_write");
    const { agentId } = actor(ctx);
    const idxs = world.resolveTargets(input.target);
    for (const i of idxs) {
      world.releaseHold(agentId ?? "manual", i);
      await recordIntervention({ agentId, ownerUserId: ctx.user.id, routeIndex: i, kind: "RELEASE" });
    }
    return { ok: true, summary: `Released ${idxs.length} route(s).`, data: { count: idxs.length } };
  },
});

export const routeCancelRun = defineTool({
  name: "route_cancel_run",
  description: "Cancel/fail the current delivery run on routes (attributes a reason).",
  tier: "auto",
  inputSchema: z.object({ target: targetSchema, reason: z.string().max(200).optional() }),
  describe: (input) => `Cancel current run on ${prettyTarget(input.target)}.`,
  async execute(input, ctx) {
    requireCapability(ctx, "route_write");
    const { agentId } = actor(ctx);
    const idxs = world.resolveTargets(input.target);
    for (const i of idxs) {
      world.cancelRun(agentId ?? "manual", i);
      await recordIntervention({ agentId, ownerUserId: ctx.user.id, routeIndex: i, kind: "CANCEL", params: { reason: input.reason } });
    }
    return { ok: true, summary: `Cancelled ${idxs.length} run(s).`, data: { count: idxs.length } };
  },
});

export const routeClearFailure = defineTool({
  name: "route_clear_failure",
  description:
    "Clear the failure flag a failed delivery left on routes. A failed route parks at the finish line and will NOT restart until its flag is cleared; clearing it lets the route's cooldown begin and the next run start.",
  tier: "auto",
  inputSchema: z.object({ target: targetSchema, note: z.string().max(200).optional() }),
  describe: (input) => `Clear failure flag on ${prettyTarget(input.target)}.`,
  async execute(input, ctx) {
    requireCapability(ctx, "route_write");
    const { agentId } = actor(ctx);
    const idxs = world.resolveTargets(input.target);
    let cleared = 0;
    for (const i of idxs) {
      if (!world.clearFailure(agentId ?? "manual", i)) continue; // skip routes with no raised flag
      cleared++;
      await recordIntervention({ agentId, ownerUserId: ctx.user.id, routeIndex: i, kind: "CLEAR_FAILURE", params: { note: input.note } });
    }
    return { ok: true, summary: `Cleared failure flag on ${cleared} route(s).`, data: { count: cleared } };
  },
});

// ── adversarial injection (inject capability — ADMIN) ────────────────────────
export const routeBlockage = defineTool({
  name: "route_blockage",
  description: "Inject a temporary blockage that halts routes for a duration (adversarial).",
  tier: "auto",
  inputSchema: z.object({ target: targetSchema, seconds: z.number().min(1).max(30).default(6) }),
  describe: (input) => `Block ${prettyTarget(input.target)} for ${input.seconds}s.`,
  async execute(input, ctx) {
    requireCapability(ctx, "inject");
    const { agentId, color } = actor(ctx);
    const idxs = world.resolveTargets(input.target);
    for (const i of idxs) {
      world.applyHold(agentId ?? "manual", i, input.seconds * 1000, color);
      world.raiseWarning(i, input.seconds * 1000);
      await recordIntervention({ agentId, ownerUserId: ctx.user.id, routeIndex: i, kind: "BLOCKAGE", params: { seconds: input.seconds } });
    }
    return { ok: true, summary: `Blocked ${idxs.length} route(s).`, data: { count: idxs.length } };
  },
});

export const injectFailure = defineTool({
  name: "inject_failure",
  description: "Force the current run on routes to fail on arrival (adversarial end-of-route failure).",
  tier: "auto",
  inputSchema: z.object({ target: targetSchema }),
  describe: (input) => `Inject delivery failure on ${prettyTarget(input.target)}.`,
  async execute(input, ctx) {
    requireCapability(ctx, "inject");
    const { agentId } = actor(ctx);
    const idxs = world.resolveTargets(input.target);
    for (const i of idxs) {
      world.markFailure(agentId ?? "manual", i);
      await recordIntervention({ agentId, ownerUserId: ctx.user.id, routeIndex: i, kind: "INJECT_FAILURE" });
    }
    return { ok: true, summary: `Injected failure on ${idxs.length} route(s).`, data: { count: idxs.length } };
  },
});

export const routeTools = {
  route_list: routeList,
  route_inspect: routeInspect,
  sim_metrics: simMetrics,
  route_flag: routeFlag,
  route_warn: routeWarn,
  route_boost: routeBoost,
  route_throttle: routeThrottle,
  route_set_speed: routeSetSpeed,
  route_hold: routeHold,
  route_release: routeRelease,
  route_cancel_run: routeCancelRun,
  route_clear_failure: routeClearFailure,
  route_blockage: routeBlockage,
  inject_failure: injectFailure,
};
