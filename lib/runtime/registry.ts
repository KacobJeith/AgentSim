import "server-only";
import { prisma } from "@/lib/db";
import { reloadFields } from "@/lib/runtime/fields";
import { logActivity } from "@/lib/runtime/persist";
import * as world from "@/lib/runtime/world";
import type { CompiledAgent } from "@/lib/runtime/authoring";
import type {
  AgentStatus,
  TriggerType,
  Capability as PrismaCapability,
} from "@prisma/client";

/** Persist a compiled agent (+ its field defs) and activate it in the runtime. */
export async function deployCompiledAgent(opts: {
  compiled: CompiledAgent;
  ownerUserId: string;
  conversationId: string;
  color: string;
  activate?: boolean;
  plan?: unknown;
}): Promise<{ id: string }> {
  const { compiled, ownerUserId, conversationId, color } = opts;
  const status: AgentStatus = opts.activate === false ? "DRAFT" : "ACTIVE";

  const agent = await prisma.agent.upsert({
    where: { conversationId },
    update: {
      name: compiled.name,
      color,
      status,
      triggerType: compiled.triggerType as TriggerType,
      triggerConfig: compiled.triggerConfig as never,
      spec: compiled.spec as never,
      plan: (opts.plan ?? null) as never,
      capability: compiled.capability as PrismaCapability,
      canDefineData: compiled.canDefineData,
      approvedAt: status === "ACTIVE" ? new Date() : null,
    },
    create: {
      conversationId,
      ownerUserId,
      name: compiled.name,
      color,
      status,
      triggerType: compiled.triggerType as TriggerType,
      triggerConfig: compiled.triggerConfig as never,
      spec: compiled.spec as never,
      plan: (opts.plan ?? null) as never,
      capability: compiled.capability as PrismaCapability,
      canDefineData: compiled.canDefineData,
      approvedAt: status === "ACTIVE" ? new Date() : null,
    },
    select: { id: true },
  });

  // Persist field defs (additive, sandboxed — see data_tools/expr)
  for (const f of compiled.fields) {
    await prisma.fieldDef.upsert({
      where: { entity_key: { entity: f.entity ?? "RouteRun", key: f.key } },
      update: {
        label: f.label,
        type: (f.type ?? "NUMBER") as never,
        compute: (f.compute ?? "EACH_TICK") as never,
        expression: f.expression,
        unit: f.unit ?? null,
        active: true,
        agentId: agent.id,
        ownerUserId,
      },
      create: {
        key: f.key,
        label: f.label,
        entity: f.entity ?? "RouteRun",
        type: (f.type ?? "NUMBER") as never,
        compute: (f.compute ?? "EACH_TICK") as never,
        expression: f.expression,
        unit: f.unit ?? null,
        ownerUserId,
        agentId: agent.id,
      },
    });
  }
  if (compiled.fields.length) await reloadFields();

  world.upsertRuntimeAgent({
    id: agent.id,
    ownerUserId,
    name: compiled.name,
    color,
    status,
    triggerType: compiled.triggerType,
    triggerConfig: compiled.triggerConfig,
    spec: compiled.spec,
    capability: compiled.capability,
    canDefineData: compiled.canDefineData,
  });

  await logActivity({
    agentId: agent.id,
    userId: ownerUserId,
    color,
    tag: tagOf(compiled.name),
    text: `agent deployed — ${compiled.spec.summary}`,
    level: "SYSTEM",
  });
  return agent;
}

/** Toggle an agent on/off (the counterfactual lever, design §5.5). */
export async function setAgentEnabled(agentId: string, on: boolean) {
  const status: AgentStatus = on ? "ACTIVE" : "PAUSED";
  const a = await prisma.agent.update({
    where: { id: agentId },
    data: { status },
    select: { id: true, name: true, color: true, ownerUserId: true },
  });
  world.setRuntimeAgentStatus(agentId, status);
  await logActivity({
    agentId: a.id,
    userId: a.ownerUserId,
    color: a.color,
    tag: tagOf(a.name),
    text: on ? "agent resumed" : "agent paused — stops intervening on new conditions",
    level: "SYSTEM",
  });
  return a;
}

