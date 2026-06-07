import { PrismaClient } from "@prisma/client";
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
  await prisma.user.create({ data: { email: "mara@sim.dev", name: "Mara", role: "OPS_MANAGER", color: "#2E7D58" } });
  await prisma.user.create({ data: { email: "theo@sim.dev", name: "Theo", role: "CX_LEAD", color: "#B23A6E" } });
  await prisma.user.create({ data: { email: "iris@sim.dev", name: "Iris", role: "TRANSPORT_PLANNER", color: "#1E7891" } });
  // background admin owner (not shown in the compose bar)
  await prisma.user.create({ data: { email: "vance@sim.dev", name: "Vance", role: "ADMIN", color: "#5A4A8C" } });

  console.log("▶ Seeding routes…");
  await prisma.route.createMany({
    data: Array.from({ length: DEFAULT_LANE_COUNT }, (_, i) => ({ index: i, label: `RT-${String(i).padStart(3, "0")}` })),
  });

  console.log("✓ Seed complete.");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
