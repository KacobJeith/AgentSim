"use client";
import { useEffect, useRef, useState } from "react";

export type ActivityLine = {
  id: string;
  agentId: string | null;
  color: string;
  tag: string;
  text: string;
  level: string;
  at: string;
};

const CAP = 320;

export function useActivity(intervalMs = 1000) {
  const [lines, setLines] = useState<ActivityLine[]>([]);
  const [outbox, setOutbox] = useState({ queued: 0, sent: 0 });
  const after = useRef<string | null>(null);
  const cleared = useRef(false);

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const url = after.current ? `/api/activity?after=${encodeURIComponent(after.current)}` : "/api/activity";
        const res = await fetch(url, { cache: "no-store" });
        if (res.ok) {
          const data = (await res.json()) as { events: ActivityLine[]; outbox: { queued: number; sent: number } };
          if (alive) {
            if (data.events.length) {
              after.current = data.events[data.events.length - 1].at;
              setLines((prev) => [...prev, ...data.events].slice(-CAP));
            }
            setOutbox(data.outbox);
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

  const clear = () => {
    cleared.current = true;
    setLines([]);
  };

  return { lines, outbox, clear };
}
