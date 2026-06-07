import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { ensureRuntimeStarted } from "@/lib/runtime/boot";
import { compileAgentSpec } from "@/lib/runtime/authoring";
import { deployCompiledAgent } from "@/lib/runtime/registry";
import { roleHasCapability, type Capability } from "@/lib/auth/context";
import { compilePlan, PERSONA_ROLE, type BuilderPersonaId } from "@/lib/builder/compilePlan";
import { postSlack } from "@/lib/backends";
import type { AppRole } from "@prisma/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const agentSchema = z
  .object({
    triggerType: z.enum(["MONITOR", "EVENT", "SCHEDULE"]).optional(),
    action: z.enum(["flag", "warn", "boost", "throttle", "set_speed", "hold", "release", "cancel", "blockage", "inject_failure", "notify"]).optional(),
    condition: z.string().optional(),
    value: z.number().optional(),
    onEvent: z.enum(["FAILED", "LATE", "BLOCKED"]).optional(),
    everyMs: z.number().optional(),
    count: z.number().optional(),
    factor: z.number().optional(),
    channel: z.enum(["SMS", "EMAIL"]).optional(),
  })
  .optional();

const planSchema = z.object({
  name: z.string().optional(),
  summary: z.string().optional(),
  agent: agentSchema,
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
  // When present, redeploy an existing agent in place (reuse its conversation +
  // owner) instead of creating a new one — this powers "edit in builder".
  conversationId: z.string().optional(),
});

// Fallback owner roles, in priority order, for each capability — so a deployed
// agent always runs under an identity that can actually perform its action.
const CAP_FALLBACK_ROLES: Record<Capability, AppRole[]> = {
  read: ["OPS_MANAGER", "TRANSPORT_PLANNER", "CX_LEAD", "ADMIN"],
  flag: ["OPS_MANAGER", "TRANSPORT_PLANNER", "ADMIN"],
  route_write: ["OPS_MANAGER", "TRANSPORT_PLANNER", "ADMIN"],
  cx_systems: ["CX_LEAD", "ADMIN"],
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

  // Redeploy-in-place path: an existing agent's conversation was supplied, so
  // reuse its thread + owning identity and let the upsert update it in place.
  const existing = body.conversationId
    ? await prisma.agent.findUnique({
        where: { conversationId: body.conversationId },
        select: { owner: { select: { id: true, name: true, role: true, color: true } } },
      })
    : null;

  const owner = existing?.owner ?? (await resolveOwner(body.personaId, compiled.requiredCapability));
  if (!owner) {
    return NextResponse.json({ error: "No operator available to own this agent. Seed the database first." }, { status: 409 });
  }

  // A conversation backs every agent (the sim lists agents by their thread).
  // Reuse it on redeploy; create one on a fresh build.
  const conversationId =
    existing && body.conversationId
      ? body.conversationId
      : (await prisma.conversation.create({ data: { userId: owner.id, title: compiled.flat.name }, select: { id: true } })).id;
  await prisma.message.create({
    data: { conversationId, role: "USER", content: body.plan.summary ?? body.plan.name ?? "Build this agent." },
  });
  await prisma.message.create({
    data: {
      conversationId,
      role: "ASSISTANT",
      content: `${existing ? "Redeployed" : "Deployed"} via Agent Builder — ${compiled.triggerSummary}.`,
    },
  });

  const agentSpec = compileAgentSpec(compiled.flat);
  const agent = await deployCompiledAgent({
    compiled: agentSpec,
    ownerUserId: owner.id,
    conversationId,
    color: owner.color,
    activate: true,
    plan: body.plan,
  });

  // Single real deploy log into the ground-ops channel — the families this
  // agent touches are the actual sim tool families (no fictional CRM/ERP writes).
  const writes = body.writes ?? [];
  const families = writes.length ? ` · touches ${writes.join(", ")}` : "";
  postSlack(
    "#ground-ops",
    owner.name ?? "Agent Builder",
    `${existing ? "Redeployed" : "Deployed"} agent "${compiled.flat.name}" — ${compiled.triggerSummary}${families}.`,
  );

  return NextResponse.json({
    ok: true,
    agentId: `AGT-${agent.id.slice(-4).toUpperCase()}`,
    agentDbId: agent.id,
    conversationId,
    ownerName: owner.name,
    ownerRole: owner.role,
    triggerSummary: compiled.triggerSummary,
    action: compiled.action,
    writes,
  });
}
