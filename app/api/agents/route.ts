import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { ensureRuntimeStarted } from "@/lib/runtime/boot";
import { listAgents } from "@/lib/api/agents";
import { requireAuthContext } from "@/lib/auth/context";
import { setAgentEnabled, decommissionAgent } from "@/lib/runtime/registry";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  await ensureRuntimeStarted();
  return NextResponse.json({ agents: await listAgents() });
}

const postSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("new") }),
  z.object({ action: z.literal("toggle"), agentId: z.string(), enabled: z.boolean() }),
  z.object({ action: z.literal("decommission"), agentId: z.string() }),
]);

export async function POST(req: Request) {
  await ensureRuntimeStarted();
  const body = postSchema.parse(await req.json());

  if (body.action === "new") {
    const ctx = await requireAuthContext();
    const conv = await prisma.conversation.create({
      data: { userId: ctx.user.id, title: "New agent" },
      select: { id: true },
    });
    return NextResponse.json({ conversationId: conv.id, persona: { id: ctx.user.id, name: ctx.user.name, role: ctx.role, color: ctx.color } });
  }
  if (body.action === "toggle") {
    await setAgentEnabled(body.agentId, body.enabled);
    return NextResponse.json({ ok: true });
  }
  // decommission
  await decommissionAgent(body.agentId);
  return NextResponse.json({ ok: true });
}
