import { NextResponse } from "next/server";
import { z } from "zod";
import { ensureRuntimeStarted } from "@/lib/runtime/boot";
import { setPaused, setSpeedMul, setLaneCount, restartWorld } from "@/lib/runtime/world";
import { MIN_LANE_COUNT, MAX_LANE_COUNT } from "@/lib/sim/constants";

export const runtime = "nodejs";

const schema = z.object({
  paused: z.boolean().optional(),
  speedMul: z.number().optional(),
  laneCount: z.number().int().optional(),
  restart: z.boolean().optional(),
});

export async function POST(req: Request) {
  await ensureRuntimeStarted();
  const body = schema.parse(await req.json());
  if (body.restart) restartWorld();
  if (body.paused != null) setPaused(body.paused);
  if (body.speedMul != null && [1, 2, 4].includes(body.speedMul)) setSpeedMul(body.speedMul);
  if (body.laneCount != null) setLaneCount(Math.max(MIN_LANE_COUNT, Math.min(MAX_LANE_COUNT, body.laneCount)));
  return NextResponse.json({ ok: true });
}
