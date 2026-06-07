"use client";
import { useEffect, useRef } from "react";
import { speedColor, SPEED_MAX, TOUCH_MS } from "@/lib/sim/constants";
import type { SnapRef } from "@/hooks/useSimState";

const NUM_GUTTER = 34;
const ICON_X = 18;
const TAB_W = 4;
const RIGHT_GUTTER = 40;
const WARN_COL = "#A9761B";
const FAIL_COL = "#AF3A2C";
const HELD_COL = "#8A8174";
const LANE_NUM_COL = "#6B6357";
const FINISH_COL = "#2E7D58";
const COUNT_COL = "#211E18";
const COUNT_DIM = "#8A8174";

function hexA(hex: string, a: number): string {
  const h = hex.replace("#", "");
  return `rgba(${parseInt(h.slice(0, 2), 16)},${parseInt(h.slice(2, 4), 16)},${parseInt(h.slice(4, 6), 16)},${a})`;
}
function lighten(hex: string): string {
  const h = hex.replace("#", "");
  const f = (v: string) => Math.min(255, parseInt(v, 16) + 75);
  return `rgb(${f(h.slice(0, 2))},${f(h.slice(2, 4))},${f(h.slice(4, 6))})`;
}

export function SimCanvas({
  snapRef,
  showTabs,
  tooltipRef,
}: {
  snapRef: React.RefObject<SnapRef>;
  showTabs: boolean;
  tooltipRef: React.RefObject<HTMLDivElement | null>;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hoverRef = useRef(-1);
  const showTabsRef = useRef(showTabs);
  showTabsRef.current = showTabs;

  useEffect(() => {
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext("2d")!;
    ctx.imageSmoothingEnabled = true;
    let raf = 0;
    let W = 0,
      H = 0;
    // Per-route displayed progress, eased toward the authoritative target so
    // reconciliation never snaps. Keyed by route index; persists across frames.
    const disp = new Map<number, number>();
    let lastFrame = performance.now();
    const SMOOTH_TAU = 0.09; // seconds; lower = snappier, higher = softer

    const resize = () => {
      const r = canvas.parentElement!.getBoundingClientRect();
      W = Math.max(360, Math.floor(r.width));
      H = Math.max(240, Math.floor(r.height));
      canvas.width = W;
      canvas.height = H;
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas.parentElement!);

    const draw = () => {
      const sr = snapRef.current;
      const data = sr?.data;
      ctx.fillStyle = getComputedStyle(document.body).getPropertyValue("--bg-void").trim() || "#07080f";
      ctx.fillRect(0, 0, W, H);
      if (!data) {
        raf = requestAnimationFrame(draw);
        return;
      }
      const now = performance.now();
      // Frame-rate-independent smoothing factor for easing display→target.
      const frameDt = Math.min(0.1, Math.max(0, (now - lastFrame) / 1000));
      lastFrame = now;
      const ease = 1 - Math.exp(-frameDt / SMOOTH_TAU);
      // Seconds since the latest snapshot — used to extrapolate cars to *now*
      // at the same velocity the server integrates (progress += eff*speedMul*dt).
      const elapsed = Math.min(2, (now - sr!.at) / 1000);
      const laneN = data.laneCount;
      const laneH = H / laneN;
      const startX = NUM_GUTTER + TAB_W + 6;
      const finishX = W - RIGHT_GUTTER;
      const track = finishX - startX;

      ctx.textBaseline = "middle";
      for (const r of data.routes) {
        const i = r.index;
        const cy = (i + 0.5) * laneH;
        const ry = Math.round(cy);
        const ly = i * laneH;
        const held = r.status === "HELD" || r.status === "CLOSED";
        const moving = !data.paused && !held;
        // Authoritative position extrapolated to now; clamp at the finish so a
        // car that completes its run visibly parks at the destination until the
        // server's reset snapshot arrives.
        const target = Math.min(1, r.progress + (moving ? r.effectiveSpeed * data.speedMul * elapsed : 0));
        let d = disp.get(r.index);
        if (d === undefined || target < d - 0.25) {
          // First sight, or a lap reset (1→0): jump rather than glide backward.
          d = target;
        } else {
          d += (target - d) * ease;
        }
        disp.set(r.index, d);
        const prog = d;
        const x = startX + prog * track;
        const col = held ? HELD_COL : speedColor(r.effectiveSpeed);

        // alt band
        if (i % 2) {
          ctx.fillStyle = "rgba(33,30,24,0.025)";
          ctx.fillRect(0, ly, W, laneH);
        }
        // watch wash (agent influence)
        if (r.influences.length) {
          ctx.fillStyle = hexA(r.influences[0].color, 0.06);
          ctx.fillRect(NUM_GUTTER, ly, W - NUM_GUTTER, laneH);
        }
        // last-interacted highlight (agent color, fading)
        if (r.touch) {
          const age = Date.now() - r.touch.at;
          if (age < TOUCH_MS) {
            ctx.fillStyle = hexA(r.touch.color, 0.24 * (1 - age / TOUCH_MS));
            ctx.fillRect(NUM_GUTTER, ly, W - NUM_GUTTER, laneH);
          }
        }
        // fail flash (red)
        if (r.failedFlash) {
          const pulse = 0.18 + 0.16 * Math.abs(Math.sin(now / 160));
          ctx.fillStyle = hexA(FAIL_COL, pulse);
          ctx.fillRect(NUM_GUTTER, ly, W - NUM_GUTTER, laneH);
        }
        // warning (yellow, pulsing) — top priority
        if (r.warn) {
          const pulse = 0.11 + 0.11 * Math.abs(Math.sin(now / 260));
          ctx.fillStyle = hexA(WARN_COL, pulse);
          ctx.fillRect(NUM_GUTTER, ly, W - NUM_GUTTER, laneH);
        }

        // lane number
        ctx.fillStyle = hexA(r.warn ? WARN_COL : LANE_NUM_COL, r.warn ? 0.9 : 0.7);
        ctx.font = "10px monospace";
        ctx.textAlign = "left";
        ctx.fillText(String(i).padStart(2, "0"), 2, ry);

        // status icon
        drawStatusIcon(ctx, ry, laneH, r.warn, r.failedFlash, r.touch, now);

        // influence tabs
        if (showTabsRef.current && r.influences.length) {
          const th = laneH / r.influences.length;
          for (let k = 0; k < r.influences.length; k++) {
            ctx.fillStyle = r.influences[k].color;
            ctx.fillRect(NUM_GUTTER, ly + k * th, TAB_W, Math.max(1, th - 0.5));
          }
        }

        // track baseline
        ctx.fillStyle = held ? hexA(LANE_NUM_COL, 0.18) : hexA("#211E18", 0.08);
        ctx.fillRect(startX, ry, track, 1);
        // finish marker
        ctx.fillStyle = hexA(FINISH_COL, 0.55);
        ctx.fillRect(finishX, ly + 1, 1, Math.max(1, laneH - 2));

        // progress fill
        ctx.fillStyle = hexA(col, held ? 0.1 : 0.18);
        ctx.fillRect(startX, ry, Math.max(0, x - startX), 1);

        // car — parks at the finish during the cooldown between runs
        const cw = Math.min(9, Math.max(5, laneH - 4));
        const ch = Math.max(3, Math.min(6, laneH - 4));
        const cx = Math.round(Math.min(x, finishX));
        const cyTop = Math.round(cy - ch / 2);
        if (!held && r.effectiveSpeed > SPEED_MAX * 0.7) {
          ctx.fillStyle = hexA(col, 0.25);
          ctx.fillRect(cx - 6, cyTop + 1, 6, Math.max(1, ch - 2));
        }
        ctx.fillStyle = r.cooldown ? hexA(col, 0.5) : col;
        ctx.fillRect(cx - cw, cyTop, cw, ch);
        ctx.fillStyle = held ? "#8C8AA0" : lighten(col);
        ctx.fillRect(cx - 2, cyTop, 2, ch);
        if (held) {
          ctx.fillStyle = FAIL_COL;
          ctx.fillRect(cx - cw - 3, cyTop, 1, ch);
        }

        // delivery counter
        ctx.fillStyle = r.count > 0 ? hexA(COUNT_COL, 0.85) : hexA(COUNT_DIM, 0.7);
        ctx.font = "11px monospace";
        ctx.textAlign = "left";
        ctx.fillText(String(r.count), finishX + 6, ry);
      }

      // hovered lane
      if (hoverRef.current >= 0) {
        ctx.fillStyle = "rgba(90,74,140,0.07)";
        ctx.fillRect(NUM_GUTTER, hoverRef.current * laneH, W - NUM_GUTTER, laneH);
      }

      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);

    // pointer
    const onMove = (e: MouseEvent) => {
      const data = snapRef.current?.data;
      const tip = tooltipRef.current;
      if (!data || !tip) return;
      const rect = canvas.getBoundingClientRect();
      const laneN = data.laneCount;
      const i = Math.max(0, Math.min(laneN - 1, Math.floor(((e.clientY - rect.top) / rect.height) * laneN)));
      hoverRef.current = i;
      const r = data.routes[i];
      if (!r) return;
      tip.innerHTML =
        `<div class="tt-title">Route ${String(i).padStart(2, "0")}</div>` +
        `<div class="tt-row">progress <b>${Math.round(r.progress * 100)}%</b></div>` +
        `<div class="tt-row">speed <b>${r.speedPct}%</b>${r.multiplier !== 1 ? ` <span style="color:var(--neon-amber)">(×${r.multiplier.toFixed(2)})</span>` : ""}</div>` +
        `<div class="tt-row">delivered <b>${r.count}</b></div>` +
        (r.warn ? `<div class="tt-row"><b style="color:var(--neon-amber)">▲ WARNING · late</b></div>` : "") +
        (r.status === "HELD" ? `<div class="tt-row"><b style="color:var(--neon-red)">ON HOLD</b></div>` : "") +
        (r.influences.length ? `<div class="tt-row" style="margin-top:4px">${r.influences.map((a) => `<span style="color:${a.color}">◉ ${a.name}</span>`).join("<br>")}</div>` : "");
      tip.style.display = "block";
      let x = e.clientX + 14,
        y = e.clientY + 14;
      const tr = tip.getBoundingClientRect();
      if (x + tr.width > innerWidth - 8) x = e.clientX - tr.width - 14;
      if (y + tr.height > innerHeight - 8) y = e.clientY - tr.height - 14;
      tip.style.left = x + "px";
      tip.style.top = y + "px";
    };
    const onLeave = () => {
      hoverRef.current = -1;
      if (tooltipRef.current) tooltipRef.current.style.display = "none";
    };
    canvas.addEventListener("mousemove", onMove);
    canvas.addEventListener("mouseleave", onLeave);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      canvas.removeEventListener("mousemove", onMove);
      canvas.removeEventListener("mouseleave", onLeave);
    };
  }, [snapRef, tooltipRef]);

  return <canvas id="sim" ref={canvasRef} />;
}

