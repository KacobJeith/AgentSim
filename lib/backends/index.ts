import "server-only";

/**
 * Skeleton mock backends for the external + role-relevant systems the Agent
 * Builder references (Slack, Salesforce, NetSuite, Email) plus the internal
 * operational databases each operator role works out of. These are in-memory,
 * seeded once per process, and intentionally lightweight — enough to make the
 * builder's "systems it touches" tangible and to give deployed agents a real
 * place to write a deployment record / handoff. NOT production integrations.
 */

export type SystemId =
  | "slack"
  | "salesforce"
  | "netsuite"
  | "email"
  | "route_database"
  | "cx_database"
  | "planning_database";

export type BackendRecord = Record<string, unknown> & { id: string; at: string };

type Collection = { label: string; records: BackendRecord[] };

type BackendStore = {
  // External SaaS the builder writes into
  slack: { channels: string[]; messages: Collection };
  salesforce: { assignments: Collection; driverStatus: Collection };
  netsuite: { costCenters: Collection; routePnl: Collection };
  email: { templates: Collection; outbox: Collection };
  // Role-relevant operational databases ("each role has at least one")
  route_database: { drivers: Collection; telemetry: Collection }; // Ops Manager / Transport Planner
  cx_database: { tickets: Collection; deliveryPromises: Collection }; // CX Lead
  planning_database: { depots: Collection; capacityPlans: Collection }; // Transport Planner
};

const g = globalThis as unknown as { __backendStore?: BackendStore };

let __seq = 0;
function rid(prefix: string): string {
  __seq += 1;
  return `${prefix}-${String(1000 + __seq)}`;
}
function now(): string {
  return new Date().toISOString();
}
function rec(prefix: string, data: Record<string, unknown>): BackendRecord {
  return { id: rid(prefix), at: now(), ...data };
}

function seed(): BackendStore {
  return {
    slack: {
      channels: ["#ground-ops", "#dispatch", "#cx-escalations"],
      messages: {
        label: "Channel messages",
        records: [
          rec("MSG", { channel: "#ground-ops", author: "dispatch-bot", text: "Morning shift staffed — 96 routes live." }),
          rec("MSG", { channel: "#dispatch", author: "Mara", text: "Watch the north depot, two vans running behind." }),
        ],
      },
    },
    salesforce: {
      assignments: {
        label: "Route assignments",
        records: [
          rec("SFA", { route: "RT-012", driver: "D-0772 · Okonkwo", status: "ASSIGNED", expedited: false }),
          rec("SFA", { route: "RT-031", driver: "D-1183 · Alvarez", status: "ASSIGNED", expedited: false }),
        ],
      },
      driverStatus: {
        label: "Driver status",
        records: [
          rec("SFD", { driver: "D-0772 · Okonkwo", status: "ON_ROUTE", shiftRemainingMin: 180 }),
          rec("SFD", { driver: "D-1183 · Alvarez", status: "AVAILABLE", shiftRemainingMin: 220 }),
        ],
      },
    },
    netsuite: {
      costCenters: {
        label: "Cost centers",
        records: [
          rec("NSC", { code: "CC-LASTMILE", name: "Last-mile delivery", budgetUsd: 480000 }),
          rec("NSC", { code: "CC-RECOVERY", name: "Route recovery / expedites", budgetUsd: 60000 }),
        ],
      },
      routePnl: {
        label: "Route P&L",
        records: [
          rec("NSP", { route: "RT-012", revenueUsd: 1420, costUsd: 980, marginPct: 31 }),
          rec("NSP", { route: "RT-031", revenueUsd: 1610, costUsd: 1180, marginPct: 27 }),
        ],
      },
    },
    email: {
      templates: {
        label: "Templates",
        records: [
          rec("TPL", { key: "delivery_delayed", subject: "Your delivery is running late", channel: "EMAIL" }),
          rec("TPL", { key: "delivery_recovered", subject: "Your delivery is back on track", channel: "EMAIL" }),
        ],
      },
      outbox: {
        label: "Outbox",
        records: [
          rec("EML", { to: "cust-RT-012@demo", template: "delivery_delayed", status: "SENT" }),
        ],
      },
    },
    route_database: {
      drivers: {
        label: "Drivers",
        records: [
          rec("DRV", { id: "D-0772", name: "Okonkwo", depot: "North", status: "ON_ROUTE" }),
          rec("DRV", { id: "D-1183", name: "Alvarez", depot: "North", status: "AVAILABLE" }),
          rec("DRV", { id: "D-1450", name: "Sato", depot: "East", status: "AVAILABLE" }),
        ],
      },
      telemetry: {
        label: "Live telemetry",
        records: [
          rec("TLM", { route: "RT-012", pacePct: 41, etaSlipMin: 29 }),
          rec("TLM", { route: "RT-031", pacePct: 88, etaSlipMin: 0 }),
        ],
      },
    },
    cx_database: {
      tickets: {
        label: "Support tickets",
        records: [
          rec("TKT", { route: "RT-012", customer: "cust-RT-012@demo", issue: "Where is my delivery?", priority: "HIGH" }),
        ],
      },
      deliveryPromises: {
        label: "Delivery promises",
        records: [
          rec("PRM", { route: "RT-012", window: "16:00–17:00", committedAt: "16:40" }),
          rec("PRM", { route: "RT-031", window: "16:30–17:30", committedAt: "17:10" }),
        ],
      },
    },
    planning_database: {
      depots: {
        label: "Depots",
        records: [
          rec("DPT", { code: "North", capacity: 60, activeRoutes: 38 }),
          rec("DPT", { code: "East", capacity: 40, activeRoutes: 22 }),
        ],
      },
      capacityPlans: {
        label: "Capacity plans",
        records: [
          rec("CAP", { depot: "North", shift: "PM", plannedRoutes: 42, sparesAvailable: 4 }),
        ],
      },
    },
  };
}

export function getBackends(): BackendStore {
  if (!g.__backendStore) g.__backendStore = seed();
  return g.__backendStore;
}

/** A flat directory of every system + its collections, for the API/list view. */
export function listBackends(): Array<{ system: SystemId; collections: Array<{ key: string; label: string; count: number }> }> {
  const store = getBackends();
  return (Object.keys(store) as SystemId[]).map((system) => {
    const groups = store[system] as Record<string, unknown>;
    const collections = Object.entries(groups)
      .filter(([, v]) => v && typeof v === "object" && "records" in (v as object))
      .map(([key, v]) => {
        const c = v as Collection;
        return { key, label: c.label, count: c.records.length };
      });
    return { system, collections };
  });
}

/** Append a record to a system collection (used by the deploy handoff). */
export function appendRecord(system: SystemId, collection: string, data: Record<string, unknown>): BackendRecord {
  const store = getBackends();
  const groups = store[system] as unknown as Record<string, Collection | unknown>;
  const target = groups[collection] as Collection | undefined;
  const prefix = collection.slice(0, 3).toUpperCase();
  const r = rec(prefix, data);
  if (target && Array.isArray(target.records)) target.records.push(r);
  return r;
}

/** Post a message to a Slack channel (creates the channel if new). */
export function postSlack(channel: string, author: string, text: string): BackendRecord {
  const store = getBackends();
  if (!store.slack.channels.includes(channel)) store.slack.channels.push(channel);
  return appendRecord("slack", "messages", { channel, author, text });
}
