import "server-only";
import { prisma } from "@/lib/db";
import { snapshot } from "@/lib/runtime/world";

export type AgentListItem = {
  id: string;
  conversationId: string;
  name: string;
  color: string;
  status: string;
  capability: string;
  canDefineData: boolean;
  triggerType: string;
  ownerName: string | null;
  ownerRole: string;
  lastLine: string | null;
  routesAffected: number;
  enabled: boolean;
  // deployment-card fields
  agentCode: string;
  triggerText: string;
  whatItDoes: string;
  writesTo: string[];
};

type SpecAction =
  | { type: "tool"; tool: string; args?: Record<string, unknown> }
  | { type: "generate"; into?: { tool?: string; args?: Record<string, unknown> } };
type AgentSpec = { summary?: string; actions?: SpecAction[] };
type TriggerConfig = {
  condition?: string;
  value?: number;
  onEvent?: string;
  everyMs?: number;
  evalEveryMs?: number;
  count?: number;
  target?: string;
};

// internal tool → human verb + the "system" surface it writes to
const TOOL_INFO: Record<string, { verb: string; system: string }> = {
  route_flag: { verb: "flags the route for ground ops", system: "Ground ops" },
  route_warn: { verb: "raises a warning on the route", system: "Ground ops" },
  route_boost: { verb: "reassigns the route to a faster driver", system: "Fleet dispatch" },
  route_throttle: { verb: "slows the route down", system: "Fleet dispatch" },
  route_set_speed: { verb: "overrides the route speed", system: "Fleet dispatch" },
  route_hold: { verb: "holds the route at its stop", system: "Fleet dispatch" },
  route_release: { verb: "releases the route", system: "Fleet dispatch" },
  route_cancel_run: { verb: "cancels the route run", system: "Fleet dispatch" },
  route_blockage: { verb: "injects a road blockage", system: "Fleet sim" },
  inject_failure: { verb: "injects a delivery failure", system: "Fleet sim" },
  notification_enqueue: { verb: "messages the customer", system: "CX systems (Salesforce · NetSuite · Gmail)" },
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
        return `a route's pace drops below ${Math.round(v * 100)}%`;
      case "eta_slip":
        return `a route's ETA slips past target`;
      case "slowest":
        return `the slowest ${v} routes fall behind`;
      case "random": {
        const secs = Math.round((cfg.evalEveryMs ?? 15000) / 1000);
        const count = Math.round(v) || 3;
        return `every ${secs}s, on ${count} random routes`;
      }
      case "all":
        return `any route changes state`;
      default:
        return `${cfg.condition ?? "a condition"} ${v}`;
    }
  }
  if (triggerType === "EVENT") {
    const map: Record<string, string> = {
      FAILED: "a delivery fails",
      LATE: "a route runs late",
      BLOCKED: "a route is blocked",
    };
    return map[cfg.onEvent ?? "FAILED"] ?? `a ${cfg.onEvent} event fires`;
  }
  const secs = Math.round((cfg.everyMs ?? 18000) / 1000);
  const count = cfg.count ?? 3;
  return `every ${secs}s, on ${count} random routes`;
}

function buildCard(triggerType: string, cfg: TriggerConfig, spec: AgentSpec) {
  const actions = spec.actions ?? [];
  const tools = toolsOf(actions);
  const primary = tools[0];
  const info = primary ? TOOL_INFO[primary.tool] : undefined;

  // verb, with multiplier / channel detail
  let verb = info?.verb ?? "acts on the route";
  if (primary?.args) {
    const factor = primary.args.factor as number | undefined;
    const multiplier = primary.args.multiplier as number | undefined;
    const channel = primary.args.channel as string | undefined;
    if (primary.tool === "notification_enqueue" && channel) verb = channel === "EMAIL" ? "emails the customer" : "texts the customer";
    else if (multiplier != null) verb += ` (→ ${Math.round(multiplier * 100)}%)`;
    else if (factor != null) verb += ` (×${factor})`;
  }

  const clause = triggerClause(triggerType, cfg);
  const triggerText = clause.charAt(0).toUpperCase() + clause.slice(1);

  let whatItDoes: string;
  if (triggerType === "SCHEDULE") {
    const secs = Math.round((cfg.everyMs ?? 18000) / 1000);
    const count = cfg.count ?? 3;
    whatItDoes = `Every ${secs} seconds, it ${verb} on ${count} random routes.`;
  } else if (triggerType === "MONITOR" && cfg.condition === "random") {
    const secs = Math.round((cfg.evalEveryMs ?? 15000) / 1000);
    const count = Math.round(cfg.value ?? 0) || 3;
    whatItDoes = `Every ${secs} seconds, it ${verb} on ${count} random routes.`;
  } else {
    whatItDoes = `When ${clause}, it ${verb}.`;
  }

  const writesTo = [...new Set(tools.map((t) => TOOL_INFO[t.tool]?.system).filter(Boolean) as string[])];
  return { triggerText, whatItDoes, writesTo };
}

export async function listAgents(): Promise<AgentListItem[]> {
  const agents = await prisma.agent.findMany({
    where: { status: { in: ["ACTIVE", "PAUSED", "DRAFT"] } },
    orderBy: { createdAt: "asc" },
    select: {
      id: true, conversationId: true, name: true, color: true, status: true,
      capability: true, canDefineData: true, triggerType: true, triggerConfig: true, spec: true,
      owner: { select: { name: true, role: true } },
      conversation: { select: { messages: { orderBy: { createdAt: "desc" }, take: 1, select: { content: true } } } },
    },
  });
  const snap = snapshot();
  const affected = new Map<string, number>();
  for (const r of snap.routes) for (const inf of r.influences) affected.set(inf.agentId, (affected.get(inf.agentId) ?? 0) + 1);

  return agents.map((a) => {
    const cfg = (a.triggerConfig ?? {}) as TriggerConfig;
    const spec = (a.spec ?? {}) as AgentSpec;
    const card = buildCard(a.triggerType, cfg, spec);
    return {
      id: a.id,
      conversationId: a.conversationId,
      name: a.name,
      color: a.color,
      status: a.status,
      capability: a.capability,
      canDefineData: a.canDefineData,
      triggerType: a.triggerType,
      ownerName: a.owner.name,
      ownerRole: a.owner.role,
      lastLine: a.conversation.messages[0]?.content ?? null,
      routesAffected: affected.get(a.id) ?? 0,
      enabled: a.status === "ACTIVE",
      agentCode: "AGT-" + a.id.slice(-4).toUpperCase(),
      triggerText: card.triggerText,
      whatItDoes: card.whatItDoes,
      writesTo: card.writesTo,
    };
  });
}
