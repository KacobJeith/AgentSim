"use client";
import { useEffect, useRef, useState } from "react";
import { streamChat, type StreamEvent } from "./chatStream";
import { roleLabel } from "./labels";
import type { AgentListItem } from "@/lib/api/agents";

type Persona = { id: string; name: string | null; role: string; color: string };
type Item =
  | { role: "me" | "agent"; text: string }
  | { role: "effect"; chips: string[] }
  | { role: "approval"; pendingActionId: string; tools: Array<{ name: string; args: unknown; description: string }> }
  | { role: "typing" };

type StoredMsg = { id: string; role: string; content: string | null; toolCalls: unknown; toolResults: unknown };

export function ChatView({
  conversationId,
  persona,
  agent,
  onClose,
  onChanged,
  onToggle,
  onDecommission,
  onDelete,
  onEdit,
}: {
  conversationId: string;
  persona: Persona;
  agent?: AgentListItem;
  onClose: () => void;
  onChanged: () => void;
  onToggle: (enabled: boolean) => void;
  onDecommission: () => void;
  onDelete?: () => void;
  onEdit?: () => void;
}) {
  const [items, setItems] = useState<Item[]>([]);
  const [title, setTitle] = useState(agent?.name ?? "SIM chat");
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const tc = persona.color;

  const rebuild = (msgs: StoredMsg[]): Item[] => {
    const out: Item[] = [];
    msgs.forEach((m, i) => {
      if (m.role === "USER") out.push({ role: "me", text: m.content ?? "" });
      else if (m.role === "ASSISTANT") {
        if (m.content) out.push({ role: "agent", text: m.content });
        const calls = (m.toolCalls as Array<{ name: string; args: unknown }> | null) ?? [];
        const next = msgs[i + 1];
        if (calls.length && (!next || next.role !== "TOOL")) {
          out.push({
            role: "approval",
            pendingActionId: m.id,
            tools: calls.map((c) => ({ name: c.name, args: c.args, description: describeArgs(c.name, c.args) })),
          });
        }
      } else if (m.role === "TOOL") {
        const results = (m.toolResults as Array<{ response: { ok: boolean; summary?: string; error?: string } }> | null) ?? [];
        const chips = results.map((r) => (r.response.ok ? r.response.summary ?? "done" : "⚠ " + (r.response.error ?? "failed")));
        if (chips.length) out.push({ role: "effect", chips });
      }
    });
    return out;
  };

  const load = async () => {
    const res = await fetch(`/api/conversation?id=${conversationId}`, { cache: "no-store" });
    if (!res.ok) return;
    const conv = await res.json();
    setTitle(conv.agent?.name ?? conv.title ?? "SIM chat");
    setItems(rebuild(conv.messages));
  };

  useEffect(() => {
    load();
    setTimeout(() => inputRef.current?.focus(), 80);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId]);

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
  }, [items]);

  const handle = async (body: unknown) => {
    setBusy(true);
    setItems((p) => [...p, { role: "typing" }]);
    let streamText = "";
    let changed = false;
    const apply = (ev: StreamEvent) => {
      if (ev.type === "text_delta") {
        streamText += ev.delta;
        setItems((p) => {
          const next = p.filter((x) => x.role !== "typing");
          const last = next[next.length - 1];
          if (last && last.role === "agent") next[next.length - 1] = { role: "agent", text: streamText };
          else next.push({ role: "agent", text: streamText });
          return next;
        });
      } else if (ev.type === "tool_result") {
        setItems((p) => [...p.filter((x) => x.role !== "typing"), { role: "effect", chips: [ev.ok ? ev.summary : "⚠ " + (ev.error ?? "failed")] }]);
      } else if (ev.type === "confirmation_required") {
        setItems((p) => [...p.filter((x) => x.role !== "typing"), { role: "approval", pendingActionId: ev.pendingActionId, tools: ev.tools }]);
      } else if (ev.type === "agent_changed") {
        changed = true;
      } else if (ev.type === "error") {
        setItems((p) => [...p.filter((x) => x.role !== "typing"), { role: "agent", text: "⚠ " + ev.message }]);
      }
    };
    try {
      await streamChat(body, apply);
    } catch {
      setItems((p) => p.filter((x) => x.role !== "typing"));
    }
    await load();
    if (changed) onChanged();
    setBusy(false);
  };

  const send = async () => {
    const text = inputRef.current?.value.trim();
    if (!text || busy) return;
    inputRef.current!.value = "";
    inputRef.current!.style.height = "auto";
    setItems((p) => [...p, { role: "me", text }]);
    await handle({ conversationId, text });
  };

  const resume = async (pendingActionId: string, approved: boolean) => {
    setItems((p) => p.filter((x) => x.role !== "approval"));
    await handle({ conversationId, pendingActionId, approved });
  };

  return (
    <div className="chat-view open" style={{ ["--tc" as string]: tc }}>
      <div className="chat-head">
        <button className="chat-back" onClick={onClose} title="Back">←</button>
        <div className="chat-persona-av" style={{ background: tc }}>{(persona.name ?? "?")[0]}</div>
        <div className="chat-head-txt">
          <div className="t">{title}</div>
          <div className="s"><span style={{ color: tc }}>{persona.name}</span> · {roleLabel(persona.role)}</div>
        </div>
        {agent && (
          <>
            {onEdit && <button className="chat-edit" onClick={onEdit} title="Edit this agent in the Agent Builder">EDIT</button>}
            <div className={"toggle" + (agent.enabled ? " on" : "")} style={{ ["--ac" as string]: tc }} title={agent.enabled ? "Active" : "Paused"} onClick={() => onToggle(!agent.enabled)}><i /></div>
            <button className="chat-del" onClick={onDecommission} title="Decommission agent — retire but keep its history">✕</button>
            {onDelete && <button className="chat-del danger" onClick={onDelete} title="Delete agent — permanently remove it and its conversation">🗑</button>}
          </>
        )}
      </div>

      <div className="chat-messages" ref={bodyRef}>
        {agent && <DeployedCard agent={agent} persona={persona} tc={tc} />}
        {!agent && items.length === 0 && (
          <div className="chat-intro">
            <div className="intro-line">Chat with the sim about the live fleet — ask about routes or take action directly. SIM-CTRL reads real fleet state and can speed up, slow down, hold, flag, notify, or inject disruptions. To build a background agent, use <b style={{ color: "var(--neon-green)" }}>+ Agent</b> (Agent Builder).</div>
          </div>
        )}
        {items.map((it, i) => (
          <Bubble key={i} item={it} tc={tc} onResume={resume} />
        ))}
      </div>

      <div className="composer">
        <textarea
          ref={inputRef}
          rows={1}
          placeholder="Ask about the routes, or describe what you want done…"
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              send();
            }
          }}
          onInput={(e) => {
            const t = e.currentTarget;
            t.style.height = "auto";
            t.style.height = Math.min(110, t.scrollHeight) + "px";
          }}
        />
        <button className="send-btn" onClick={send} title="Send">➤</button>
      </div>
    </div>
  );
}

