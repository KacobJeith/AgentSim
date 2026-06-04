import "server-only";
import { GoogleGenAI } from "@google/genai";

let _client: GoogleGenAI | null = null;

export function hasGemini(): boolean {
  return !!process.env.GEMINI_API_KEY;
}

export function getGeminiClient(): GoogleGenAI {
  if (_client) return _client;
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("GEMINI_API_KEY is not set.");
  _client = new GoogleGenAI({ apiKey });
  return _client;
}

export function getGeminiModel(): string {
  return process.env.GEMINI_MODEL ?? "gemini-2.5-flash";
}
