import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { ensureRuntimeStarted } from "@/lib/runtime/boot";
import { compileAgentSpec } from "@/lib/runtime/authoring";
import { deployCompiledAgent } from "@/lib/runtime/registry";
import { roleHasCapability, type Capability } from "@/lib/auth/context";
import { compilePlan, PERSONA_ROLE, type BuilderPersonaId } from "@/lib/builder/compilePlan";
import { postSlack, appendRecord } from "@/lib/backends";
import type { AppRole } from "@prisma/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const planSchema = z.object({
  name: z.string().optional(),
  summary: z.string().optional(),
  trigger: z.object({ text: z.string().optional(), tool: z.string().optional(), access: z.string().optional() }).optional(),
  steps: z
    .array(z.object({ title: z.string().optional(), detail: z.string().optional(), tool: z.string().optional(), access: z.string().optional() }))
    .optional(),
  guardrails: z.array(z.string()).optional(),
  wontdo: z.array(z.string()).optional(),
});

const bodySchema = z.object({
  plan: planSchema,
  personaId: z.enum(["cx", "ops", "planner"]),
  writes: z.array(z.string()).optional(),
});

// Fallback owner roles, in priority order, for each capability — so a deployed
// agent always runs under an identity that can actually perform its action.
const CAP_FALLBACK_ROLES: Record<Capability, AppRole[]> = {
  read: ["OPS_MANAGER", "TRANSPORT_PLANNER", "CX_LEAD", "ADMIN"],
  flag: ["OPS_MANAGER", "TRANSPORT_PLANNER", "CX_LEAD", "ADMIN"],
  route_write: ["OPS_MANAGER", "TRANSPORT_PLANNER", "ADMIN"],
  comms: ["CX_LEAD", "ADMIN"],
  data_define: ["OPS_MANAGER", "TRANSPORT_PLANNER", "ADMIN"],
  inject: ["ADMIN"],
  agent_admin: ["OPS_MANAGER", "ADMIN"],
};

async function userByRole(role: AppRole) {
  return prisma.user.findFirst({ where: { role }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, role: true, color: true } });
}

/** Pick an owner: the building persona if capable, else the best capable operator. */
async function resolveOwner(personaId: BuilderPersonaId, cap: Capability) {
  const building = await userByRole(PERSONA_ROLE[personaId]);
  if (building && roleHasCapability(building.role, cap)) return building;
  for (const role of CAP_FALLBACK_ROLES[cap] ?? []) {
    const u = await userByRole(role);
    if (u) return u;
  }
  return building; // last resort (agent will simply no-op if truly uncapable)
}

export async function POST(req: Request) {
  await ensureRuntimeStarted();
  const body = bodySchema.parse(await req.json());

  const compiled = compilePlan(body.plan, body.personaId);
  const owner = await resolveOwner(body.personaId, compiled.requiredCapability);
  if (!owner) {
    return NextResponse.json({ error: "No operator available to own this agent. Seed the database first." }, { status: 409 });
  }

  // A conversation backs every agent (the sim lists agents by their thread).
  const conv = await prisma.conversation.create({ data: { userId: owner.id, title: compiled.flat.name }, select: { id: true } });
  await prisma.message.create({
    data: { conversationId: conv.id, role: "USER", content: body.plan.summary ?? body.plan.name ?? "Build this agent." },
  });
  await prisma.message.create({
    data: { conversationId: conv.id, role: "ASSISTANT", content: `Deployed via Agent Builder — ${compiled.triggerSummary}.` },
  });

  const agentSpec = compileAgentSpec(compiled.flat);
  const agent = await deployCompiledAgent({
    compiled: agentSpec,
    ownerUserId: owner.id,
    conversationId: conv.id,
    color: owner.color,
    activate: true,
  });

  // Handoff into the mock backends so the builder's "systems it touches" are real.
  const writes = body.writes ?? [];
  postSlack("#ground-ops", owner.name ?? "Agent Builder", `Deployed agent "${compiled.flat.name}" — ${compiled.triggerSummary}.`);
  if (writes.includes("salesforce")) {
    appendRecord("salesforce", "assignments", { route: "auto", agent: compiled.flat.name, status: "AGENT_MANAGED", owner: owner.name });
  }
  if (writes.includes("email")) {
    appendRecord("email", "outbox", { to: "ground-ops@demo", template: "agent_deployed", status: "SENT", agent: compiled.flat.name });
  }
  if (writes.includes("netsuite")) {
    appendRecord("netsuite", "routePnl", { route: "auto", agent: compiled.flat.name, note: "agent-managed recovery cost center" });
  }

  return NextResponse.json({
    ok: true,
    agentId: `AGT-${agent.id.slice(-4).toUpperCase()}`,
    agentDbId: agent.id,
    conversationId: conv.id,
    ownerName: owner.name,
    ownerRole: owner.role,
    triggerSummary: compiled.triggerSummary,
    action: compiled.action,
    writes,
  });
}
