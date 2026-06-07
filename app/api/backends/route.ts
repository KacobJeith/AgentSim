import { NextResponse } from "next/server";
import { getBackends, listBackends, type SystemId } from "@/lib/backends";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SYSTEMS: SystemId[] = [
  "slack",
  "salesforce",
  "netsuite",
  "email",
  "route_database",
  "cx_database",
  "planning_database",
];

/**
 * Read the mock backends. `GET /api/backends` returns the directory of systems
 * and their collections; `GET /api/backends?system=slack` returns that system's
 * full contents. Skeleton/read-only — writes happen through the deploy handoff.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const system = url.searchParams.get("system") as SystemId | null;
  if (system) {
    if (!SYSTEMS.includes(system)) {
      return NextResponse.json({ error: `Unknown system "${system}".` }, { status: 404 });
    }
    return NextResponse.json({ system, data: getBackends()[system] });
  }
  return NextResponse.json({ systems: listBackends() });
}
