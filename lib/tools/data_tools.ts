import "server-only";
import { z } from "zod";
import { defineTool } from "./types";
import { requireCapability } from "@/lib/auth/context";
import { prisma } from "@/lib/db";
import { compileExpression, FIELD_CONTEXT_KEYS } from "@/lib/runtime/expr";
import { reloadFields } from "@/lib/runtime/fields";
import * as world from "@/lib/runtime/world";

export const dataDefineField = defineTool({
  name: "data_define_field",
  description:
    "Define a NEW agent-tracked field on a route/run (additive, never DDL). The expression is a " +
    "bounded formula over: " +
    FIELD_CONTEXT_KEYS.join(", ") +
    ". Compiled + validated at deploy. Requires the DATA_DEFINE capability.",
  tier: "confirm",
  inputSchema: z.object({
    key: z.string().min(1).max(40).regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/),
    label: z.string().min(1).max(80),
    entity: z.enum(["Route", "RouteRun"]).default("RouteRun"),
    type: z.enum(["NUMBER", "DATETIME", "STRING", "BOOLEAN"]).default("NUMBER"),
    compute: z.enum(["ON_RUN_START", "EACH_TICK", "ON_EVENT", "MANUAL"]).default("EACH_TICK"),
    expression: z.string().min(1).max(300),
    unit: z.string().max(16).optional(),
  }),
  describe: (input) =>
    `Add tracked field "${input.key}" (${input.type}) on ${input.entity}, computed ${input.compute} as: ${input.expression}`,
  async execute(input, ctx) {
    requireCapability(ctx, "data_define");
    // Validate + compile the expression up front — fail closed on anything illegal.
    try {
      compileExpression(input.expression);
    } catch (e) {
      return { ok: false, error: `Invalid expression: ${(e as Error).message}`, code: "BAD_EXPRESSION" };
    }
    const def = await prisma.fieldDef.upsert({
      where: { entity_key: { entity: input.entity, key: input.key } },
      update: {
        label: input.label,
        type: input.type,
        compute: input.compute,
        expression: input.expression,
        unit: input.unit ?? null,
        active: true,
        agentId: ctx.actingAgent?.id ?? null,
        ownerUserId: ctx.user.id,
      },
      create: {
        key: input.key,
        label: input.label,
        entity: input.entity,
        type: input.type,
        compute: input.compute,
        expression: input.expression,
        unit: input.unit ?? null,
        ownerUserId: ctx.user.id,
        agentId: ctx.actingAgent?.id ?? null,
      },
      select: { id: true, key: true },
    });
    await reloadFields();
    return { ok: true, summary: `Defined tracked field "${def.key}".`, data: def };
  },
});

export const dataWrite = defineTool({
  name: "data_write",
  description: "Write a single computed value into a route run's attributes (for generate-computed fields).",
  tier: "auto",
  inputSchema: z.object({ routeIndex: z.number().int().min(0), key: z.string().min(1).max(40), value: z.number() }),
  describe: (input) => `Write ${input.key}=${input.value} on route ${input.routeIndex}.`,
  async execute(input, ctx) {
    requireCapability(ctx, "data_define");
    const attrs = world.laneAttributes(input.routeIndex);
    attrs[input.key] = input.value;
    return { ok: true, summary: `Wrote ${input.key} on route ${input.routeIndex}.`, data: { key: input.key } };
  },
});

export const dataQuery = defineTool({
  name: "data_query",
  description: "Read current agent-defined attribute values for a route's current run.",
  tier: "auto",
  inputSchema: z.object({ routeIndex: z.number().int().min(0) }),
  describe: (input) => `Read tracked fields on route ${input.routeIndex}.`,
  async execute(input, ctx) {
    requireCapability(ctx, "read");
    return { ok: true, summary: `Fields for route ${input.routeIndex}.`, data: world.laneAttributes(input.routeIndex) };
  },
});

export const dataTools = {
  data_define_field: dataDefineField,
  data_write: dataWrite,
  data_query: dataQuery,
};
