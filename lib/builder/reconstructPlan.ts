import "server-only";
import type { BuilderPlan } from "@/lib/builder/compilePlan";
import type { AgentActionKind } from "@/lib/runtime/authoring";

/**
 * Best-effort rebuild of a human-readable BuilderPlan from a deployed agent's
 * compiled triggerConfig + spec. Used when an agent has no authored plan stored
 * (legacy / seeded agents) so it can still be re-opened and edited in the
 * builder. The result is intentionally approximate — the machine `agent` block
 * is exact (it's what drives compilation), while prose/guardrails are generic.
 */

type SpecAction =
  | { type: "tool"; tool: string; args?: Record<string, unknown> }
  | { type: "generate"; into?: { tool?: string; args?: Record<string, unknown> } };
type AgentSpec = { summary?: string; actions?: SpecAction[] };
type TriggerConfig = { condition?: string; value?: number; onEvent?: string; everyMs?: number; count?: number };

// internal compiled tool → builder action (reverse of authoring ACTION_TOOL)
const TOOL_ACTION: Record<string, AgentActionKind> = {
  route_flag: "flag",
  route_warn: "warn",
  route_boost: "boost",
  route_throttle: "throttle",
  route_set_speed: "set_speed",
  route_hold: "hold",
  route_release: "release",
  route_cancel_run: "cancel",
  route_blockage: "blockage",
  inject_failure: "inject_failure",
  notification_enqueue: "notify",
};

// internal compiled tool → builder family id (the client's TOOLS palette)
const TOOL_FAMILY: Record<string, string> = {
  route_flag: "route_flags",
  route_warn: "route_flags",
  route_boost: "dispatch_control",
  route_throttle: "dispatch_control",
  route_set_speed: "dispatch_control",
  route_hold: "dispatch_control",
  route_release: "dispatch_control",
  route_cancel_run: "dispatch_control",
  route_blockage: "disruption",
  inject_failure: "disruption",
  notification_enqueue: "cx_systems",
};

const FAMILY_LABEL: Record<string, string> = {
  route_flags: "raises a flag/warning for ground ops",
  dispatch_control: "takes a dispatch action on the route",
  cx_systems: "writes to Salesforce / NetSuite / Gmail for the customer",
  disruption: "injects a disruption to stress-test the fleet",
};

function toolsOf(actions: SpecAction[]): { tool: string; args?: Record<string, unknown> }[] {
  return actions
    .map((a) => (a.type === "tool" ? { tool: a.tool, args: a.args } : { tool: a.into?.tool ?? "", args: a.into?.args }))
    .filter((t) => t.tool);
}

function triggerClause(triggerType: string, cfg: TriggerConfig): string {
  if (triggerType === "MONITOR") {
    const v = cfg.value ?? 0;
    switch (cfg.condition) {
      case "pace_below":
        return `A route's pace drops below ${Math.round(v * 100)}%`;
      case "eta_slip":
        return `A route's ETA slips past target`;
      case "slowest":
        return `The slowest ${v} routes fall behind`;
      case "random":
        return `${v} routes picked at random each check`;
      case "all":
        return `Any route changes state`;
      default:
        return `${cfg.condition ?? "A condition"} ${v}`;
    }
  }
  if (triggerType === "EVENT") {
    const map: Record<string, string> = { FAILED: "A delivery fails", LATE: "A route runs late", BLOCKED: "A route is blocked" };
    return map[cfg.onEvent ?? "FAILED"] ?? `A ${cfg.onEvent} event fires`;
  }
  const secs = Math.round((cfg.everyMs ?? 18000) / 1000);
  const count = cfg.count ?? 3;
  return `Every ${secs}s, on ${count} random routes`;
}

export function reconstructPlan(
  name: string,
  triggerType: string,
  triggerConfig: unknown,
  spec: unknown,
): BuilderPlan {
  const cfg = (triggerConfig ?? {}) as TriggerConfig;
  const sp = (spec ?? {}) as AgentSpec;
  const tools = toolsOf(sp.actions ?? []);
  const primary = tools[0];
  const action = primary ? TOOL_ACTION[primary.tool] : undefined;

  // Exact machine block — this is what re-compilation will use.
  const tt = (triggerType as "MONITOR" | "EVENT" | "SCHEDULE") ?? "MONITOR";
  const agent: BuilderPlan["agent"] = { triggerType: tt, action };
  if (tt === "MONITOR") {
    agent.condition = cfg.condition ?? "pace_below";
    if (cfg.value != null) agent.value = cfg.value;
  } else if (tt === "EVENT") {
    agent.onEvent = (cfg.onEvent as "FAILED" | "LATE" | "BLOCKED") ?? "FAILED";
  } else {
    if (cfg.everyMs != null) agent.everyMs = cfg.everyMs;
    if (cfg.count != null) agent.count = cfg.count;
  }
  if (primary?.args) {
    const factor = primary.args.factor as number | undefined;
    const channel = primary.args.channel as string | undefined;
    if (factor != null) agent.factor = factor;
    if (channel === "SMS" || channel === "EMAIL") agent.channel = channel;
  }

  const clause = triggerClause(triggerType, cfg);

  // One step per distinct family the agent writes to, prefixed by a telemetry read.
  const families = [...new Set(tools.map((t) => TOOL_FAMILY[t.tool]).filter(Boolean))] as string[];
  const steps: NonNullable<BuilderPlan["steps"]> = [
    { title: "Read live telemetry", detail: "Read live route + run state to evaluate the trigger.", tool: "fleet_telemetry", access: "read" },
    ...families.map((fam) => ({
      title: "Take the action",
      detail: `Reconstructed from the deployed agent — ${FAMILY_LABEL[fam] ?? "acts on the route"}.`,
      tool: fam,
      access: "write",
    })),
  ];

  return {
    name,
    summary: sp.summary ?? `When ${clause.toLowerCase()}, the agent acts on the affected route(s).`,
    agent,
    trigger: { text: clause, tool: "fleet_telemetry", access: "read" },
    steps,
    guardrails: ["Every action is logged to the audit feed.", "Dispatch changes are reversible for 30 minutes."],
    wontdo: ["Won't act outside its trigger condition.", "Won't exceed its owner's role capabilities."],
  };
}
