import { PrismaClient } from "@prisma/client";
import { compileAgentSpec, type FlatAgentSpec } from "../lib/runtime/authoring";
import { deployCompiledAgent } from "../lib/runtime/registry";
import { DEFAULT_LANE_COUNT } from "../lib/sim/constants";

const prisma = new PrismaClient();

async function main() {
  console.log("▶ Resetting data…");
  await prisma.activityEvent.deleteMany();
  await prisma.simEvent.deleteMany();
  await prisma.intervention.deleteMany();
  await prisma.routeRun.deleteMany();
  await prisma.outboundMessage.deleteMany();
  await prisma.fieldDef.deleteMany();
  await prisma.message.deleteMany();
  await prisma.agent.deleteMany();
  await prisma.conversation.deleteMany();
  await prisma.route.deleteMany();
  await prisma.user.deleteMany();

  console.log("▶ Seeding personas…");
  const mara = await prisma.user.create({ data: { email: "mara@sim.dev", name: "Mara", role: "OPS_MANAGER", color: "#34f5a0" } });
  const theo = await prisma.user.create({ data: { email: "theo@sim.dev", name: "Theo", role: "CX_LEAD", color: "#ff4d8d" } });
  const iris = await prisma.user.create({ data: { email: "iris@sim.dev", name: "Iris", role: "TRANSPORT_PLANNER", color: "#3fdcff" } });
  // background owner for the disruption agent (not shown in the compose bar)
  const vance = await prisma.user.create({ data: { email: "vance@sim.dev", name: "Vance", role: "ADMIN", color: "#bd7bff" } });

  console.log("▶ Seeding routes…");
  await prisma.route.createMany({
    data: Array.from({ length: DEFAULT_LANE_COUNT }, (_, i) => ({ index: i, label: `RT-${String(i).padStart(3, "0")}` })),
  });

  console.log("▶ Deploying demo agents…");
  await deployAgent({
    owner: mara,
    title: "Agent A · Late-route flagger",
    brief: "Track each route's projected vs live estimated delivery, and flag any route running below 45% pace to ground ops.",
    reply: "Informational agent online — defining projected & estimated delivery fields, and flagging routes that fall behind pace to ground ops. No dispatch changes.",
    flat: {
      name: "Agent A · Late-route flagger",
      triggerType: "MONITOR",
      action: "flag",
      condition: "pace_below",
      value: 0.45,
      fields: [
        { key: "projectedDelivery", label: "Projected delivery", entity: "RouteRun", type: "DATETIME", compute: "ON_RUN_START", expression: "startedAt + (distanceRemaining / baseSpeed) * 1000" },
        { key: "estimatedDelivery", label: "Estimated delivery", entity: "RouteRun", type: "DATETIME", compute: "EACH_TICK", expression: "now + (distanceRemaining / effectiveSpeed) * 1000" },
      ],
    },
  });

  await deployAgent({
    owner: iris,
    title: "Agent B · Route reassigner",
    brief: "Reassign the slowest 8 routes to faster drivers and mark them expedited.",
    reply: "Action agent online — continuously reassigning the slowest 8 routes to faster drivers (×1.6).",
    flat: { name: "Agent B · Route reassigner", triggerType: "MONITOR", action: "boost", condition: "slowest", value: 8, factor: 1.6 },
  });

  await deployAgent({
    owner: vance,
    title: "Agent C · Disruption injector",
    brief: "Every ~16 seconds, inject a delivery failure on 3 random routes to stress-test the fleet.",
    reply: "Chaos agent online — injecting end-of-route delivery failures on 3 random routes every 16s.",
    flat: { name: "Agent C · Disruption injector", triggerType: "SCHEDULE", action: "inject_failure", everyMs: 16000, count: 3, target: "random:3" },
  });

  await deployAgent({
    owner: theo,
    title: "Agent D · Failed-delivery notifier",
    brief: "When a delivery fails, automatically text the customer to let them know we're recovering it.",
    reply: "CX agent online — watching for failed deliveries and auto-queuing an SMS to each affected customer.",
    flat: { name: "Agent D · Failed-delivery notifier", triggerType: "EVENT", action: "notify", onEvent: "FAILED", channel: "SMS" },
  });

  console.log("✓ Seed complete.");
}

async function deployAgent(opts: {
  owner: { id: string; color: string };
  title: string;
  brief: string;
  reply: string;
  flat: FlatAgentSpec;
}) {
  const conv = await prisma.conversation.create({ data: { userId: opts.owner.id, title: opts.title } });
  await prisma.message.create({ data: { conversationId: conv.id, role: "USER", content: opts.brief } });
  await prisma.message.create({ data: { conversationId: conv.id, role: "ASSISTANT", content: opts.reply } });
  const compiled = compileAgentSpec(opts.flat);
  await deployCompiledAgent({ compiled, ownerUserId: opts.owner.id, conversationId: conv.id, color: opts.owner.color, activate: true });
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
