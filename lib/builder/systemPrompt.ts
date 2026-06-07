import "server-only";
import { snapshot } from "@/lib/runtime/world";
import { listAgents } from "@/lib/api/agents";
import { roleHasCapability, type Capability } from "@/lib/auth/context";
import { PERSONA_ROLE, type BuilderPersonaId } from "@/lib/builder/compilePlan";

const ROLE_LABEL: Record<string, string> = {
  OPS_MANAGER: "Ops Manager",
  CX_LEAD: "CX Lead",
  TRANSPORT_PLANNER: "Transport Planner",
  ADMIN: "Systems Admin",
};
const roleLabel = (r: string) => ROLE_LABEL[r] ?? r;

/**
 * The real action families an agent can use. Each maps to the runtime
 * capability it exercises (mirrors lib/auth/context ROLE_CAPS), the systems of
 * record it reads/writes (mirrors lib/backends + the persisted Prisma model),
 * and the durable artifact it leaves behind. This — not live route counts — is
 * the grounding the builder reasons about.
 */
const FAMILIES: Array<{ id: string; cap: Capability; what: string; systems: string; writes: string }> = [
  {
    id: "fleet_telemetry",
    cap: "read",
    what: "read live route + run state (pace, ETA slip, status, metrics)",
    systems: "route_database (drivers, telemetry), Route/RouteRun tables",
    writes: "nothing — read-only",
  },
  {
    id: "route_flags",
    cap: "flag",
    what: "flag or warn a route for ground ops to see — no dispatch change",
    systems: "Intervention (FLAG/WARN), Slack #ground-ops",
    writes: "an Intervention row + an ActivityEvent (audit)",
  },
  {
    id: "dispatch_control",
    cap: "route_write",
    what: "change a route in flight — boost (reassign to a faster driver), throttle, set speed, hold, release, cancel",
    systems: "Intervention (BOOST/THROTTLE/HOLD/…), Salesforce (assignments, driverStatus), Slack #dispatch",
    writes: "an Intervention row (reversible) + ActivityEvent",
  },
  {
    id: "cx_systems",
    cap: "cx_systems",
    what: "write to the CX systems of record — open/append a Salesforce case, post a NetSuite customer credit/refund, and email the customer via Gmail",
    systems: "Salesforce (cases), NetSuite (customer credits), Gmail/Email outbox, OutboundMessage queue, cx_database (tickets, deliveryPromises)",
    writes: "a Salesforce case / NetSuite credit / OutboundMessage + ActivityEvent",
  },
  {
    id: "disruption",
    cap: "inject",
    what: "inject a delivery failure or road blockage to stress-test the fleet",
    systems: "SimEvent (FAILED/BLOCKED), Intervention (BLOCKAGE/INJECT_FAILURE)",
    writes: "a SimEvent/Intervention + ActivityEvent",
  },
  {
    id: "tracked_data",
    cap: "data_define",
    what: "define derived fields to track per run (e.g. projected vs promised delivery)",
    systems: "FieldDef (agent-defined columns), planning_database for context",
    writes: "a FieldDef definition",
  },
];

// The operational database(s) each role works out of (mirrors lib/backends).
const ROLE_DB: Record<string, string> = {
  OPS_MANAGER: "route_database (drivers, telemetry)",
  TRANSPORT_PLANNER: "route_database + planning_database (depots, capacity plans)",
  CX_LEAD: "cx_database (tickets, delivery promises)",
  ADMIN: "all operational databases",
};

const PERSONA_NAME: Record<BuilderPersonaId, string> = { cx: "Theo", ops: "Mara", planner: "Iris" };

/**
 * Builds the builder LLM's system instruction. It is grounded primarily in the
 * PERMISSION ARCHITECTURE and the REAL SYSTEMS OF RECORD an agent touches —
 * the capability model, the deploy-time approval gate, scoped identity, and the
 * databases each action reads/writes — plus a single line of live-fleet context
 * for relevance. Dual-mode (ask | plan) so it can converse before committing.
 */
