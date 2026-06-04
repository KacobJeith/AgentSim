import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { PERSONA_COOKIE } from "@/lib/auth/context";

export const runtime = "nodejs";

const schema = z.object({ userId: z.string() });

export async function POST(req: Request) {
  const { userId } = schema.parse(await req.json());
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
  if (!user) return NextResponse.json({ error: "Unknown persona." }, { status: 404 });
  const store = await cookies();
  store.set(PERSONA_COOKIE, userId, { httpOnly: false, sameSite: "lax", path: "/" });
  return NextResponse.json({ ok: true, activePersonaId: userId });
}
