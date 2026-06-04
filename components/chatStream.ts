"use client";

// Mirror of lib/agent/events.ts StreamEvent (client copy — no server imports).
export type StreamEvent =
  | { type: "text_delta"; delta: string }
  | { type: "tool_call"; id: string; name: string; args: unknown; status: "started" }
  | { type: "tool_result"; id: string; name: string; ok: boolean; summary: string; error?: string }
  | { type: "confirmation_required"; pendingActionId: string; tools: Array<{ name: string; args: unknown; description: string }> }
  | { type: "agent_changed" }
  | { type: "error"; message: string }
  | { type: "done" };

export async function streamChat(body: unknown, onEvent: (ev: StreamEvent) => void): Promise<void> {
  const res = await fetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.body) throw new Error("No stream");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const parts = buf.split("\n\n");
    buf = parts.pop() ?? "";
    for (const part of parts) {
      const line = part.trim();
      if (!line.startsWith("data:")) continue;
      try {
        onEvent(JSON.parse(line.slice(5).trim()) as StreamEvent);
      } catch {
        /* ignore parse errors */
      }
    }
  }
}