function Bubble({ item, tc, onResume }: { item: Item; tc: string; onResume: (id: string, ok: boolean) => void }) {
  if (item.role === "typing") return <div className="msg agent"><div className="agent-av">◈</div><div className="bubble typing"><i /><i /><i /></div></div>;
  if (item.role === "effect") return <div className="msg-effect">{item.chips.map((c, i) => <span key={i} className="eff-chip">{c}</span>)}</div>;
  if (item.role === "approval")
    return (
      <div className="approval" style={{ ["--tc" as string]: tc }}>
        <div className="ap-head">APPROVAL REQUIRED</div>
        {item.tools.map((t, i) => (
          <div key={i} className="ap-body">{t.description}<div className="ap-tool">{t.name}</div></div>
        ))}
        <div className="ap-actions">
          <button className="ap-btn approve" onClick={() => onResume(item.pendingActionId, true)}>APPROVE &amp; DEPLOY</button>
          <button className="ap-btn decline" onClick={() => onResume(item.pendingActionId, false)}>DECLINE</button>
        </div>
      </div>
    );
  if (item.role === "me") return <div className="msg me"><div className="bubble">{item.text}</div></div>;
  return <div className="msg agent"><div className="agent-av">◈</div><div className="bubble">{item.text}</div></div>;
}

function DeployedCard({ agent, persona, tc }: { agent: AgentListItem; persona: Persona; tc: string }) {
  const statusLabel = agent.status === "ACTIVE" ? "Live" : agent.status === "PAUSED" ? "Paused" : agent.status === "DRAFT" ? "Draft" : "Retired";
  const statusClass = agent.status === "ACTIVE" ? "live" : agent.status === "PAUSED" ? "paused" : "draft";
  return (
    <div className="deployed-card" style={{ ["--tc" as string]: tc }}>
      <div className="dc-does">{agent.whatItDoes}</div>
      <div className="dc-row">
        <span className="k">Agent</span>
        <span className="v">{agent.name} <code>{agent.agentCode}</code></span>
      </div>
      <div className="dc-row">
        <span className="k">Owner</span>
        <span className="v"><span className="dc-av" style={{ background: tc }}>{(persona.name ?? "?")[0]}</span>{persona.name} · {roleLabel(persona.role)}</span>
      </div>
      <div className="dc-row">
        <span className="k">Trigger</span>
        <span className="v">{agent.triggerText}</span>
      </div>
      <div className="dc-row">
        <span className="k">Writes to</span>
        <span className="v dc-tags">{agent.writesTo.length ? agent.writesTo.map((w) => <span key={w} className="dc-tag">{w}</span>) : <span className="dc-tag muted">Read-only</span>}</span>
      </div>
      <div className="dc-row">
        <span className="k">Safeguards</span>
        <span className="v">Audit log · 30-min rollback · 90s override</span>
      </div>
      <div className="dc-row">
        <span className="k">Status</span>
        <span className="v"><span className={"live-dot " + statusClass} />{statusLabel}</span>
      </div>
    </div>
  );
}

function describeArgs(name: string, args: unknown): string {
  if (name === "agent_deploy" && args && typeof args === "object") {
    const a = args as Record<string, unknown>;
    const fields = Array.isArray(a.fields) && a.fields.length ? ` · tracks ${(a.fields as Array<{ key: string }>).map((f) => f.key).join(", ")}` : "";
    return `Deploy "${a.name}" — ${a.triggerType} trigger → ${a.action}${fields}.`;
  }
  return `${name}`;
}
