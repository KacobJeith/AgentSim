import "server-only";
import type { FlatAgentSpec, AgentActionKind } from "@/lib/runtime/authoring";
import type { Capability } from "@/lib/auth/context";
import type { AppRole } from "@prisma/client";

/**
 * Machine block the LLM emits alongside the human-readable plan. When present
 * and valid we build the FlatAgentSpec directly from it (trusting the model's
 * resolved intent) instead of keyword-guessing from prose. Mirrors FlatAgentSpec.
 */
export type BuilderPlanAgent = {
  triggerType?: "MONITOR" | "EVENT" | "SCHEDULE";
  action?: AgentActionKind;
  condition?: string;
  value?: number;
  onEvent?: "FAILED" | "LATE" | "BLOCKED";
  everyMs?: number;
  count?: number;
  factor?: number;
  channel?: "SMS" | "EMAIL";
};

export type BuilderPlan = {
  name?: string;
  summary?: string;
  agent?: BuilderPlanAgent;
  trigger?: { text?: string; tool?: string; access?: string };
  steps?: Array<{ title?: string; detail?: string; tool?: string; access?: string }>;
  guardrails?: string[];
  wontdo?: string[];
};

const VALID_ACTIONS: ReadonlySet<string> = new Set<AgentActionKind>([
  "flag", "warn", "boost", "throttle", "set_speed", "hold", "release", "cancel", "blockage", "inject_failure", "notify",
]);

export type BuilderPersonaId = "cx" | "ops" | "planner";

export const PERSONA_ROLE: Record<BuilderPersonaId, AppRole> = {
  cx: "CX_LEAD",
  ops: "OPS_MANAGER",
  planner: "TRANSPORT_PLANNER",
};

// Capability each action requires at runtime (mirrors authoring.ts ACTION_CAP).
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
  notify: "cx_systems",
};

function planText(plan: BuilderPlan): string {
  const parts: string[] = [plan.name ?? "", plan.summary ?? "", plan.trigger?.text ?? ""];
  for (const s of plan.steps ?? []) parts.push(s.title ?? "", s.detail ?? "");
  return parts.join(" ").toLowerCase();
}

function firstNumber(s: string, fallback: number): number {
  const m = s.match(/\b(\d{1,3})\b/);
  return m ? Number(m[1]) : fallback;
}

/** Choose the runtime action that best represents the plan's intent. */
function deriveAction(blob: string): AgentActionKind {
  const isComms = /(notify|text|sms|e-?mail|message the customer|contact the customer|let (the )?customer)/.test(blob);
  const isReassign = /(reassign|faster driver|expedite|recover|speed up|boost|catch up)/.test(blob);
  if (isReassign) return "boost";
  if (/(hold|pause|halt|stop the route)/.test(blob)) return "hold";
  if (/(throttle|slow down|meter)/.test(blob)) return "throttle";
  if (isComms && !isReassign) return "notify";
  if (/(flag|watch|escalate|alert|raise)/.test(blob)) return "flag";
  return "boost"; // anchor: late-route recovery
}

export type CompiledPlan = {
  flat: FlatAgentSpec;
  action: AgentActionKind;
  requiredCapability: Capability;
  triggerSummary: string;
  personaRole: AppRole;
};

/** Human-readable one-liner describing when the spec fires and what it does. */
function summarizeSpec(flat: FlatAgentSpec): string {
  const act =
    flat.action === "notify"
      ? `${flat.channel ?? "SMS"} the customer`
      : flat.action === "set_speed"
        ? `set speed → ${Math.round((flat.factor ?? 0) * 100)}%`
        : flat.action;
  if (flat.triggerType === "EVENT") {
    const ev = { FAILED: "failed delivery", LATE: "late route", BLOCKED: "blocked route" }[flat.onEvent ?? "FAILED"];
    return `On ${ev} → ${act}`;
  }
  if (flat.triggerType === "SCHEDULE") {
    const secs = Math.round((flat.everyMs ?? 18000) / 1000);
    return `Every ${secs}s on ${flat.count ?? 3} routes → ${act}`;
  }
  // MONITOR
  switch (flat.condition) {
    case "slowest":
      return `Slowest ${flat.value ?? 8} routes → ${act}`;
    case "random": {
      const secs = Math.round((flat.everyMs ?? 15000) / 1000);
      return `Every ${secs}s on ${flat.value ?? 3} random routes → ${act}`;
    }
    case "eta_slip":
      return `Route ETA slips → ${act}`;
    case "all":
      return `Any route changes state → ${act}`;
    default:
      return `Route pace drops below ${Math.round((flat.value ?? 0.45) * 100)}% → ${act}`;
  }
}

