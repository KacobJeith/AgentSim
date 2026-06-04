import "server-only";
import { prisma } from "@/lib/db";
import { getWorld } from "@/lib/runtime/world";

/** Append a line to the activity feed (right-hand terminal). Best-effort. */
export async function logActivity(opts: {
  agentId?: string | null;
  userId?: string | null;
  color?: string;
  tag?: string;
  text: string;
  level?: "ACTION" | "SYSTEM" | "ALERT";
}) {
  try {
    await prisma.activityEvent.create({
      data: {
        agentId: opts.agentId ?? null,
        userId: opts.userId ?? null,
        color: opts.color ?? "#9aa0c4",
        tag: opts.tag ?? "SYS",
        text: opts.text,
        level: opts.level ?? "ACTION",
      },
    });
  } catch {
    /* logging must never break the runtime */
  }
}

/** Resolve the persisted Route id for a lane index (routes are seeded once). */
async function routeIdForIndex(index: number): Promise<string | null> {
  try {
    const r = await prisma.route.findUnique({ where: { index }, select: { id: true } });
    return r?.id ?? null;
  } catch {
    return null;
  }
}

/** Record an Intervention row (the extensible paper trail). Best-effort. */
export async function recordIntervention(opts: {
  agentId?: string | null;
  ownerUserId: string;
  routeIndex: number;
  kind: string;
  params?: Record<string, unknown>;
}) {
  try {
    const routeId = await routeIdForIndex(opts.routeIndex);
    if (!routeId) return;
    const w = getWorld();
    await prisma.intervention.create({
      data: {
        agentId: opts.agentId ?? null,
        ownerUserId: opts.ownerUserId,
        routeId,
        runSeq: w.lanes[opts.routeIndex]?.run.seq ?? 0,
        kind: opts.kind,
        params: (opts.params ?? {}) as never,
      },
    });
    // reflect status changes on the Route row when relevant
    if (opts.kind === "HOLD" || opts.kind === "BLOCKAGE") {
      await prisma.route.update({ where: { id: routeId }, data: { status: "HELD" } }).catch(() => {});
    } else if (opts.kind === "RELEASE") {
      await prisma.route.update({ where: { id: routeId }, data: { status: "ACTIVE" } }).catch(() => {});
    }
  } catch {
    /* never break the runtime */
  }
}
