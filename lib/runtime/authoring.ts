import "server-only";
import type { AgentAction } from "@/lib/runtime/world";
import type { Capability } from "@/lib/auth/context";

// The flat, LLM-friendly deploy input (compiled into the internal AgentSpec).
export type FlatAgentSpec = {
  name: string;
  triggerType: "MONITOR" | "EVENT" | "SCHEDULE";
  action: AgentActionKind;
  condition?: string; // MONITOR: "pace_below" | "eta_slip" | "slowest" | "all"
  value?: number; // MONITOR threshold / count (e.g. pace_below value, slowest:N)
  onEvent?: "FAILED" | "LATE" | "BLOCKED"; // EVENT
  everyMs?: number; // SCHEDULE
  count?: number; // SCHEDULE / slowest count
  target?: string; // explicit target override
  factor?: number; // boost/throttle
  seconds?: number; // hold/blockage duration
  channel?: "SMS" | "EMAIL"; // notify
  messageTemplate?: string; // notify body prompt/template
  fields?: FlatFieldDef[];
};

export type FlatFieldDef = {
  key: string;
  label: string;
  entity?: "Route" | "RouteRun";
  type?: "NUMBER" | "DATETIME" | "STRING" | "BOOLEAN";
  compute?: "ON_RUN_START" | "EACH_TICK" | "ON_EVENT" | "MANUAL";
  expression: string;
  unit?: string;
};

export type AgentActionKind =
  | "flag"
  | "warn"
  | "boost"
  | "throttle"
  | "set_speed"
  | "hold"
  | "release"
  | "cancel"
  | "blockage"
  | "inject_failure"
  | "notify";

const ACTION_TOOL: Record<AgentActionKind, string> = {
  flag: "route_flag",
  warn: "route_warn",
  boost: "route_boost",
  throttle: "route_throttle",
  set_speed: "route_set_speed",
  hold: "route_hold",
  release: "route_release",
  cancel: "route_cancel_run",
  blockage: "route_blockage",
  inject_failure: "inject_failure",
  notify: "notification_enqueue",
};

const ACTION_CAP: Record<AgentActionKind, Capability> = {
  flag: "flag",
  warn: "flag",
  boost: "route_write",
  throttle: "route_write",
  set_speed: "route_write",
  hold: "route_write",
  release: "route_write",
  cancel: "route_write",
  blockage: "inject",
  inject_failure: "inject",
  notify: "comms",
};

export type CompiledAgent = {
  name: string;
  triggerType: "MONITOR" | "EVENT" | "SCHEDULE";
  triggerConfig: Record<string, unknown>;
  spec: { summary: string; actions: AgentAction[] };
  capability: "READ" | "WRITE" | "READ_WRITE";
  canDefineData: boolean;
  requiredCaps: Capability[];
  fields: FlatFieldDef[];
};

function deriveCapability(kind: AgentActionKind, hasFields: boolean): "READ" | "WRITE" | "READ_WRITE" {
  if (kind === "notify") return "READ_WRITE";
  if (kind === "flag" || kind === "warn") return hasFields ? "READ" : "READ";
  return "WRITE";
}

/** Compile a flat deploy spec into the internal representation persisted on the Agent row. */
export function compileAgentSpec(flat: FlatAgentSpec): CompiledAgent {
  const tool = ACTION_TOOL[flat.action];
  const fields = flat.fields ?? [];
  const requiredCaps = new Set<Capability>([ACTION_CAP[flat.action]]);
  if (fields.length) requiredCaps.add("data_define");

  const actions: AgentAction[] = [];
  if (flat.action === "notify") {
    actions.push({
      type: "generate",
      prompt:
        flat.messageTemplate ??
        "Write a concise, friendly 1-sentence customer notification that their delivery on route $route_label was delayed/failed and is being handled. No greeting line, no signature.",
      into: {
        tool: "notification_enqueue",
        field: "body",
        args: { channel: flat.channel ?? "SMS", to: "$customer", routeIndex: "$route_index" },
      },
    });
  } else {
    const args: Record<string, unknown> = { target: "$route" };
    if (flat.action === "boost") args.factor = flat.factor ?? 1.6;
    if (flat.action === "throttle") args.factor = flat.factor ?? 0.5;
    if (flat.action === "set_speed") args.multiplier = flat.factor ?? 0;
    if (flat.action === "warn") args.seconds = flat.seconds ?? 6;
    if (flat.action === "blockage") args.seconds = flat.seconds ?? 6;
    actions.push({ type: "tool", tool, args });
    // late-flag agents also raise an explicit warning
    if (flat.action === "flag") actions.push({ type: "tool", tool: "route_warn", args: { target: "$route", seconds: 6 } });
  }

  const triggerConfig: Record<string, unknown> = {};
  if (flat.triggerType === "MONITOR") {
    triggerConfig.condition = flat.condition ?? "pace_below";
    triggerConfig.value = flat.value ?? (flat.condition === "slowest" ? 8 : 0.33);
    triggerConfig.evalEveryMs = 1500;
  } else if (flat.triggerType === "EVENT") {
    triggerConfig.onEvent = flat.onEvent ?? "FAILED";
  } else {
    triggerConfig.everyMs = flat.everyMs ?? 18000;
    triggerConfig.count = flat.count ?? 3;
    triggerConfig.target = flat.target ?? `random:${flat.count ?? 3}`;
  }

  const summary = describeFlat(flat);
  return {
    name: flat.name,
    triggerType: flat.triggerType,
    triggerConfig,
    spec: { summary, actions },
    capability: deriveCapability(flat.action, fields.length > 0),
    canDefineData: fields.length > 0,
    requiredCaps: [...requiredCaps],
    fields,
  };
}

