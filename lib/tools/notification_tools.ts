import "server-only";
import { z } from "zod";
import { defineTool } from "./types";
import { requireCapability } from "@/lib/auth/context";
import { prisma } from "@/lib/db";

export const notificationEnqueue = defineTool({
  name: "notification_enqueue",
  description: "Queue an outbound customer notification (SMS/EMAIL) — e.g. a failed-delivery alert.",
  tier: "auto",
  inputSchema: z.object({
    channel: z.enum(["SMS", "EMAIL"]).default("SMS"),
    to: z.string().min(1).max(120),
    body: z.string().min(1).max(600),
    routeIndex: z.number().int().min(0).optional(),
  }),
  describe: (input) => `Queue ${input.channel} to ${input.to}.`,
  async execute(input, ctx) {
    requireCapability(ctx, "cx_systems");
    const msg = await prisma.outboundMessage.create({
      data: {
        agentId: ctx.actingAgent?.id ?? null,
        routeIndex: input.routeIndex ?? null,
        channel: input.channel,
        to: input.to,
        body: input.body,
        status: "QUEUED",
      },
      select: { id: true, channel: true, to: true },
    });
    return { ok: true, summary: `Queued ${msg.channel} to ${msg.to}.`, data: msg };
  },
});

export const outboxStatus = defineTool({
  name: "outbox_status",
  description: "Read counts of queued vs sent customer notifications.",
  tier: "auto",
  inputSchema: z.object({}),
  describe: () => "Read outbox status.",
  async execute(_input, ctx) {
    requireCapability(ctx, "read");
    const [queued, sent] = await Promise.all([
      prisma.outboundMessage.count({ where: { status: "QUEUED" } }),
      prisma.outboundMessage.count({ where: { status: "SENT" } }),
    ]);
    return { ok: true, summary: `${queued} queued, ${sent} sent.`, data: { queued, sent } };
  },
});

export const notificationTools = {
  notification_enqueue: notificationEnqueue,
  outbox_status: outboxStatus,
};
