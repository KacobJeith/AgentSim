import "server-only";
import { prisma } from "@/lib/db";
import { authContextForUser, ForbiddenError, UnauthorizedError, type AuthContext } from "@/lib/auth/context";
import { TOOLS, toolDeclarations } from "@/lib/tools";
import type { ToolResult } from "@/lib/tools/types";
import type { StreamEvent } from "./events";
import { messagesToContents, type StoredToolCall, type StoredToolResult } from "./serialize";
import { buildSystemInstruction } from "./system-prompt";
import { getGeminiClient, getGeminiModel, hasGemini } from "./client";
import { interpretBrief, compileAgentSpec, describeFlat, type FlatAgentSpec } from "@/lib/runtime/authoring";

const MAX_STEPS = 6;

export type RunInput =
  | { kind: "user_message"; conversationId: string; text: string }
  | { kind: "resume_pending"; conversationId: string; pendingActionId: string; approved: boolean };

async function ctxForConversation(conversationId: string): Promise<AuthContext> {
  const conv = await prisma.conversation.findUnique({ where: { id: conversationId }, select: { userId: true } });
  if (!conv) throw new Error("Conversation not found.");
  const base = await authContextForUser(conv.userId);
  return { ...base, conversationId };
}

/** Validate → execute → normalize. The loop never throws from a tool. */
async function safeExecute(name: string, rawArgs: unknown, ctx: AuthContext): Promise<ToolResult> {
  const tool = TOOLS[name];
  if (!tool) return { ok: false, error: `Unknown tool "${name}".` };
  const parsed = tool.inputSchema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    return { ok: false, error: `Invalid arguments for ${name}: ${parsed.error.issues.map((i) => i.message).join("; ")}` };
  }
  try {
    return await tool.execute(parsed.data, ctx);
  } catch (e) {
    if (e instanceof ForbiddenError) return { ok: false, error: e.message, code: "FORBIDDEN" };
    if (e instanceof UnauthorizedError) return { ok: false, error: e.message, code: "UNAUTHORIZED" };
    return { ok: false, error: (e as Error).message ?? "Tool failed." };
  }
}

function describeSafe(name: string, rawArgs: unknown, ctx: AuthContext): string {
  const tool = TOOLS[name];
  if (!tool) return name;
  const parsed = tool.inputSchema.safeParse(rawArgs ?? {});
  try {
    return tool.describe(parsed.success ? parsed.data : (rawArgs as never), ctx) as string;
  } catch {
    return tool.description;
  }
}

let _callSeq = 0;
const newCallId = () => `c${Date.now()}_${++_callSeq}`;

type ModelTurn = { text: string; calls: StoredToolCall[] };

/** One model turn. Uses Gemini when configured, else the local interpreter. */
async function* modelTurn(ctx: AuthContext): AsyncGenerator<StreamEvent, ModelTurn> {
  const messages = await prisma.message.findMany({
    where: { conversationId: ctx.conversationId! },
    orderBy: { createdAt: "asc" },
  });

  if (hasGemini()) {
    try {
      const client = getGeminiClient();
      const system = await buildSystemInstruction(ctx);
      const stream = await client.models.generateContentStream({
        model: getGeminiModel(),
        contents: messagesToContents(messages),
        config: { systemInstruction: system, tools: [{ functionDeclarations: toolDeclarations() as never }] },
      });
      let text = "";
      const calls: StoredToolCall[] = [];
      for await (const chunk of stream) {
        const parts = chunk.candidates?.[0]?.content?.parts ?? [];
        for (const part of parts) {
          if (typeof part.text === "string" && part.text) {
            text += part.text;
            yield { type: "text_delta", delta: part.text };
          }
          if (part.functionCall?.name) {
            calls.push({ id: newCallId(), name: part.functionCall.name, args: part.functionCall.args ?? {} });
          }
        }
      }
      return { text, calls };
    } catch {
      // fall through to local interpreter on any Gemini error
    }
  }

  // ── Local fallback: turn the latest user brief into an agent_deploy proposal ──
  const lastUser = [...messages].reverse().find((m) => m.role === "USER");
  const brief = lastUser?.content ?? "";
  const name = deriveAgentName(brief);
  const flat = interpretBrief(brief, name);
  const reply = `Proposed: ${describeFlat(flat)} Approve to deploy it to the background runtime.`;
  yield { type: "text_delta", delta: reply };
  return { text: reply, calls: [{ id: newCallId(), name: "agent_deploy", args: flat as unknown as Record<string, unknown> }] };
}

function deriveAgentName(brief: string): string {
  const t = (brief || "").trim();
  if (!t) return "New agent";
  return t.length > 28 ? t.slice(0, 28) + "…" : t;
}