export function describeFlat(flat: FlatAgentSpec): string {
  const trig =
    flat.triggerType === "MONITOR"
      ? `monitors routes (${flat.condition ?? "pace_below"}${flat.value != null ? ` ${flat.value}` : ""})`
      : flat.triggerType === "EVENT"
        ? `reacts to ${flat.onEvent ?? "FAILED"} events`
        : `every ${(flat.everyMs ?? 18000) / 1000}s on ${flat.target ?? `random:${flat.count ?? 3}`}`;
  const act =
    flat.action === "notify"
      ? `enqueues a ${flat.channel ?? "SMS"} customer notification`
      : `${flat.action}${flat.factor != null ? ` ×${flat.factor}` : ""}`;
  const fld = flat.fields?.length ? ` · tracks ${flat.fields.map((f) => f.key).join(", ")}` : "";
  return `${trig} → ${act}${fld}.`;
}

/**
 * Local fallback interpreter (no Gemini key required). Maps a free-text brief to
 * a FlatAgentSpec so the deploy/confirm flow works fully offline.
 */
export function interpretBrief(text: string, name: string): FlatAgentSpec {
  const t = (text || "").toLowerCase();

  // target / count
  let count = 8;
  let mm: RegExpMatchArray | null;
  if ((mm = t.match(/slowest\s*(\d+)/))) count = +mm[1];
  else if ((mm = t.match(/(\d+)\s+routes?/))) count = +mm[1];

  // factor
  let factor: number | undefined;
  if ((mm = t.match(/by\s*(\d+)\s*%/))) factor = 1 + +mm[1] / 100;
  else if ((mm = t.match(/(\d+(?:\.\d+)?)\s*x/))) factor = +mm[1];
  if (/double/.test(t)) factor = 2;
  if (/half|halve/.test(t)) factor = 0.5;

  // action + trigger
  if (/notif|customer|sms|email|text the|message the/.test(t)) {
    return { name, triggerType: "EVENT", action: "notify", onEvent: /late/.test(t) ? "LATE" : "FAILED", channel: /email/.test(t) ? "EMAIL" : "SMS" };
  }
  if (/block|disrupt|chaos|random.*(halt|stop)|inject/.test(t)) {
    if (/fail/.test(t)) return { name, triggerType: "SCHEDULE", action: "inject_failure", everyMs: 16000, count, target: `random:${count || 3}` };
    return { name, triggerType: "SCHEDULE", action: "blockage", everyMs: 16000, count: count || 3, target: `random:${count || 3}`, seconds: 6 };
  }
  if (/boost|faster|speed up|expedite|reassign|rush|accelerate/.test(t)) {
    return { name, triggerType: "MONITOR", action: "boost", condition: "slowest", value: count, factor: factor ?? 1.6 };
  }
  if (/throttle|slow|meter|limit|ease/.test(t)) {
    return { name, triggerType: "MONITOR", action: "throttle", condition: "fastest", value: count, factor: factor ?? 0.5 };
  }
  if (/hold|pause|halt|freeze/.test(t)) {
    return { name, triggerType: "MONITOR", action: "hold", condition: "slowest", value: count };
  }
  // default: a flag/late-watch monitor; if the brief mentions ETA/projection, add fields
  const wantsEta = /eta|estimat|project|on time|on-time|deadline|slip/.test(t);
  const flat: FlatAgentSpec = {
    name,
    triggerType: "MONITOR",
    action: "flag",
    condition: wantsEta ? "eta_slip" : "pace_below",
    value: 0.33,
  };
  if (wantsEta) {
    flat.fields = [
      { key: "projectedDelivery", label: "Projected delivery", entity: "RouteRun", type: "DATETIME", compute: "ON_RUN_START", expression: "startedAt + (distanceRemaining / baseSpeed) * 1000" },
      { key: "estimatedDelivery", label: "Estimated delivery", entity: "RouteRun", type: "DATETIME", compute: "EACH_TICK", expression: "now + (distanceRemaining / effectiveSpeed) * 1000" },
    ];
  }
  return flat;
}
