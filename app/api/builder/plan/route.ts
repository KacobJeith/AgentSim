import { NextResponse } from "next/server";
import { z } from "zod";
import { getGeminiClient, getGeminiModel, hasGemini } from "@/lib/agent/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({
  messages: z.array(z.object({ role: z.string(), content: z.string() })).min(1),
});

/**
 * Backs the builder's `window.claude.complete`. Drafts/redrafts an automation
 * plan with Gemini from the prompt the builder assembled (system context +
 * seed/feedback + strict JSON schema). Returns `{ text }`; on any failure we
 * return an empty string so the builder's deterministic fallback plan kicks in.
 */
export async function POST(req: Request) {
  let messages: Array<{ role: string; content: string }>;
  try {
    ({ messages } = bodySchema.parse(await req.json()));
  } catch {
    return NextResponse.json({ text: "" });
  }

  if (!hasGemini()) return NextResponse.json({ text: "" });

  const prompt = messages.map((m) => m.content).join("\n\n");
  try {
    const client = getGeminiClient();
    const res = await client.models.generateContent({
      model: getGeminiModel(),
      contents: prompt,
      config: { responseMimeType: "application/json", temperature: 0.4 },
    });
    const text = res.text?.trim() ?? "";
    return NextResponse.json({ text });
  } catch {
    return NextResponse.json({ text: "" });
  }
}