async function* driveLoop(ctx: AuthContext): AsyncGenerator<StreamEvent> {
  for (let step = 0; step < MAX_STEPS; step++) {
    const turn = yield* modelTurn(ctx);

    if (!turn.calls.length) {
      await prisma.message.create({ data: { conversationId: ctx.conversationId!, role: "ASSISTANT", content: turn.text || "" } });
      yield { type: "done" };
      return;
    }

    const confirmCalls = turn.calls.filter((c) => TOOLS[c.name]?.tier === "confirm");

    if (confirmCalls.length) {
      // Persist the pending ASSISTANT turn and stop for approval.
      const pending = await prisma.message.create({
        data: { conversationId: ctx.conversationId!, role: "ASSISTANT", content: turn.text || null, toolCalls: turn.calls as never },
      });
      yield {
        type: "confirmation_required",
        pendingActionId: pending.id,
        tools: confirmCalls.map((c) => ({ name: c.name, args: c.args, description: describeSafe(c.name, c.args, ctx) })),
      };
      return;
    }

    // All auto → execute, persist, loop.
    await prisma.message.create({
      data: { conversationId: ctx.conversationId!, role: "ASSISTANT", content: turn.text || null, toolCalls: turn.calls as never },
    });
    const results: StoredToolResult[] = [];
    for (const c of turn.calls) {
      yield { type: "tool_call", id: c.id!, name: c.name, args: c.args, status: "started" };
      const res = await safeExecute(c.name, c.args, ctx);
      results.push({ id: c.id, name: c.name, response: res });
      yield { type: "tool_result", id: c.id!, name: c.name, ok: res.ok, summary: res.ok ? res.summary : res.error, error: res.ok ? undefined : res.error };
    }
    await prisma.message.create({ data: { conversationId: ctx.conversationId!, role: "TOOL", toolResults: results as never } });
  }
  yield { type: "error", message: "Reached step limit." };
  yield { type: "done" };
}

async function* resumePending(ctx: AuthContext, pendingActionId: string, approved: boolean): AsyncGenerator<StreamEvent> {
  const pending = await prisma.message.findUnique({ where: { id: pendingActionId } });
  if (!pending || pending.role !== "ASSISTANT") {
    yield { type: "error", message: "Pending action not found." };
    yield { type: "done" };
    return;
  }
  const calls = (pending.toolCalls as StoredToolCall[] | null) ?? [];
  const results: StoredToolResult[] = [];
  let changed = false;

  for (const c of calls) {
    if (!approved) {
      results.push({ id: c.id, name: c.name, response: { ok: false, error: "Declined by the operator." } });
      yield { type: "tool_result", id: c.id ?? c.name, name: c.name, ok: false, summary: "Declined by the operator." };
      continue;
    }
    yield { type: "tool_call", id: c.id ?? c.name, name: c.name, args: c.args, status: "started" };
    const res = await safeExecute(c.name, c.args, ctx);
    results.push({ id: c.id, name: c.name, response: res });
    if (res.ok && (c.name === "agent_deploy" || c.name === "agent_decommission")) changed = true;
    yield { type: "tool_result", id: c.id ?? c.name, name: c.name, ok: res.ok, summary: res.ok ? res.summary : res.error, error: res.ok ? undefined : res.error };
  }
  await prisma.message.create({ data: { conversationId: ctx.conversationId!, role: "TOOL", toolResults: results as never } });
  if (changed) yield { type: "agent_changed" };

  // Let the model acknowledge the outcome (or just close, in fallback mode).
  if (hasGemini()) {
    yield* driveLoop(ctx);
  } else {
    const note = approved ? "Agent deployed — now running in the background." : "Cancelled — nothing deployed.";
    await prisma.message.create({ data: { conversationId: ctx.conversationId!, role: "ASSISTANT", content: note } });
    yield { type: "text_delta", delta: note };
    yield { type: "done" };
  }
}

export async function* runAgent(input: RunInput): AsyncGenerator<StreamEvent> {
  try {
    const ctx = await ctxForConversation(input.conversationId);
    if (input.kind === "user_message") {
      await prisma.message.create({ data: { conversationId: input.conversationId, role: "USER", content: input.text } });
      // Title the conversation from the first user line.
      const count = await prisma.message.count({ where: { conversationId: input.conversationId, role: "USER" } });
      if (count === 1) {
        await prisma.conversation.update({ where: { id: input.conversationId }, data: { title: deriveAgentName(input.text) } }).catch(() => {});
      }
      yield* driveLoop(ctx);
    } else {
      yield* resumePending(ctx, input.pendingActionId, input.approved);
    }
  } catch (e) {
    yield { type: "error", message: (e as Error).message ?? "Agent error." };
    yield { type: "done" };
  }
}

export { compileAgentSpec, type FlatAgentSpec };
