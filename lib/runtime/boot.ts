import "server-only";
import { reloadFields } from "@/lib/runtime/fields";
import { syncAgentsFromDb } from "@/lib/runtime/registry";
import { startScheduler } from "@/lib/runtime/scheduler";

const g = globalThis as unknown as { __simBooted?: boolean; __simBooting?: Promise<void> };

/** Idempotently load agents/fields from the DB and start the background runtime. */
export async function ensureRuntimeStarted(): Promise<void> {
  if (g.__simBooted) return;
  if (g.__simBooting) return g.__simBooting;
  g.__simBooting = (async () => {
    try {
      await reloadFields();
      await syncAgentsFromDb();
      await startScheduler();
      g.__simBooted = true;
    } catch {
      // Likely DB not ready yet — allow a later retry.
      g.__simBooting = undefined;
    }
  })();
  return g.__simBooting;
}
