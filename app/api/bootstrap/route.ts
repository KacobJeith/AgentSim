import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { prisma } from "@/lib/db";
import { ensureRuntimeStarted } from "@/lib/runtime/boot";
import { listAgents } from "@/lib/api/agents";
import { PERSONA_COOKIE } from "@/lib/auth/context";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  await ensureRuntimeStarted();
  const [users, agents] = await Promise.all([
    // The compose bar shows the three operators; ADMIN is a background owner.
    prisma.user.findMany({ where: { role: { not: "ADMIN" } }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, role: true, color: true } }),
    listAgents(),
  ]);
  const store = await cookies();
  const activePersonaId = store.get(PERSONA_COOKIE)?.value ?? users[0]?.id ?? null;
  return NextResponse.json({
    personas: users.map((u) => ({ id: u.id, name: u.name, role: u.role, color: u.color })),
    activePersonaId,
    agents,
  });
}
