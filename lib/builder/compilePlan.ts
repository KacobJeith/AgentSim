import "server-only";
import type { FlatAgentSpec, AgentActionKind } from "@/lib/runtime/authoring";
import type { Capability } from "@/lib/auth/context";
import type { AppRole } from "@prisma/client";

export type BuilderPlan = {
  name?: string;
  summary?: string;
  trigger?: { text?: string; tool?: string; access?: string };
  steps?: Array<{ title?: string; detail?: string; tool?: string; access?: string }>;
  guardrails?: string[];
  wontdo?: string[];
};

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
  notify: "comms",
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

/** Map a plain-language builder plan + persona into a deployable FlatAgentSpec. */
export function compilePlan(plan: BuilderPlan, personaId: BuilderPersonaId): CompiledPlan {
  const blob = planText(plan);
  const action = deriveAction(blob);
  const name = (plan.name ?? "New Agent").slice(0, 60);

  let flat: FlatAgentSpec;
  let triggerSummary: string;

  const reactsToFailure = /(offline|failed delivery|delivery fails|goes down|driver drops)/.test(blob);

  if (action === "notify") {
    const channel: "SMS" | "EMAIL" = /e-?mail/.test(blob) ? "EMAIL" : "SMS";
    flat = { name, triggerType: "EVENT", action: "notify", onEvent: "FAILED", channel };
    triggerSummary = `On failed delivery → ${channel} the customer`;
  } else if (reactsToFailure) {
    flat = { name, triggerType: "EVENT", action, onEvent: "FAILED", factor: action === "boost" ? 1.6 : undefined };
    triggerSummary = `On failed/offline event → ${action}`;
  } else if (/slowest/.test(blob)) {
    const n = firstNumber(blob, 8);
    flat = { name, triggerType: "MONITOR", action, condition: "slowest", value: n, factor: action === "boost" ? 1.6 : undefined };
    triggerSummary = `Slowest ${n} routes → ${action}`;
  } else {
    // late / behind / ETA slip → monitor pace
    flat = { name, triggerType: "MONITOR", action, condition: "pace_below", value: 0.45, factor: action === "boost" ? 1.6 : undefined };
    triggerSummary = `Route pace drops below 45% → ${action}`;
  }

  return {
    flat,
    action,
    requiredCapability: ACTION_CAP[action],
    triggerSummary,
    personaRole: PERSONA_ROLE[personaId],
  };
}
