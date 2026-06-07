import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { ensureRuntimeStarted } from "@/lib/runtime/boot";
import { listAgents } from "@/lib/api/agents";
import { requireAuthContext } from "@/lib/auth/context";
import { setAgentEnabled, decommissionAgent, deleteAgent } from "@/lib/runtime/registry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  await ensureRuntimeStarted();
  return NextResponse.json({ agents: await listAgents() });
}

// The active persona's single, ongoing "chat with the sim" thread (no agent
// attached, so it never shows in the agent list). Agent *building* now lives in
// the Agent Builder (/builder); this chat is for live questions + direct action.
const SIM_CHAT_TITLE = "SIM chat";

const postSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("sim_chat") }),
  z.object({ action: z.literal("toggle"), agentId: z.string(), enabled: z.boolean() }),
  z.object({ action: z.literal("decommission"), agentId: z.string() }),
  z.object({ action: z.literal("delete"), agentId: z.string() }),
]);

export async function POST(req: Request) {
  await ensureRuntimeStarted();
  const body = postSchema.parse(await req.json());

  if (body.action === "sim_chat") {
    const ctx = await requireAuthContext();
    // Reuse the persona's existing sim-chat thread for continuity; create on first use.
    const existing = await prisma.conversation.findFirst({
      where: { userId: ctx.user.id, title: SIM_CHAT_TITLE, agent: { is: null } },
      orderBy: { createdAt: "desc" },
      select: { id: true },
    });
    const conv = existing ?? (await prisma.conversation.create({
      data: { userId: ctx.user.id, title: SIM_CHAT_TITLE },
      select: { id: true },
    }));
    return NextResponse.json({ conversationId: conv.id, persona: { id: ctx.user.id, name: ctx.user.name, role: ctx.role, color: ctx.color } });
  }
  if (body.action === "toggle") {
    await setAgentEnabled(body.agentId, body.enabled);
    return NextResponse.json({ ok: true });
  }
  if (body.action === "delete") {
    await deleteAgent(body.agentId);
    return NextResponse.json({ ok: true });
  }
  // decommission
  await decommissionAgent(body.agentId);
  return NextResponse.json({ ok: true });
}
