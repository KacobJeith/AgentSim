import { NextResponse } from "next/server";
import { z } from "zod";
import { getGeminiClient, getGeminiModel, hasGemini } from "@/lib/agent/client";
import { ensureRuntimeStarted } from "@/lib/runtime/boot";
import { buildBuilderSystemInstruction } from "@/lib/builder/systemPrompt";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({
  messages: z.array(z.object({ role: z.string(), content: z.string() })).min(1),
  personaId: z.enum(["cx", "ops", "planner"]).default("cx"),
});

/**
 * Backs the builder's `window.llm.complete`. The builder sends the full chat
 * history + active persona; we build a live, persona-scoped system instruction
 * (real fleet snapshot + deployed agents + the real action palette) and ask
 * Gemini for a dual-mode reply: {mode:"ask"|"plan", reply, plan?}. Returns
 * `{ text }` (raw model JSON); on any failure returns "" so the builder's
 * deterministic fallback kicks in.
 */
export async function POST(req: Request) {
  let messages: Array<{ role: string; content: string }>;
  let personaId: "cx" | "ops" | "planner";
  try {
    ({ messages, personaId } = bodySchema.parse(await req.json()));
  } catch {
    return NextResponse.json({ text: "" });
  }

  if (!hasGemini()) return NextResponse.json({ text: "" });

  try {
    await ensureRuntimeStarted();
    const system = await buildBuilderSystemInstruction(personaId);
    const contents = messages
      .map((m) => `${m.role === "assistant" ? "Builder assistant" : "Operator"}: ${m.content}`)
      .join("\n\n");
    const client = getGeminiClient();
    const res = await client.models.generateContent({
      model: getGeminiModel(),
      contents,
      config: { systemInstruction: system, responseMimeType: "application/json", temperature: 0.5 },
    });
    const text = res.text?.trim() ?? "";
    return NextResponse.json({ text });
  } catch {
    return NextResponse.json({ text: "" });
  }
}
