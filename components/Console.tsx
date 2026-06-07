"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useSimState } from "@/hooks/useSimState";
import { useActivity } from "@/hooks/useActivity";
import { SimCanvas } from "./SimCanvas";
import { ChatView } from "./ChatView";
import { Tweaks } from "./Tweaks";
import { CapBadge } from "./CapBadge";
import { roleLabel } from "./labels";
import type { AgentListItem } from "@/lib/api/agents";

type Persona = { id: string; name: string | null; role: string; color: string };

export default function Console() {
  const router = useRouter();
  const { snap, ref } = useSimState();
  const { lines, outbox, clear } = useActivity();

  const [personas, setPersonas] = useState<Persona[]>([]);
  const [activePersonaId, setActivePersonaId] = useState<string | null>(null);
  const [agents, setAgents] = useState<AgentListItem[]>([]);
  const [open, setOpen] = useState<{ conversationId: string; persona: Persona } | null>(null);

  const [paused, setPaused] = useState(false);
  const [speedMul, setSpeedMul] = useState(1);

  const [palette, setPalette] = useState("paper");
  const [laneCount, setLaneCount] = useState(64);
  const [showTabs, setShowTabs] = useState(true);

  const tooltipRef = useRef<HTMLDivElement>(null);
  const logBodyRef = useRef<HTMLDivElement>(null);

  const refetchAgents = useCallback(async () => {
    const res = await fetch("/api/agents", { cache: "no-store" });
    if (res.ok) setAgents((await res.json()).agents);
  }, []);

  useEffect(() => {
    (async () => {
      const res = await fetch("/api/bootstrap", { cache: "no-store" });
      if (!res.ok) return;
      const b = await res.json();
      setPersonas(b.personas);
      setActivePersonaId(b.activePersonaId);
      setAgents(b.agents);
    })();
  }, []);

  useEffect(() => {
    if (snap) {
      setLaneCount(snap.laneCount);
    }
  }, [snap?.laneCount]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    document.body.dataset.palette = palette;
  }, [palette]);

  useEffect(() => {
    if (logBodyRef.current) {
      const el = logBodyRef.current;
      if (el.scrollHeight - el.scrollTop - el.clientHeight < 80) el.scrollTop = el.scrollHeight;
    }
  }, [lines]);

  const control = (body: Record<string, unknown>) => fetch("/api/control", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  // Persona chips now filter the agent list to a single author. Clicking the
  // active chip again clears the filter. Selecting one also makes it the active
  // identity for "chat with sim".
  const pickPersona = async (p: Persona) => {
    const next = p.id === activePersonaId ? null : p.id;
    setActivePersonaId(next);
    if (next) await fetch("/api/personas", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ userId: p.id }) });
  };

  // Open the active persona's persistent "chat with the sim" thread.
  const openSimChat = async () => {
    const res = await fetch("/api/agents", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "sim_chat" }) });
    if (!res.ok) return;
    const data = await res.json();
    setOpen({ conversationId: data.conversationId, persona: data.persona });
  };

  // Agent building lives in the Agent Builder; route there.
  const addAgent = () => router.push("/builder");

  const openAgent = (a: AgentListItem) => {
    setOpen({ conversationId: a.conversationId, persona: { id: "", name: a.ownerName, role: a.ownerRole, color: a.color } });
  };

  const toggleAgent = async (a: AgentListItem, enabled: boolean) => {
    await fetch("/api/agents", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "toggle", agentId: a.id, enabled }) });
    refetchAgents();
  };

  const decommission = async (a: AgentListItem) => {
    await fetch("/api/agents", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "decommission", agentId: a.id }) });
    setOpen(null);
    refetchAgents();
  };

  const deleteAgent = async (a: AgentListItem) => {
    if (!confirm(`Delete "${a.name}"? This permanently removes the agent and its build conversation. This can't be undone.`)) return;
    await fetch("/api/agents", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "delete", agentId: a.id }) });
    setOpen(null);
    refetchAgents();
  };

  const setSpeed = (m: number) => {
    setSpeedMul(m);
    control({ speedMul: m });
  };
  const togglePlay = () => {
    const p = !paused;
    setPaused(p);
    control({ paused: p });
  };
  const restartSim = () => {
    if (!confirm("Restart the sim? Routes and metrics reset to a fresh start. Your agents stay deployed.")) return;
    control({ restart: true });
  };
  const onLaneCount = (n: number) => {
    setLaneCount(n);
    control({ laneCount: n });
  };

  const m = snap?.metrics ?? { delivered: 0, throughput: 0, avgSpeed: 1, activeAgents: 0 };
  const spPct = Math.round(m.avgSpeed * 100);
  const spClass = spPct > 75 ? "good" : spPct > 45 ? "warn" : "bad";
  const activeAgent = open ? agents.find((a) => a.conversationId === open.conversationId) : undefined;
  const activePersona = personas.find((p) => p.id === activePersonaId);
  const visibleAgents = activePersona ? agents.filter((a) => a.ownerRole === activePersona.role) : agents;

  return (
    <div id="app">
      {/* TOP BAR */}
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark" />
          <div>
            <div className="brand-name pixel">SIM</div>
            <div className="brand-sub">AGENT BONANZA</div>
          </div>
          <span className="live-pip"><i />LIVE</span>
        </div>
        <div className="stats">
          <div className="stat"><div className="stat-label">Delivered</div><div className="stat-val">{m.delivered.toLocaleString()}</div></div>
          <div className="stat"><div className="stat-label">Throughput</div><div className="stat-val">{m.throughput}<span className="u">/min</span></div></div>
          <div className="stat"><div className="stat-label">Avg Speed</div><div className={"stat-val " + spClass}>{spPct}<span className="u">%</span></div></div>
          <div className="stat"><div className="stat-label">Active Agents</div><div className="stat-val">{m.activeAgents}</div></div>
        </div>
        <div className="controls">
          <div className="speed-group">
            {[1, 2, 4].map((s) => (
              <button key={s} className={"speed-btn" + (speedMul === s ? " active" : "")} onClick={() => setSpeed(s)}>{s}×</button>
            ))}
          </div>
          <button className={"icon-btn" + (paused ? " play" : "")} onClick={togglePlay} title={paused ? "Resume" : "Pause"}>{paused ? "▶" : "⏸"}</button>
          <button className="icon-btn restart" onClick={restartSim} title="Restart sim — resets routes &amp; metrics, keeps agents">↻</button>
        </div>
      </header>

      {/* LEFT NAV */}
      <aside className="nav">
        <div className="nav-head">
          <div className="nav-title pixel">AGENT <span>NAV</span></div>
          <div className="count-badge">{visibleAgents.length}</div>
        </div>
        <div className="persona-wrap">
          <div className="persona-bar">
            {personas.map((p) => (
              <button key={p.id} className={"persona" + (p.id === activePersonaId ? " active" : "")} style={{ ["--pc" as string]: p.color }} onClick={() => pickPersona(p)} title={p.id === activePersonaId ? `Showing ${p.name}'s agents — click to clear filter` : `Show only ${p.name}'s agents · ${roleLabel(p.role)}`}>
                <span className="persona-av">{(p.name ?? "?")[0]}</span>
                <span className="persona-txt"><b>{p.name}</b><i>{roleLabel(p.role)}</i></span>
              </button>
            ))}
          </div>
        </div>
        <div className="nav-actions">
          <button className="add-agent-btn" onClick={addAgent} title="Build a background agent in the Agent Builder">+ AGENT</button>
        </div>
        <div className="thread-list">
          {visibleAgents.length === 0 && (
            activePersona ? (
              <div className="empty-state"><span className="big">□</span>No agents authored by<br /><b>{activePersona.name}</b> yet.<br />Click the chip again to<br />show all agents.</div>
            ) : (
              <div className="empty-state"><span className="big">□</span>No agents yet.<br />Pick a persona above, then<br /><b style={{ color: "var(--neon-green)" }}>+ Agent</b> to build one<br />in the Agent Builder.</div>
            )
          )}
          {visibleAgents.map((a) => (
            <div key={a.id} className={"thread" + (a.enabled ? "" : " off")} style={{ ["--tc" as string]: a.color }}>
              <div className="thread-dot" onClick={() => openAgent(a)} />
              <div className="thread-body" onClick={() => openAgent(a)}>
                <div className="thread-title">{a.name}</div>
                <div className="thread-last">{a.lastLine ?? "No brief yet…"}</div>
                <div className="thread-meta">{a.enabled ? `${a.triggerType.toLowerCase()} · ${a.routesAffected} routes` : "paused"}</div>
              </div>
              <div className={"toggle" + (a.enabled ? " on" : "")} style={{ ["--ac" as string]: a.color }} title={a.enabled ? "Active" : "Paused"} onClick={(e) => { e.stopPropagation(); toggleAgent(a, !a.enabled); }}><i /></div>
              <div className="cap-wrap"><CapBadge capability={a.capability} canDefineData={a.canDefineData} /></div>
            </div>
          ))}
        </div>

        <div className="nav-foot">
          <button className="sim-chat-btn" onClick={openSimChat} title="Live chat with the sim — ask about routes or take action directly">CHAT WITH SIM</button>
        </div>

        {open && (
          <ChatView
            conversationId={open.conversationId}
            persona={open.persona}
            agent={activeAgent}
            onClose={() => setOpen(null)}
            onChanged={refetchAgents}
            onToggle={(enabled) => activeAgent && toggleAgent(activeAgent, enabled)}
            onDecommission={() => activeAgent && decommission(activeAgent)}
            onDelete={() => activeAgent && deleteAgent(activeAgent)}
            onEdit={activeAgent ? () => router.push("/builder?agent=" + activeAgent.id) : undefined}
          />
        )}
      </aside>

      {/* STAGE */}
      <main className="stage">
        <SimCanvas snapRef={ref} showTabs={showTabs} tooltipRef={tooltipRef} />
        <div className="vignette" />
        <div className="edge-label depot">█ DEPOT</div>
        <div className="edge-label dest">DESTINATION █</div>
        <div className="sim-legend">
          <span><i className="ic-warn" />Warning · route running late</span>
          <span><i className="ic-fail" />Delivery failed</span>
          <span><i className="ic-touch" />Last agent to act on the route</span>
          <span><i className="ic-watch" />Agent watching / owns the route</span>
        </div>
        <div className="tooltip" ref={tooltipRef} />
      </main>

      {/* RIGHT LOG */}
      <aside className="log-panel">
        <div className="log-head">
          <div className="log-title pixel">ACTIVITY <span>LOG</span></div>
          <div className="log-tools">
            <span className="outbox-pip">✉ {outbox.queued + outbox.sent}</span>
            <span className="log-live"><i />STREAM</span>
            <button className="log-clear" onClick={clear} title="Clear log">CLR</button>
          </div>
        </div>
        <div className="log-body" ref={logBodyRef}>
          {lines.map((l) => (
            <div key={l.id} className={"log-line" + (l.level === "SYSTEM" ? " sys" : l.level === "ALERT" ? " alert" : "")} style={{ ["--lc" as string]: l.color }}>
              <span className="log-ts">{ts(l.at)}</span>
              {l.level === "SYSTEM" ? <span className="log-sys">SYS</span> : <span className="log-tag">▌{l.tag}</span>}{" "}
              <span className="log-msg">{l.text}</span>
            </div>
          ))}
        </div>
        <div className="log-prompt"><span className="caret">&gt;</span><span className="blink">█</span></div>
      </aside>

      <Tweaks palette={palette} setPalette={setPalette} laneCount={laneCount} setLaneCount={onLaneCount} showTabs={showTabs} setShowTabs={setShowTabs} />
    </div>
  );
}

function ts(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
