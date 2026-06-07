import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { ensureRuntimeStarted } from "@/lib/runtime/boot";
import { reconstructPlan } from "@/lib/builder/reconstructPlan";
import type { BuilderPersonaId } from "@/lib/builder/compilePlan";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Owning role → builder persona. The builder has no admin persona, so an
// ADMIN-owned agent opens as ops (the broadest in-builder clearance).
const ROLE_PERSONA: Record<string, BuilderPersonaId> = {
  CX_LEAD: "cx",
  OPS_MANAGER: "ops",
  TRANSPORT_PLANNER: "planner",
  ADMIN: "ops",
};

/**
 * Fetch a single deployed agent's editable plan so the builder can re-open it.
 * Returns the authored plan if one was stored at deploy; otherwise reconstructs
 * an approximate plan from the compiled triggerConfig + spec so legacy/seeded
 * agents are still editable.
 */
export async function GET(req: Request) {
  await ensureRuntimeStarted();
  const id = new URL(req.url).searchParams.get("id");
  if (!id) return NextResponse.json({ error: "Missing agent id." }, { status: 400 });

  const agent = await prisma.agent.findUnique({
    where: { id },
    select: {
      id: true,
      conversationId: true,
      name: true,
      triggerType: true,
      triggerConfig: true,
      spec: true,
      plan: true,
      owner: { select: { name: true, role: true } },
    },
  });
  if (!agent) return NextResponse.json({ error: "Agent not found." }, { status: 404 });

  const plan = agent.plan ?? reconstructPlan(agent.name, agent.triggerType, agent.triggerConfig, agent.spec);

  return NextResponse.json({
    agentDbId: agent.id,
    conversationId: agent.conversationId,
    name: agent.name,
    personaId: ROLE_PERSONA[agent.owner.role] ?? "ops",
    ownerName: agent.owner.name,
    ownerRole: agent.owner.role,
    plan,
  });
}