/** Build a FlatAgentSpec from the LLM's machine block, filling sane defaults. */
function specFromAgentBlock(name: string, a: BuilderPlanAgent): FlatAgentSpec {
  const action = a.action as AgentActionKind;
  const triggerType = a.triggerType ?? "MONITOR";
  const flat: FlatAgentSpec = { name, triggerType, action };

  if (triggerType === "EVENT") {
    flat.onEvent = a.onEvent ?? "FAILED";
  } else if (triggerType === "SCHEDULE") {
    flat.everyMs = a.everyMs ?? 18000;
    flat.count = a.count ?? 3;
  } else {
    flat.condition = a.condition ?? "pace_below";
    if (flat.condition === "pace_below") {
      // Runtime expects a 0..1 fraction. Accept a percentage (e.g. 40 → 0.40)
      // since the model frequently emits one, then clamp to a sane range.
      let v = a.value ?? 0.45;
      if (v > 1) v = v / 100;
      flat.value = Math.min(1, Math.max(0.01, v));
    } else if (flat.condition === "slowest" || flat.condition === "random") {
      // Route COUNT. The model sometimes puts the count in `count` and a 0 in
      // `value` (e.g. a set_speed-to-0 agent), so take the first positive of
      // value/count and never let a 0 collapse the count.
      const n = [a.value, a.count].find((x) => typeof x === "number" && x > 0);
      flat.value = n ?? (flat.condition === "slowest" ? 8 : 3);
    } else if (a.value != null) {
      flat.value = a.value;
    }
    // A MONITOR may run on an explicit cadence (e.g. "every 30s"); carry it for
    // any condition so the deployed agent evaluates on that interval. pace_below
    // / eta_slip / all then act on EVERY matching route, not a fixed count.
    if (a.everyMs != null) flat.everyMs = a.everyMs;
  }

  if (action === "notify") flat.channel = a.channel ?? "SMS";
  if (action === "boost" || action === "throttle") flat.factor = a.factor ?? (action === "boost" ? 1.6 : 0.6);
  if (action === "set_speed") {
    // Absolute target multiplier (0..4). The model emits it in `factor`; tolerate a
    // percentage (25 → 0.25) as well as a direct multiplier (1.5). Without this the
    // multiplier is dropped and every set_speed silently becomes a full stop (0).
    let f = a.factor ?? 0;
    if (f > 4) f = f / 100;
    flat.factor = Math.min(4, Math.max(0, f));
  }
  return flat;
}

/** Map a plain-language builder plan + persona into a deployable FlatAgentSpec. */
export function compilePlan(plan: BuilderPlan, personaId: BuilderPersonaId): CompiledPlan {
  const name = (plan.name ?? "New Agent").slice(0, 60);

  // Preferred path: trust the LLM's machine block when it names a real action.
  if (plan.agent && plan.agent.action && VALID_ACTIONS.has(plan.agent.action)) {
    const flat = specFromAgentBlock(name, plan.agent);
    return {
      flat,
      action: flat.action,
      requiredCapability: ACTION_CAP[flat.action],
      triggerSummary: summarizeSpec(flat),
      personaRole: PERSONA_ROLE[personaId],
    };
  }

  // Fallback: keyword-derive from prose (no machine block / invalid action).
  const blob = planText(plan);
  const action = deriveAction(blob);

  let flat: FlatAgentSpec;
  const reactsToFailure = /(offline|failed delivery|delivery fails|goes down|driver drops)/.test(blob);

  if (action === "notify") {
    const channel: "SMS" | "EMAIL" = /e-?mail/.test(blob) ? "EMAIL" : "SMS";
    flat = { name, triggerType: "EVENT", action: "notify", onEvent: "FAILED", channel };
  } else if (reactsToFailure) {
    flat = { name, triggerType: "EVENT", action, onEvent: "FAILED", factor: action === "boost" ? 1.6 : undefined };
  } else if (/slowest/.test(blob)) {
    const n = firstNumber(blob, 8);
    flat = { name, triggerType: "MONITOR", action, condition: "slowest", value: n, factor: action === "boost" ? 1.6 : undefined };
  } else {
    flat = { name, triggerType: "MONITOR", action, condition: "pace_below", value: 0.45, factor: action === "boost" ? 1.6 : undefined };
  }

  return {
    flat,
    action,
    requiredCapability: ACTION_CAP[action],
    triggerSummary: summarizeSpec(flat),
    personaRole: PERSONA_ROLE[personaId],
  };
}
