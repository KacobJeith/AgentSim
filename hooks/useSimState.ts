"use client";
import { useEffect, useRef, useState } from "react";
import type { StateSnapshot } from "@/lib/sim/constants";

export type SnapRef = { data: StateSnapshot | null; at: number };

/** Polls /api/state. Returns reactive `snap` (for metrics) + a ref (for the canvas rAF). */
export function useSimState(intervalMs = 500) {
  const [snap, setSnap] = useState<StateSnapshot | null>(null);
  const ref = useRef<SnapRef>({ data: null, at: 0 });

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const res = await fetch("/api/state", { cache: "no-store" });
        if (res.ok) {
          const data = (await res.json()) as StateSnapshot;
          if (alive) {
            ref.current = { data, at: performance.now() };
            setSnap(data);
          }
        }
      } catch {
        /* ignore */
      }
      if (alive) timer = setTimeout(poll, intervalMs);
    };
    poll();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [intervalMs]);

  return { snap, ref };
}
