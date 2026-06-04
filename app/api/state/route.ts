import { NextResponse } from "next/server";
import { ensureRuntimeStarted } from "@/lib/runtime/boot";
import { snapshot } from "@/lib/runtime/world";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  await ensureRuntimeStarted();
  return NextResponse.json(snapshot());
}