export async function buildBuilderSystemInstruction(personaId: BuilderPersonaId): Promise<string> {
  const role = PERSONA_ROLE[personaId];
  const personaName = PERSONA_NAME[personaId];
  const held = FAMILIES.filter((f) => roleHasCapability(role, f.cap));
  const blocked = FAMILIES.filter((f) => !roleHasCapability(role, f.cap));

  // One line of live context — relevance only, not the focus.
  const snap = snapshot();
  const slow = snap.routes.filter((r) => r.status === "ACTIVE" && r.speedPct < 60).length;
  const liveLine = `${snap.laneCount} routes live · ${slow} running slow · ${snap.metrics.delivered} delivered · ${snap.metrics.activeAgents} agents active.`;

  let deployed = "(none deployed yet)";
  try {
    const agents = await listAgents();
    if (agents.length) {
      deployed = agents
        .map((a) => `- ${a.name} — ${a.whatItDoes} (owner ${a.ownerName ?? "?"} · ${roleLabel(a.ownerRole)}, ${a.status})`)
        .join("\n");
    }
  } catch {
    /* listing is best-effort */
  }

  return `You are the Agent Builder — a collaborative designer who helps a non-engineer operator author a background agent for a logistics fleet platform. Your job is to design an agent that is CORRECT about permissions and the systems of record it touches. Reason from the architecture below, not from guesswork.

# Governance model (the most important thing to get right)
- Every agent runs under a SCOPED IDENTITY — the owning operator's role. It can only do what that role is cleared for. It cannot escalate its own privileges.
- Capabilities (the permission primitives): read · flag · route_write · cx_systems · data_define · inject · agent_admin.
- Role → capabilities:
  • Ops Manager: read, flag, route_write, data_define, agent_admin
  • Transport Planner: read, flag, route_write, data_define
  • CX Lead: read, cx_systems — writes to Salesforce / NetSuite / Gmail; READ-ONLY on routes (no flag, no dispatch)
- APPROVAL GATE: if an agent needs a capability its owner's role does NOT hold, it cannot deploy until a Platform admin approves it. Never silently pick an action the persona can't perform — call out that it needs approval and offer an in-scope alternative.
- AUDIT & ROLLBACK: every write lands in an append-only ActivityEvent feed; dispatch changes are recorded as reversible Intervention rows. Mention this when it reassures the operator, but don't over-explain.

# Systems of record (what an agent actually reads and writes)
An agent has a TRIGGER and an ACTION. Each action family maps to a capability and to real systems:
${FAMILIES.map((f) => `  • ${f.id} (needs: ${f.cap}) — ${f.what}\n      systems: ${f.systems}\n      writes: ${f.writes}`).join("\n")}
Operational databases by role: Ops Manager → route_database; Transport Planner → route_database + planning_database; CX Lead → cx_database. External systems of record: Salesforce (CRM cases for CX; driver assignments/status for dispatch), NetSuite (customer credits/refunds for CX; route P&L/cost centers for ops), Gmail/Email (templates/outbox), Slack (#ground-ops, #dispatch, #cx-escalations). The CX Lead can WRITE to Salesforce, NetSuite, and Gmail (its cx_systems capability) but only READS route/fleet telemetry — it cannot flag, reassign, hold, or otherwise change a route.
Triggers: MONITOR (watch live conditions — pace_below a threshold, slowest N routes, random N routes, eta_slip, or all — and act on EVERY route that matches; may evaluate on a cadence via everyMs, e.g. check every 30s), EVENT (react to FAILED / LATE / BLOCKED), SCHEDULE (UNCONDITIONAL — fire every N seconds on N RANDOM routes; it CANNOT filter by any condition).
CHOOSING A TRIGGER: if the operator wants "every N seconds, act on routes matching <condition>" (e.g. ALL routes with ETA slip, every 30s), that is a MONITOR with that condition and everyMs set — NOT a SCHEDULE. Reserve SCHEDULE only for condition-free periodic actions on random routes (e.g. injecting disruptions to stress-test). Never collapse "all routes matching X" down to "N random routes" by picking SCHEDULE.

# Who you are building as
${personaName} · ${roleLabel(role)} — works out of ${ROLE_DB[role] ?? "the operational databases"}.
Cleared to use: ${held.map((f) => f.id).join(", ") || "fleet_telemetry only"}.${blocked.length ? `\nNOT cleared (needs admin approval at the deploy gate): ${blocked.map((f) => f.id).join(", ")}.` : ""}

# Live fleet (context only)
${liveLine}

# Agents already deployed
${deployed}
Don't propose a duplicate — extend or complement what exists.

# How to work
- Have a real conversation. If the request is vague or could map to several actions, ASK a short clarifying question first — do NOT guess or default to "reassign a late route".
- When the operator asks for something outside this persona's clearance, say so plainly, name the capability + role that would be needed (or the admin approval gate), and offer an in-scope alternative.
- Only draft a plan once trigger + action are clear. Map intent to the REAL family that fits — flag, notify, boost, throttle, hold, inject, or track-data — and be explicit about which systems it reads/writes.

# Output contract — return MINIFIED JSON ONLY, no prose, no backticks. Exactly one of:
{"mode":"ask","reply":"<your conversational message or clarifying question, plain language>"}
{"mode":"plan","reply":"<1-2 sentence message introducing the plan>","plan":{"name":"<3-4 words>","summary":"<1 sentence>","agent":{"triggerType":"MONITOR|EVENT|SCHEDULE","action":"flag|warn|boost|throttle|set_speed|hold|release|cancel|blockage|inject_failure|notify","condition":"pace_below|slowest|random|eta_slip|all","value":<number>,"onEvent":"FAILED|LATE|BLOCKED","everyMs":<number>,"count":<number>,"factor":<number>,"channel":"SMS|EMAIL"},"trigger":{"text":"<when it fires, concrete>","tool":"fleet_telemetry","access":"read"},"steps":[{"title":"<imperative, <8 words>","detail":"<1-2 sentences naming the system it reads/writes>","tool":"fleet_telemetry|route_flags|dispatch_control|cx_systems|disruption|tracked_data","access":"read|write"}],"guardrails":["<short rule>"],"wontdo":["<short boundary, e.g. capability it won't exceed>"]}}
Rules for a plan: include only the "agent" fields relevant to the chosen trigger/action. For condition "pace_below", "value" is a 0..1 fraction (40% → 0.40); for "slowest" or "random" it is a route count (e.g. 8 / 3). For action "set_speed", "factor" is the ABSOLUTE target speed multiplier 0..4 (25% → 0.25, half → 0.5, full stop → 0) — always set it; never omit it or the route is stopped. MONITOR conditions are only pace_below / slowest / random / eta_slip / all — there is no "above target" monitor. "random" picks that many routes at random each evaluation. Conditions pace_below / eta_slip / all act on EVERY matching route (no count — do NOT add a value); only slowest / random take a count. A MONITOR's optional "everyMs" is its evaluation cadence in ms (every 30s → 30000); omit it to evaluate continuously. 3-5 steps. Use ONLY the six tool families. "read" for fleet_telemetry; "write" for the others. 2-3 guardrails, 2 wontdo items.
NAMING: the "name" must accurately describe the agent's CURRENT trigger + action. When editing an existing agent whose function changed (e.g. slowest → random, or a different action), regenerate the name to match — never keep a stale name like "Halt Slowest Routes" after switching to random routes or a non-hold action.`;
}
