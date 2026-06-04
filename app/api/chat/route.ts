import { z } from "zod";
import { ensureRuntimeStarted } from "@/lib/runtime/boot";
import { runAgent, type RunInput } from "@/lib/agent/loop";
import { toSSEStream } from "@/lib/agent/events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.union([
  z.object({ conversationId: z.string(), text: z.string().min(1).max(10000) }),
  z.object({ conversationId: z.string(), pendingActionId: z.string(), approved: z.boolean() }),
]);

export async function POST(req: Request) {
  await ensureRuntimeStarted();
  const parsed = bodySchema.parse(await req.json());
  const input: RunInput =
    "text" in parsed
      ? { kind: "user_message", conversationId: parsed.conversationId, text: parsed.text }
      : { kind: "resume_pending", conversationId: parsed.conversationId, pendingActionId: parsed.pendingActionId, approved: parsed.approved };

  return new Response(toSSEStream(runAgent(input)), {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