function drawStatusIcon(
  ctx: CanvasRenderingContext2D,
  ry: number,
  laneH: number,
  warn: boolean,
  fail: boolean,
  touch: { color: string; at: number } | null,
  now: number,
) {
  if (warn) {
    const blink = 0.45 + 0.55 * Math.abs(Math.sin(now / 240));
    const h = Math.min(8, Math.max(5, laneH - 3)),
      w = h;
    ctx.beginPath();
    ctx.moveTo(ICON_X, ry - h / 2);
    ctx.lineTo(ICON_X + w / 2, ry + h / 2);
    ctx.lineTo(ICON_X - w / 2, ry + h / 2);
    ctx.closePath();
    ctx.fillStyle = hexA(WARN_COL, blink);
    ctx.fill();
    ctx.fillStyle = "rgba(10,8,0,0.85)";
    ctx.fillRect(ICON_X, ry - 1, 1, 2);
    ctx.fillRect(ICON_X, ry + 2, 1, 1);
  } else if (fail) {
    const d = Math.min(7, Math.max(4, laneH - 5));
    ctx.strokeStyle = FAIL_COL;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(ICON_X - d / 2, ry - d / 2);
    ctx.lineTo(ICON_X + d / 2, ry + d / 2);
    ctx.moveTo(ICON_X + d / 2, ry - d / 2);
    ctx.lineTo(ICON_X - d / 2, ry + d / 2);
    ctx.stroke();
  } else if (touch) {
    const age = Date.now() - touch.at;
    if (age < TOUCH_MS) {
      const a = Math.max(0.5, 1 - age / TOUCH_MS);
      const d = Math.min(6, Math.max(3, laneH - 6));
      ctx.fillStyle = hexA(touch.color, a);
      ctx.fillRect(Math.round(ICON_X - d / 2), Math.round(ry - d / 2), d, d);
    }
  }
}
