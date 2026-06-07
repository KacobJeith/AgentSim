// Shared simulation constants + snapshot types (client + server safe).

export const DEFAULT_LANE_COUNT = 64;
export const MIN_LANE_COUNT = 20;
export const MAX_LANE_COUNT = 120;

// Logical speeds are in units of "progress per second" (progress runs 0..1).
// Fastest run crosses in ~10s, slowest in ~30s.
export const SPEED_MAX = 1 / 10.0;
export const SPEED_MIN = 1 / 30.0;

export function randomBaseSpeed(): number {
  return SPEED_MIN + Math.random() * (SPEED_MAX - SPEED_MIN);
}

// Speed-tier colors — harmonized with the editorial palette, tuned for the light stage.
export const COL_SLOW = "#B5642C"; // burnt orange — running slow
export const COL_MID = "#5A4A8C";  // violet accent — mid
export const COL_FAST = "#2E7D58"; // green — running fast
export const WARN_COL = "#A9761B"; // amber
export const FAIL_COL = "#AF3A2C"; // red

export function speedColor(effPerSec: number): string {
  const r = (effPerSec - SPEED_MIN) / Math.max(1e-6, SPEED_MAX - SPEED_MIN);
  if (r < 0.4) return COL_SLOW;
  if (r < 0.78) return COL_MID;
  return COL_FAST;
}

export const TOUCH_MS = 4500; // agent-interaction highlight lifetime
export const RUN_COOLDOWN_MS = 5000; // idle gap between a finished run and the next in a lane

// ── Snapshot shapes returned by /api/state ───────────────────────────────────
export type RouteInfluence = { agentId: string; color: string; name: string };

export type RouteSnapshot = {
  index: number;
  label: string;
  status: "ACTIVE" | "HELD" | "CLOSED";
  progress: number; // 0..1
  baseSpeed: number; // progress/sec
  effectiveSpeed: number; // progress/sec incl. effects
  speedPct: number; // effective / SPEED_MAX, 0..~140
  multiplier: number; // effective / base
  count: number; // deliveries this route (lifetime)
  warn: boolean;
  failedFlash: boolean; // recently failed a delivery (transient red flash)
  failHold: boolean; // failed and parked: awaiting an agent to clear the flag before it can restart
  touch: { color: string; at: number } | null; // last agent to act
  cooldown: boolean; // idle between runs (no active vehicle in the lane)
  influences: RouteInfluence[];
};

export type SimMetrics = {
  delivered: number;
  throughput: number; // per minute
  avgSpeed: number; // 0..~1.4 (fraction of max)
  activeAgents: number;
};

export type StateSnapshot = {
  running: boolean;
  paused: boolean;
  speedMul: number;
  laneCount: number;
  now: number;
  metrics: SimMetrics;
  routes: RouteSnapshot[];
};
