import "server-only";

export type StreamEvent =
  | { type: "text_delta"; delta: string }
  | { type: "tool_call"; id: string; name: string; args: unknown; status: "started" }
  | { type: "tool_result"; id: string; name: string; ok: boolean; summary: string; error?: string }
  | {
      type: "confirmation_required";
      pendingActionId: string;
      tools: Array<{ name: string; args: unknown; description: string }>;
    }
  | { type: "agent_changed" } // tells the UI to refresh the agent list / sim
  | { type: "error"; message: string }
  | { type: "done" };

export function encodeSSE(event: StreamEvent): string {
  return `data: ${JSON.stringify(event)}\n\n`;
}

/** Turn an async generator of StreamEvents into an SSE ReadableStream. */
export function toSSEStream(gen: AsyncGenerator<StreamEvent>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    async start(controller) {
      try {
        for await (const ev of gen) {
          controller.enqueue(encoder.encode(encodeSSE(ev)));
        }
      } catch (err) {
        controller.enqueue(encoder.encode(encodeSSE({ type: "error", message: (err as Error).message })));
      } finally {
        controller.close();
      }
    },
  });
}
