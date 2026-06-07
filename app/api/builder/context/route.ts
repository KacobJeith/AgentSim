import { NextResponse } from "next/server";
import { snapshot } from "@/lib/runtime/world";
import { listAgents } from "@/lib/api/agents";
import { ensureRuntimeStarted } from "@/lib/runtime/boot";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Live fleet summary for the *client* builder (hero stat + test narration).
 * Mirrors what the builder LLM is grounded in, but trimmed for the browser:
 * lane count, top-line metrics, the slowest routes (for dry-run targets), and
 * the agents already deployed. Best-effort; never throws.
 */
export async function GET() {
  try {
    await ensureRuntimeStarted();
    const snap = snapshot();
    const slowest = [...snap.routes]
      .filter((r) => !r.cooldown && r.status === "ACTIVE")
      .sort((a, b) => a.speedPct - b.speedPct)
      .slice(0, 6)
      .map((r) => ({ index: r.index, label: r.label, pct: r.speedPct }));

    let agents: Array<{ name: string; whatItDoes: string }> = [];
    try {
      agents = (await listAgents()).map((a) => ({ name: a.name, whatItDoes: a.whatItDoes }));
    } catch {
      /* listing is best-effort */
    }

    return NextResponse.json({
      laneCount: snap.laneCount,
      metrics: snap.metrics,
      slowest,
      agents,
    });
  } catch {
    return NextResponse.json({ laneCount: 0, metrics: { delivered: 0, throughput: 0, avgSpeed: 0, activeAgents: 0 }, slowest: [], agents: [] });
  }
}
