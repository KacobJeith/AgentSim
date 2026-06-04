import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { ensureRuntimeStarted } from "@/lib/runtime/boot";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  await ensureRuntimeStarted();
  const url = new URL(req.url);
  const after = url.searchParams.get("after");
  const where = after ? { createdAt: { gt: new Date(after) } } : {};
  const [rows, queued, sent] = await Promise.all([
    prisma.activityEvent.findMany({ where, orderBy: { createdAt: "asc" }, take: 120 }),
    prisma.outboundMessage.count({ where: { status: "QUEUED" } }),
    prisma.outboundMessage.count({ where: { status: "SENT" } }),
  ]);
  return NextResponse.json({
    events: rows.map((r) => ({
      id: r.id,
      agentId: r.agentId,
      color: r.color,
      tag: r.tag,
      text: r.text,
      level: r.level,
      at: r.createdAt.toISOString(),
    })),
    outbox: { queued, sent },
  });
}
