import "server-only";
import { z } from "zod";
import type { AuthContext } from "@/lib/auth/context";

export type ToolTier = "auto" | "confirm";

export type ToolResult<TData = unknown> =
  | { ok: true; summary: string; data: TData }
  | { ok: false; error: string; code?: string };

export interface ToolDefinition<TInput = unknown, TData = unknown> {
  name: string;
  description: string;
  tier: ToolTier;
  inputSchema: z.ZodTypeAny;
  parametersJsonSchema: Record<string, unknown>;
  describe(input: TInput, ctx: AuthContext): Promise<string> | string;
  execute(input: TInput, ctx: AuthContext): Promise<ToolResult<TData>>;
}

/**
 * Gemini's function-declaration schema is a strict subset of JSON Schema.
 * Strip the vocabulary it rejects ($schema, additionalProperties, anyOf-only
 * unions, format on some types, etc.) recursively.
 */
export function stripUnsupported(schema: unknown): Record<string, unknown> {
  function walk(node: unknown): unknown {
    if (Array.isArray(node)) return node.map(walk);
    if (node && typeof node === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (k === "$schema" || k === "additionalProperties" || k === "$ref" || k === "definitions" || k === "$defs") continue;
        // Gemini rejects "format" except a few; drop to be safe.
        if (k === "format") continue;
        // Collapse simple nullable unions { anyOf: [T, {type:null}] }
        if (k === "anyOf" && Array.isArray(v)) {
          const nonNull = (v as unknown[]).filter(
            (m) => !(m && typeof m === "object" && (m as Record<string, unknown>).type === "null"),
          );
          if (nonNull.length === 1) {
            Object.assign(out, walk(nonNull[0]) as Record<string, unknown>);
            out.nullable = true;
            continue;
          }
        }
        out[k] = walk(v);
      }
      return out;
    }
    return node;
  }
  return walk(schema) as Record<string, unknown>;
}

export function defineTool<TSchema extends z.ZodTypeAny, TData = unknown>(args: {
  name: string;
  description: string;
  tier: ToolTier;
  inputSchema: TSchema;
  describe: (input: z.infer<TSchema>, ctx: AuthContext) => Promise<string> | string;
  execute: (input: z.infer<TSchema>, ctx: AuthContext) => Promise<ToolResult<TData>>;
}): ToolDefinition<z.infer<TSchema>, TData> {
  let parametersJsonSchema: Record<string, unknown>;
  try {
    parametersJsonSchema = stripUnsupported(z.toJSONSchema(args.inputSchema));
  } catch {
    parametersJsonSchema = { type: "object", properties: {} };
  }
  return {
    name: args.name,
    description: args.description,
    tier: args.tier,
    inputSchema: args.inputSchema,
    parametersJsonSchema,
    describe: args.describe,
    execute: args.execute,
  };
}
