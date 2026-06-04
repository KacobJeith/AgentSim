import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const id = new URL(req.url).searchParams.get("id");
  if (!id) return NextResponse.json({ error: "Missing id." }, { status: 400 });
  const conv = await prisma.conversation.findUnique({
    where: { id },
    select: {
      id: true,
      title: true,
      user: { select: { id: true, name: true, role: true, color: true } },
      agent: { select: { id: true, status: true, capability: true, canDefineData: true, name: true } },
      messages: { orderBy: { createdAt: "asc" }, select: { id: true, role: true, content: true, toolCalls: true, toolResults: true, createdAt: true } },
    },
  });
  if (!conv) return NextResponse.json({ error: "Not found." }, { status: 404 });
  return NextResponse.json(conv);
}