export async function decommissionAgent(agentId: string) {
  const a = await prisma.agent.findUnique({ where: { id: agentId }, select: { id: true, name: true, color: true, ownerUserId: true } });
  await prisma.agent.update({ where: { id: agentId }, data: { status: "DECOMMISSIONED" } }).catch(() => {});
  world.removeRuntimeAgent(agentId);
  await prisma.intervention.updateMany({ where: { agentId, active: true }, data: { active: false } }).catch(() => {});
  if (a)
    await logActivity({ agentId: a.id, userId: a.ownerUserId, color: a.color, tag: tagOf(a.name), text: "agent decommissioned", level: "SYSTEM" });
}

/**
 * Hard-delete an agent: remove it from the runtime, drop its build conversation
 * (cascades the chat messages and the Agent row), and delete any data fields it
 * defined so they stop computing. Interventions/outbound rows keep their history
 * but lose the agent FK (schema onDelete:SetNull). Unlike decommission this is
 * irreversible and leaves no Agent row behind.
 */
export async function deleteAgent(agentId: string) {
  const a = await prisma.agent.findUnique({
    where: { id: agentId },
    select: { id: true, name: true, color: true, ownerUserId: true, conversationId: true },
  });
  world.removeRuntimeAgent(agentId);
  await prisma.intervention.updateMany({ where: { agentId, active: true }, data: { active: false } }).catch(() => {});
  const removed = await prisma.fieldDef.deleteMany({ where: { agentId } }).then((r) => r.count).catch(() => 0);
  // Deleting the conversation cascades to the Agent row (Agent.conversation onDelete:Cascade)
  // and the chat messages; fall back to deleting the agent directly if it has none.
  if (a?.conversationId) await prisma.conversation.delete({ where: { id: a.conversationId } }).catch(() => {});
  else await prisma.agent.delete({ where: { id: agentId } }).catch(() => {});
  if (removed) await reloadFields();
  if (a)
    await logActivity({ userId: a.ownerUserId, color: a.color, tag: tagOf(a.name), text: "agent deleted", level: "SYSTEM" });
}

/** Load all live agents from the DB into the in-memory world (on boot). */
export async function syncAgentsFromDb() {
  let agents: Array<{
    id: string;
    ownerUserId: string;
    name: string;
    color: string;
    status: AgentStatus;
    triggerType: TriggerType;
    triggerConfig: unknown;
    spec: unknown;
    capability: PrismaCapability;
    canDefineData: boolean;
  }> = [];
  try {
    agents = await prisma.agent.findMany({
      where: { status: { in: ["ACTIVE", "PAUSED"] } },
      select: {
        id: true, ownerUserId: true, name: true, color: true, status: true,
        triggerType: true, triggerConfig: true, spec: true, capability: true, canDefineData: true,
      },
    });
  } catch {
    return;
  }
  for (const a of agents) {
    world.upsertRuntimeAgent({
      id: a.id,
      ownerUserId: a.ownerUserId,
      name: a.name,
      color: a.color,
      status: a.status as world.RuntimeAgent["status"],
      triggerType: a.triggerType as world.RuntimeAgent["triggerType"],
      triggerConfig: (a.triggerConfig ?? {}) as Record<string, unknown>,
      spec: (a.spec ?? { actions: [] }) as world.RuntimeAgent["spec"],
      capability: a.capability as world.RuntimeAgent["capability"],
      canDefineData: a.canDefineData,
    });
  }
}

export function tagOf(name: string): string {
  const i = name.indexOf("·");
  const base = i > 0 ? name.slice(0, i) : name;
  return base.trim().slice(0, 16);
}
