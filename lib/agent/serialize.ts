import "server-only";
import type { Content } from "@google/genai";
import type { Message } from "@prisma/client";

export type StoredToolCall = { id?: string; name: string; args: unknown };
export type StoredToolResult = { id?: string; name: string; response: unknown };

/**
 * Convert stored Message rows into Gemini Content[] history.
 * - USER       → { role: "user",  parts: [{ text }] }
 * - ASSISTANT  → { role: "model", parts: [{ text }, { functionCall }, ...] }
 * - TOOL       → { role: "user",  parts: [{ functionResponse }, ...] }  (Gemini quirk)
 */
export function messagesToContents(messages: Message[]): Content[] {
  const contents: Content[] = [];
  for (const m of messages) {
    if (m.role === "USER") {
      contents.push({ role: "user", parts: [{ text: m.content ?? "" }] });
    } else if (m.role === "ASSISTANT") {
      const parts: NonNullable<Content["parts"]> = [];
      if (m.content) parts.push({ text: m.content });
      const calls = (m.toolCalls as StoredToolCall[] | null) ?? [];
      for (const c of calls) {
        parts.push({ functionCall: { name: c.name, args: (c.args ?? {}) as Record<string, unknown> } });
      }
      if (parts.length) contents.push({ role: "model", parts });
    } else if (m.role === "TOOL") {
      const results = (m.toolResults as StoredToolResult[] | null) ?? [];
      const parts: NonNullable<Content["parts"]> = results.map((r) => ({
        functionResponse: { name: r.name, response: (r.response ?? {}) as Record<string, unknown> },
      }));
      if (parts.length) contents.push({ role: "user", parts });
    }
  }
  return contents;
}
