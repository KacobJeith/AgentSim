"use client";
import { useState } from "react";
import { MIN_LANE_COUNT, MAX_LANE_COUNT } from "@/lib/sim/constants";

export function Tweaks({
  palette,
  setPalette,
  laneCount,
  setLaneCount,
  showTabs,
  setShowTabs,
}: {
  palette: string;
  setPalette: (v: string) => void;
  laneCount: number;
  setLaneCount: (v: number) => void;
  showTabs: boolean;
  setShowTabs: (v: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  if (!open) return <button className="twk-launch" onClick={() => setOpen(true)}>TWEAKS</button>;
  return (
    <div className="twk">
      <div className="twk-hd">
        TWEAKS
        <button onClick={() => setOpen(false)} aria-label="Close">✕</button>
      </div>
      <div className="twk-bd">
        <div className="twk-row">
          <div className="lbl"><span>Console theme</span></div>
          <div className="twk-seg">
            {["midnight", "signal", "ember"].map((p) => (
              <button key={p} className={palette === p ? "on" : ""} onClick={() => setPalette(p)}>{p}</button>
            ))}
          </div>
        </div>
        <div className="twk-row">
          <div className="lbl"><span>Route lanes</span><span>{laneCount}</span></div>
          <input type="range" min={MIN_LANE_COUNT} max={MAX_LANE_COUNT} step={4} value={laneCount} onChange={(e) => setLaneCount(Number(e.target.value))} />
        </div>
        <div className="twk-toggle">
          <span>Show agent tabs</span>
          <div className={"toggle" + (showTabs ? " on" : "")} style={{ ["--ac" as string]: "#3fdcff" }} onClick={() => setShowTabs(!showTabs)}><i /></div>
        </div>
      </div>
    </div>
  );
}
