import "server-only";
import { z } from "zod";
import { defineTool } from "./types";
import { requireCapability } from "@/lib/auth/context";
import { prisma } from "@/lib/db";
import { compileAgentSpec, type FlatAgentSpec } from "@/lib/runtime/authoring";
import { deployCompiledAgent, setAgentEnabled, decommissionAgent } from "@/lib/runtime/registry";

const fieldSchema = z.object({
  key: z.string().min(1).max(40),
  label: z.string().min(1).max(80),
  entity: z.enum(["Route", "RouteRun"]).default("RouteRun"),
  type: z.enum(["NUMBER", "DATETIME", "STRING", "BOOLEAN"]).default("NUMBER"),
  compute: z.enum(["ON_RUN_START", "EACH_TICK", "ON_EVENT", "MANUAL"]).default("EACH_TICK"),
  expression: z.string().min(1).max(300),
  unit: z.string().max(16).optional(),
});

export const agentDeploy = defineTool({
  name: "agent_deploy",
  description:
    "Deploy a background agent from a brief. THE single human-approval gate. After approval the agent " +
    "runs autonomously on its trigger. triggerType MONITOR re-checks live route conditions; EVENT reacts " +
    "to sim events (e.g. FAILED); SCHEDULE fires on a timer. Optionally define tracked fields (requires DATA_DEFINE).",
  tier: "confirm",
  inputSchema: z.object({
    name: z.string().min(1).max(60).describe('Display name, e.g. "Agent A · Late-route flagger".'),
    triggerType: z.enum(["MONITOR", "EVENT", "SCHEDULE"]),
    action: z.enum([
      "flag", "warn", "boost", "throttle", "set_speed", "hold", "release", "cancel", "blockage", "inject_failure", "notify",
    ]),
    condition: z.string().optional().describe('MONITOR: "pace_below" | "eta_slip" | "slowest" | "fastest" | "all".'),
    value: z.number().optional().describe("MONITOR threshold (pace_below) or count (slowest/fastest)."),
    onEvent: z.enum(["FAILED", "LATE", "BLOCKED"]).optional().describe("EVENT trigger source."),
    everyMs: z.number().optional().describe("SCHEDULE interval (ms)."),
    count: z.number().optional().describe("SCHEDULE / target count."),
    target: z.string().optional().describe("Explicit route target spec."),
    factor: z.number().optional().describe("boost/throttle/set_speed factor."),
    seconds: z.number().optional().describe("hold/blockage duration."),
    channel: z.enum(["SMS", "EMAIL"]).optional(),
    messageTemplate: z.string().max(400).optional().describe("notify: prompt/template for the customer message."),
    fields: z.array(fieldSchema).optional().describe("Agent-defined tracked fields (requires DATA_DEFINE)."),
  }),
  describe(input) {
    const c = compileAgentSpec(input as FlatAgentSpec);
    const caps = c.requiredCaps.join(", ");
    const fields = c.fields.length ? ` Adds tracked fields: ${c.fields.map((f) => `${f.key} (${f.compute})`).join(", ")}.` : "";
    return `Deploy "${c.name}" [${c.capability}] — ${c.spec.summary} Requires: ${caps}.${fields}`;
  },
  async execute(input, ctx) {
    const compiled = compileAgentSpec(input as FlatAgentSpec);
    // RBAC: the owner must hold every capability the spec uses.
    for (const cap of compiled.requiredCaps) requireCapability(ctx, cap);
    if (!ctx.conversationId) return { ok: false, error: "No conversation context for deploy." };

    const agent = await deployCompiledAgent({
      compiled,
      ownerUserId: ctx.user.id,
      conversationId: ctx.conversationId,
      color: ctx.color,
      activate: true,
    });
    return { ok: true, summary: `Deployed "${compiled.name}" — now running in the background.`, data: { id: agent.id, capability: compiled.capability } };
  },
});

async function resolveAgentId(ctx: { conversationId?: string | null }, explicit?: string): Promise<string | null> {
  if (explicit) return explicit;
  if (!ctx.conversationId) return null;
  const a = await prisma.agent.findUnique({ where: { conversationId: ctx.conversationId }, select: { id: true } });
  return a?.id ?? null;
}

export const agentPause = defineTool({
  name: "agent_pause",
  description: "Pause a deployed agent — it stops intervening on new conditions (in-flight effects persist).",
  tier: "auto",
  inputSchema: z.object({ agentId: z.string().optional() }),
  describe: () => "Pause this agent.",
  async execute(input, ctx) {
    requireCapability(ctx, "read");
    const id = await resolveAgentId(ctx, input.agentId);
    if (!id) return { ok: false, error: "No agent to pause." };
    await setAgentEnabled(id, false);
    return { ok: true, summary: "Agent paused.", data: { id } };
  },
});

export const agentResume = defineTool({
  name: "agent_resume",
  description: "Resume a paused agent from the current world state.",
  tier: "auto",
  inputSchema: z.object({ agentId: z.string().optional() }),
  describe: () => "Resume this agent.",
  async execute(input, ctx) {
    requireCapability(ctx, "read");
    const id = await resolveAgentId(ctx, input.agentId);
    if (!id) return { ok: false, error: "No agent to resume." };
    await setAgentEnabled(id, true);
    return { ok: true, summary: "Agent resumed.", data: { id } };
  },
});

export const agentDecommission = defineTool({
  name: "agent_decommission",
  description: "Permanently decommission an agent. Its history is retained; standing interventions go inactive.",
  tier: "confirm",
  inputSchema: z.object({ agentId: z.string().optional() }),
  describe: () => "Decommission this agent (permanent).",
  async execute(input, ctx) {
    requireCapability(ctx, "read");
    const id = await resolveAgentId(ctx, input.agentId);
    if (!id) return { ok: false, error: "No agent to decommission." };
    await decommissionAgent(id);
    return { ok: true, summary: "Agent decommissioned.", data: { id } };
  },
});

export const agentTools = {
  agent_deploy: agentDeploy,
  agent_pause: agentPause,
  agent_resume: agentResume,
  agent_decommission: agentDecommission,
};
