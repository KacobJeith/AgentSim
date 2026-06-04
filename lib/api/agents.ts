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
};

export async function listAgents(): Promise<AgentListItem[]> {
  const agents = await prisma.agent.findMany({
    where: { status: { in: ["ACTIVE", "PAUSED", "DRAFT"] } },
    orderBy: { createdAt: "asc" },
    select: {
      id: true, conversationId: true, name: true, color: true, status: true,
      capability: true, canDefineData: true, triggerType: true,
      owner: { select: { name: true, role: true } },
      conversation: { select: { messages: { orderBy: { createdAt: "desc" }, take: 1, select: { content: true } } } },
    },
  });
  const snap = snapshot();
  const affected = new Map<string, number>();
  for (const r of snap.routes) for (const inf of r.influences) affected.set(inf.agentId, (affected.get(inf.agentId) ?? 0) + 1);

  return agents.map((a) => ({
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
  }));
}
