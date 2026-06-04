# Sim: Logistics Agent Bonanza — Application Design Prompt (Domain Layer)

> **Read this alongside `agent_architecture_prompt.md`.** That document is the **HOW** —
> the Next.js + Postgres + Prisma + Gemini agent loop, `defineTool()` registry, two-tier
> confirm flow, SSE streaming, RBAC, Docker/Render deploy. This document is the **WHAT** —
> the Sim logistics domain it deliberately leaves blank: the schema, the tool catalog, the
> autonomous agent runtime, the simulation contract, and the pixel-art UX. Where the two
> overlap, the architecture prompt wins on mechanics; this prompt wins on domain and product
> behavior. Do not re-derive the agent loop, Prisma singleton, or SSE encoder — reuse them.

---

## 1. What we are building

**Sim** is a retro, pixel-art **logistics operations console**. The center of the screen is a
live simulation: ~64 delivery **routes**, each a left→right progress track carrying one vehicle
at a time. A vehicle launches at the depot with a random speed, drives to the destination, and on
arrival the route's delivery counter ticks and a fresh run begins. The fun and the point of the
app is that **human operators author AI agents that monitor and intervene in this live simulation** —
and you watch the swarm visibly react.

Crucially (and unlike a one-shot chatbot): **agents are deployed, then run unattended in the
background.** The chat is an *authoring* surface — you brief an agent in plain language, the model
compiles your intent into a concrete spec, you approve it once, and from then on the agent runs on
its own: monitoring sim conditions, reacting to events, or firing on a schedule. Every action an
agent takes is written to the backend with a full paper trail and streamed to a terminal-style
activity log, color-coded by agent.

### The product in one breath
Three operators (with distinct roles) author background agents that watch a live delivery sim and
intervene — flagging late routes, reassigning slow ones to faster drivers, injecting disruptions,
or auto-notifying customers of failed deliveries — each action logged, attributable, and reversible.

---

## 2. How the domain maps onto the architecture prompt

This is the conceptual bridge. Internalize it before writing code.

| Sim concept | Architecture-prompt primitive |
|---|---|
| An **agent** you author and deploy | An `Agent` row bound to a `Conversation` + a compiled spec |
| **Briefing** the agent in the chat | `USER` message → agent loop → tool calls (authoring only) |
| The model **compiling** your intent | Gemini emits an `agent_deploy` call carrying a structured `AgentSpec` |
| **Approving** the agent before it runs | The architecture's **confirm tier** + resumable pending action |
| A deployed agent **running in the background** | The **Agent Runtime** (new — see §5), driven by triggers, not by chat |
| A sim control (boost / hold / cancel / notify) | A `defineTool()` entry in `TOOLS`, tier + RBAC enforced |
| **Read vs Write** capability badge (eye / pencil) | Derived from the tool tiers/kinds the agent is authorized to use |
| The right-hand **terminal activity log** | An append-only `ActivityEvent` stream + `tool_result` events, colored per agent |
| **Personas** (Ops Manager / CX Lead / Transport Planner) | `User` rows + `AppRole` — the RBAC boundary |
| **Routes / lanes** the agents act on | Domain `Route` / `RouteRun` models |

**Key reframe from the architecture prompt's default:** the architecture prompt's loop is
request/response (a human message drives `driveLoop`). Sim keeps that path **for authoring**, and
adds a **second entry point** — the Agent Runtime — where a *trigger* (not a human) drives an
already-compiled agent. Both paths share the same `TOOLS` registry, the same `safeExecute`, and the
same `AuthContext`-based RBAC. The runtime executes a deployed agent **as its owner** so tools
self-authorize identically whether a human or a trigger initiated the turn.

---

## 3. Domain data model (Prisma additions)

Add these to the schema *in addition to* the architecture prompt's required `Conversation` /
`Message` models and `User` model. Keep `select:` discipline and org/owner scoping per the
architecture invariants.

```prisma
enum AppRole {
  ADMIN              // full access incl. adversarial injection
  OPS_MANAGER        // read/flag + route holds & cancels (oversight)
  CX_LEAD            // read/flag + customer comms (outbound queue)
  TRANSPORT_PLANNER  // read/flag + route speed/reassign writes
}

enum RouteStatus { ACTIVE  HELD  CLOSED }

enum RunOutcome  { IN_PROGRESS  DELIVERED  FAILED  CANCELLED }

enum AgentStatus { DRAFT  ACTIVE  PAUSED  DECOMMISSIONED }

enum TriggerType { MONITOR  EVENT  SCHEDULE }

enum SimEventType { DELIVERED  FAILED  BLOCKED  LATE  RESET }

enum Capability  { READ  WRITE  READ_WRITE }

enum FieldType    { NUMBER  DATETIME  STRING  BOOLEAN }
enum FieldCompute { ON_RUN_START  EACH_TICK  ON_EVENT  MANUAL }

model Route {
  id        String      @id @default(cuid())
  index     Int         @unique          // 0..N-1, drives vertical position in the sim
  label     String                        // e.g. "RT-014"
  status    RouteStatus @default(ACTIVE)
  attributes Json?                         // agent-defined tracked fields (see §3.1 / FieldDef)
  currentRunId String?  @unique
  runs      RouteRun[]
  events    SimEvent[]
  interventions Intervention[]
  @@index([status])
}

// One vehicle journey. A reset spawns a NEW RouteRun (a "reinitialization").
// Past runs are RETAINED for analytics/queryability — never deleted on reset.
model RouteRun {
  id          String     @id @default(cuid())
  routeId     String
  seq         Int                          // monotonically increasing runtime number per route
  baseSpeed   Float                        // random launch speed (units/sec, logical)
  progress    Float      @default(0)       // 0..1 along the track, advanced by the server tick
  outcome     RunOutcome @default(IN_PROGRESS)
  attributes  Json?                          // agent-defined per-run values (projectedDelivery, etc.)
  startedAt   DateTime   @default(now())
  endedAt     DateTime?
  route       Route      @relation(fields: [routeId], references: [id], onDelete: Cascade)
  interventions Intervention[]
  events        SimEvent[]
  @@index([routeId, seq])
  @@index([outcome])
}

// The extensible paper trail AND the live-effect source. New agent behaviors add
// new `kind` values + `params` shape — NO schema migration required.
// kinds (open set): BOOST THROTTLE SET_SPEED HOLD RELEASE CANCEL REASSIGN FLAG
//                   WARN BLOCKAGE INJECT_FAILURE NOTIFY ...
model Intervention {
  id          String   @id @default(cuid())
  agentId     String?                       // null = system/manual
  ownerUserId String                        // who the action is attributed to (RBAC actor)
  routeId     String
  routeRunId  String?                       // the specific run this acted on (analytics)
  kind        String                        // see open set above
  params      Json                          // { factor }, { fromRouteId, toRouteId }, { speed:0 }, ...
  active      Boolean  @default(true)        // false once reverted/superseded/run ended
  createdAt   DateTime @default(now())
  route       Route    @relation(fields: [routeId], references: [id], onDelete: Cascade)
  run         RouteRun? @relation(fields: [routeRunId], references: [id], onDelete: SetNull)
  agent       Agent?   @relation(fields: [agentId], references: [id], onDelete: SetNull)
  @@index([routeId, active])
  @@index([agentId, createdAt])
}

// What EVENT-triggered agents subscribe to. Emitted by the server runtime tick.
model SimEvent {
  id         String       @id @default(cuid())
  type       SimEventType
  routeId    String
  routeRunId String?
  payload    Json                            // { pacePct }, { reason }, ...
  createdAt  DateTime     @default(now())
  consumed   Boolean      @default(false)    // optional dedupe guard for EVENT agents
  route      Route        @relation(fields: [routeId], references: [id], onDelete: Cascade)
  run        RouteRun?    @relation(fields: [routeRunId], references: [id], onDelete: SetNull)
  @@index([type, createdAt])
  @@index([consumed, createdAt])
}

// An agent-defined tracked field (see §3.1). Created during authoring by an agent whose owner
// holds the DATA_DEFINE capability. ADDITIVE ONLY — never runs DDL/migrations; values live in the
// `attributes` Json store on Route/RouteRun. Deactivating (active=false) cleanly removes it.
model FieldDef {
  id          String       @id @default(cuid())
  key         String                          // "projectedDelivery"
  label       String                          // "Projected delivery time"
  entity      String                          // "Route" | "RouteRun"
  type        FieldType
  compute     FieldCompute                    // when the runtime evaluates it
  expression  String?                         // bounded formula over a whitelisted context (see §5.6)
  unit        String?                         // "ms" | "%" | ...
  ownerUserId String                          // attributed author (must hold DATA_DEFINE)
  agentId     String?                         // the agent that introduced it
  active      Boolean      @default(true)
  createdAt   DateTime     @default(now())
  agent       Agent?       @relation(fields: [agentId], references: [id], onDelete: SetNull)
  @@unique([entity, key])
  @@index([active, compute])
}

// A deployed agent. Bound 1:1 to the Conversation that authored it.
model Agent {
  id             String      @id @default(cuid())
  conversationId String      @unique
  ownerUserId    String                       // the persona; runtime runs AS this user
  name           String                       // "Agent A · Late-route flagger"
  color          String                       // persona color, used everywhere in the UI
  status         AgentStatus @default(DRAFT)
  triggerType    TriggerType
  triggerConfig  Json                          // see §5.2 (condition / event filter / interval)
  spec           Json                          // compiled AgentSpec: actions plan (see §5.3)
  capability     Capability                    // derived from the action plan's tools
  approvedAt     DateTime?
  createdAt      DateTime    @default(now())
  conversation   Conversation @relation(fields: [conversationId], references: [id], onDelete: Cascade)
  owner          User         @relation(fields: [ownerUserId], references: [id])
  interventions  Intervention[]
  outbound       OutboundMessage[]
  fields         FieldDef[]
  @@index([status, triggerType])
  @@index([ownerUserId])
}

// The CX customer-notification queue — makes a CX agent's effect VISIBLE.
model OutboundMessage {
  id        String   @id @default(cuid())
  agentId   String?
  routeId   String?
  channel   String                            // "SMS" | "EMAIL"
  to        String                            // demo: a synthetic customer handle
  body      String                            // may be model-generated (see §5.3 generate action)
  status    String   @default("QUEUED")       // "QUEUED" | "SENT"
  createdAt DateTime @default(now())
  agent     Agent?   @relation(fields: [agentId], references: [id], onDelete: SetNull)
  @@index([status, createdAt])
}

// Append-only feed powering the right-hand terminal log. Color-coded by agent/persona.
model ActivityEvent {
  id        String   @id @default(cuid())
  agentId   String?
  userId    String?
  color     String                            // line color (--lc in the prototype)
  tag       String                            // short agent label, e.g. "Agent A"
  text      String
  level     String   @default("ACTION")       // "ACTION" | "SYSTEM" | "ALERT"
  createdAt DateTime @default(now())
  @@index([createdAt])
}
```

**Analytics requirement (from your steer):** because `RouteRun` rows persist across resets and
every `Intervention` references the run it acted on, you can answer "what did agents do to route 14
across its last 30 runtimes?" with a single indexed query. Don't garbage-collect runs on reset.

### 3.1 Agent-defined fields (safe, additive schema extension)

Agents can introduce **new tracked data** during authoring — e.g. the late-route agent defining a
`projectedDelivery` time per run, then monitoring live ETA against it. This is real, persisted,
queryable data the agent created. To make this powerful *and* safe, it is implemented as an
**app-level extensible attribute system, never as runtime DDL**:

- **Definitions** live in `FieldDef` rows (an open registry, like `Intervention.kind` is an open
  set). A definition names the field, its target entity, its type, and **how/when it is computed**.
- **Values** live in the `attributes` JSONB column on `Route` / `RouteRun` — additive, so existing
  models and queries are untouched. Per-run fields (like `projectedDelivery`) live on `RouteRun`,
  so they're automatically retained per runtime for analytics (§3 invariant).
- **Hard boundary:** agents do **not** edit `prisma/schema.prisma`, run `prisma migrate`, or issue
  `ALTER TABLE`. There is no path from an agent to live DDL. Field defs are additive and reversible
  (`active=false` removes one; values are just JSON keys). This keeps the capability safe by
  construction — an agent cannot drop columns, mutate types, or corrupt the core schema.
- **Computation** is declarative and sandboxed (see §5.6): a bounded `expression` over a whitelisted
  context, compiled to a safe AST at deploy time and evaluated by the runtime on the chosen
  lifecycle hook. No `eval`/`Function`, no arbitrary code execution.
- **Gated** by the `DATA_DEFINE` capability (§4) — only agents whose owner holds it may create
  fields — and surfaced in the `agent_deploy` approval card (§6) so a human sees exactly what data
  the agent will start tracking before approving. ("...provided their permission model is sufficient
  and the agent deems this safe.")

Worked example — the late-route agent (Agent A) defines two fields and monitors the gap:
```jsonc
// FieldDef: projectedDelivery — a baseline ETA fixed shortly after the run starts
{ "key": "projectedDelivery", "entity": "RouteRun", "type": "DATETIME",
  "compute": "ON_RUN_START", "expression": "startedAt + (distanceRemaining / baseSpeed)" }
// FieldDef: estimatedDelivery — a live ETA recomputed every tick from current pace + position
{ "key": "estimatedDelivery", "entity": "RouteRun", "type": "DATETIME",
  "compute": "EACH_TICK",     "expression": "now + (distanceRemaining / effectiveSpeed)" }
// MONITOR predicate then flags slippage:  estimatedDelivery > projectedDelivery + slack
```

---

## 4. RBAC / personas

Three seeded operators, each a `User` with a role and a color. Roles are the security boundary; an
agent can only be granted tools its **owner** is allowed to use, and the runtime executes the agent
under the owner's `AuthContext` so tools re-check on every firing.

| Persona (seed) | Role | Color (token) | Read/flag | Route writes | Customer comms | Define fields | Adversarial injection |
|---|---|---|---|---|---|---|---|
| **Mara** · Ops Manager | `OPS_MANAGER` | `--neon-green` `#34f5a0` | ✓ | hold / cancel | — | ✓ | — |
| **Theo** · CX Lead | `CX_LEAD` | `--neon-pink` `#ff4d8d` | ✓ | — | ✓ (outbox) | — | — |
| **Iris** · Transport Planner | `TRANSPORT_PLANNER` | `--neon-cyan` `#3fdcff` | ✓ | speed / reassign / hold | — | ✓ | — |
| *(Admin, optional)* | `ADMIN` | `--neon-purple` `#bd7bff` | ✓ | ✓ | ✓ | ✓ | ✓ |

> **`DATA_DEFINE`** is the "Define fields" capability — the right to introduce agent-defined tracked
> fields (§3.1). Granted to Ops Manager, Transport Planner, and Admin; denied to CX Lead. Like every
> other capability it's re-checked at runtime under the agent's owner `AuthContext`.

> Persona→color note: the prototype's final mapping is Ops=green, CX=pink, Planner=cyan. Keep it.
> The persona bar at the top of the navigator is "Compose as" — the active persona tints the whole
> authoring thread and every downstream artifact (log lines, sim highlights) in its color.

`getAuthContext()` (sandbox, per architecture §6) resolves the **active persona** — drive it from a
simple selectable "Compose as" session value rather than always defaulting to the first ADMIN. The
runtime, by contrast, derives its `AuthContext` from `agent.ownerUserId`.

---

## 5. The Agent Runtime — autonomous background execution (NEW)

This is the piece beyond the architecture prompt. It is a **server-side singleton scheduler** that
runs deployed agents without a human in the loop. Because the app runs as a long-lived Node process
(Docker dev container / Render web service — **not** serverless functions), a single in-process
interval is acceptable. Start it once on server boot; guard against double-start with a module-level
singleton (mirror the Prisma singleton pattern).

### 5.1 The tick loop (~1–4 Hz, e.g. every 500ms)

Each tick, in order:

1. **Advance the world (coarse, logical — NOT pixel physics).** For every `ACTIVE` route with an
   `IN_PROGRESS` run: advance `progress` by `effectiveSpeed * dt`, where `effectiveSpeed = baseSpeed ×
   (product of active speed interventions)`, clamped/zeroed by `HOLD`/`SET_SPEED:0`/`BLOCKAGE`.
   - On `progress >= 1`: close the run as `DELIVERED` (or `FAILED` if a failure intervention applies),
     emit a `SimEvent`, mark superseded interventions `active=false`, spawn the next `RouteRun`
     (`seq+1`, new random `baseSpeed`) — a **reinitialization**.
   - If a run has been below a pace threshold too long, emit a `LATE` `SimEvent` (debounced).
2. **Fire MONITOR agents.** Evaluate each active monitor-agent's condition over current route state;
   for matching routes, run its action plan.
3. **Drain EVENT agents.** For each active event-agent, find new matching `SimEvent` rows since its
   last cursor; run its action plan per event; advance cursor / mark `consumed`.
4. **Fire SCHEDULE agents** whose interval has elapsed.
5. **Persist + log.** Every action writes an `Intervention` (and/or `OutboundMessage`) and appends an
   `ActivityEvent`. Metrics (delivered, throughput/min, avg speed, active agents) are recomputed.

The browser never needs to be open for any of this to happen. The client is a *viewer* (see §7).

### 5.2 Trigger taxonomy (`triggerType` + `triggerConfig`)

- **MONITOR** — a condition over live route state, re-evaluated each tick.
  `triggerConfig`: `{ predicate: "pace_below", value: 0.33, target: "all" | "slowest:N" | "range:a-b" }`.
  *Re-evaluates continuously* → this is how "standing rules" work: "keep the slowest 10 boosted"
  always tracks whichever are currently slowest. (Snapshot agents are just monitor agents bound to a
  fixed route-id set captured at deploy time.)
- **EVENT** — react to new `SimEvent` rows of a type.
  `triggerConfig`: `{ on: "FAILED" | "LATE" | "BLOCKED" | ..., filter?: {...} }`. One firing per new row.
- **SCHEDULE** — a periodic timer.
  `triggerConfig`: `{ everyMs: 20000, action: "blockage", count: 3, target: "random" }`.

These three cover every behavior you described, including user-invented future agents (random
blockages = SCHEDULE; auto-notify on failure = EVENT; flag late = MONITOR).

### 5.3 The compiled `AgentSpec` (`agent.spec`)

Authoring (Gemini) compiles natural language into a **declarative, deterministic plan** so the
runtime does **not** call the model every tick (cost + latency). Shape:

```jsonc
{
  "summary": "Flag any route under 33% pace to ground ops.",
  "actions": [
    // direct tool call; params may interpolate from trigger context ($route, $run, $event)
    { "type": "tool", "tool": "route_flag", "args": { "routeId": "$route.id", "note": "late → ground ops" } }
  ]
}
```

Two action types:
- **`tool`** — a direct, pre-bound `TOOLS[...]` call with args templated from the trigger context.
  Used by flag/boost/throttle/hold/cancel/blockage agents. Cheap and fully deterministic.
- **`generate`** — a *bounded* model call that produces content which feeds a following tool. Used
  by the CX notifier: `generate` a short customer message body from the failure context, then
  `notification_enqueue` with that body. This is the *only* place the runtime touches Gemini, and
  it's per-firing, not per-tick. Keep the generate prompt bounded and treat its output as data.

> Authoring may also re-plan: re-briefing an agent in its thread recompiles `spec`/`triggerConfig`
> (and may require re-approval if capability widens — see §6).

### 5.4 Runtime authorization

The runtime builds `AuthContext` from `agent.ownerUserId` and calls the *same* `safeExecute` path.
If an owner's role can't use a tool the spec references, the action fails closed (logged as an
`ALERT` ActivityEvent). Never bypass tool self-authorization for "trusted" background runs.

### 5.5 Enable / disable — the intervention toggle (first-class)

Every deployed agent has an on/off toggle in the left panel (§9.2). Its purpose is to let the
operator **stop an agent from intervening further** on the live stream — so they can observe how the
simulation unfolds without that agent reacting to new conditions — then turn it back on. The
semantics are deliberately simple: **disabling stops future actions; it does NOT undo past ones.**

- **State.** The toggle maps to `AgentStatus`: ON = `ACTIVE`, OFF = `PAUSED`. Distinct from
  `DECOMMISSIONED` (toggling is reversible and non-destructive; decommissioning is permanent).
  Backed by the `agent_pause` / `agent_resume` tools (`auto` tier — no confirm needed to toggle).
- **Turn OFF →** the runtime **skips** this agent on every tick: no MONITOR eval, no EVENT draining
  (its event cursor freezes so it won't replay the backlog on resume), no SCHEDULE firings. The
  agent stops touching the sim. Log a `SYSTEM` `ActivityEvent`: `"Agent B paused"`.
- **In-flight standing effects PERSIST.** Interventions the agent already applied stay `active` and
  keep affecting the world: a held route stays held, a `SET_SPEED:0` route stays stopped, a boost
  keeps boosting. We do not revert mutations on disable — the agent simply stops adding new ones.
  Those effects resolve naturally when the run ends/resets, or when another actor (a human, another
  agent, or the agent itself once re-enabled) changes them.
- **Turn ON →** the agent resumes from the *current* world state (not a replay). MONITOR agents
  re-evaluate against live conditions and apply standing rules where they now match; SCHEDULE resets
  its next-fire clock; EVENT resumes from "now". Log `"Agent B resumed"`.
- **UX affordance.** The toggle and agent-card dot reflect ON/OFF instantly (optimistic). The
  visible payoff is *divergence over time*: with Agent B (reassigner) off, newly-slow lanes are no
  longer rescued and the backlog grows; flip it on and it starts catching up again. Tune the demo
  (§10) so this is legible within seconds.

### 5.6 Computing agent-defined fields (sandboxed)

The runtime owns evaluation of active `FieldDef`s (§3.1). Slot it into the tick loop (§5.1):

- **After a new run spawns** → evaluate all active `ON_RUN_START` defs for that run and write to
  `RouteRun.attributes` (this is where `projectedDelivery` is fixed "shortly after the route
  begins").
- **Each tick, before agent evaluation** → evaluate `EACH_TICK` defs (e.g. `estimatedDelivery`) and
  update `attributes`, so MONITOR predicates in the same tick read fresh values.
- **On matching SimEvent** → evaluate `ON_EVENT` defs.

**The expression sandbox (non-negotiable safety boundary):**
- Compile each `expression` to an AST **at deploy time** with a tiny whitelisted parser — arithmetic,
  comparison, `min/max/abs/round`, and a fixed set of identifiers only. **No `eval`, no `Function`,
  no property access, no calls into Node.** Reject anything outside the grammar at deploy (the deploy
  fails with a clear error before the agent ever runs).
- The evaluation **context** is a frozen, whitelisted bag: `startedAt, now, progress, baseSpeed,
  effectiveSpeed, distanceTotal, distanceRemaining, seq`, plus any *already-computed* attributes on
  the same entity. Nothing else is reachable — no Prisma, no fs, no network, no other rows.
- Evaluation is pure and bounded (constant work, no loops). A def that throws/returns NaN is skipped
  for that tick and logged once as a `SYSTEM` event; it never crashes the loop.
- Writing values is the runtime's job, not a tool the agent calls per tick. (An optional `data_write`
  tool exists for the rare agent that computes a value inside a `generate` action — §8.6.)

Because defs compile at deploy and run deterministically, field tracking costs no model calls at
runtime — consistent with §5.3.

---

## 6. The authoring chat & the single confirm gate

Authoring uses the architecture prompt's loop verbatim, with **one** confirm-tier tool:
`agent_deploy`.

Flow:
1. Operator opens a thread (as the active persona) and briefs the agent in plain language.
2. The model asks any clarifying questions, then calls **`agent_deploy`** (tier `confirm`) carrying
   the assembled `{ name, triggerType, triggerConfig, spec, capability, fieldDefs? }`. If the agent
   needs to track new data (§3.1), the proposed `FieldDef`s ride along here.
3. The loop persists the pending action and emits `confirmation_required`; the UI renders an
   **approval card** summarizing trigger + actions + capability + the RBAC check result **+ any new
   tracked fields** ("will add `projectedDelivery: datetime` on RouteRun, computed at run start as
   `startedAt + distanceRemaining / baseSpeed`"). The human sees exactly what data the agent will
   create before approving. Widening to include `DATA_DEFINE` always requires this fresh approval.
4. Operator approves → `Agent.status = ACTIVE`, `approvedAt` set, runtime begins executing it.
   Decline → stays `DRAFT`; the operator can refine and redeploy.
5. **After approval, no further per-action confirmation.** The deploy was the authorization; the
   agent then runs autonomously. (Re-deploying with *widened* capability requires a fresh approval;
   narrowing or pausing does not.)

`capability` is derived from the spec's tools: only read/flag tools → `READ`; any write/inject/notify
→ `WRITE`; both → `READ_WRITE`. This drives the eye/pencil badge (§7.4).

Optionally make `agent_decommission` confirm-tier too; pause/resume are auto.

---

## 7. The simulation visualization contract (client)

The client is a **viewer over server-authoritative state**, plus cosmetic smoothing. It must not be
the source of truth for outcomes.

### 7.1 Data it consumes
- A `routes` snapshot: per route `{ index, label, status, run: { progress, baseSpeed, outcome },
  effectiveMultiplier, interventions: [{ kind, agentId, color }], warn, lastTouch: { color, at } }`.
- A recent `ActivityEvent` page for the log; recent `SimEvent`s for indicators.
- Poll on a short interval (e.g. 500ms–1s) or stream via SSE; **interpolate** car x-position between
  snapshots so motion looks smooth at 60fps even though the server tick is coarse. Reuse the
  prototype's canvas renderer (`sim.js`) as the visual reference — but feed it server state instead
  of client-owned physics. Deliveries/throughput/avg-speed shown in the top bar come from server
  metrics, not a client counter.

### 7.2 Rendering rules (preserve the prototype exactly)
- One vehicle per route, left (depot) → right (destination); progress fill behind it; finish marker
  at the right; per-route delivery counter at the far right.
- **Speed color tiers:** slow `#ff9e3d` (amber), mid `#3fdcff` (cyan), fast `#34f5a0` (green),
  derived from effective speed. Held/closed cars render dim/grey with a red marker.
- Default 64 routes; tweakable 20–120 (Tweaks panel). Lane height = stage height / N.

### 7.3 Indicator system (the alarm/highlight layer — preserve + extend)
Priority order, top wins: **warning → agent-touch → watching**.
- **⚠ Yellow warning** — a route running late (auto when pace `< ~33%`, or when an agent explicitly
  escalates). Pulsing yellow lane wash + a blinking yellow triangle icon at the route's left gutter.
- **Agent-color touch highlight (the "display owner")** — whenever an agent acts on a route, the
  lane lights up in *that agent's color* with a left status dot, then fades over ~4.5s. **The most
  recent agent to act is the display owner** — latest action wins the highlight. Agents commonly act
  on the same route in sequence (e.g. Agent A flags a late route → Agent B reassigns it); when that
  happens the highlight hands off to the latest actor (B becomes owner), **but every agent that
  acted remains attributed**: all of them appear in the route's influence tabs (newest-first) and
  the hover tooltip, and **each action is its own colored line in the activity log** — so the full
  response chain is visible in history. This agent-to-agent response sequence is expected and common.
- **Faint agent wash + left tabs** — routes an agent is watching/owns keep a subtle steady tint and
  colored gutter tabs.
- **New for this build:** a `FAILED` run flashes red with an `✕`; a `BLOCKED`/`HOLD` route shows the
  held bars + red marker (already in the prototype's paused styling); a `CLOSED` route renders dimmed.
  Keep these consistent with the existing legend; extend the legend text accordingly.
- Hover tooltip reports progress %, speed % (+ multiplier), delivered count, `▲ WARNING · late`,
  `ON HOLD`, and which agents are influencing the route (colored).

### 7.4 Capability badge (preserve the final prototype decision)
Bottom-right of each agent card: **icon only, no border, no text**. Eye `#5aa6ff` = read,
pencil `#ffce3a` = write, both icons (`#bd7bff`) = read/write. Derived from `agent.capability`.
**Plus a distinct third glyph for schema authors:** an agent holding `DATA_DEFINE` (one that creates
tracked fields, §3.1) shows a purple **db/plus** icon (`--neon-purple` `#bd7bff`) alongside its
read/write glyph(s). This is orthogonal to read/write — it signals "this agent shapes the data
model," so the board reveals at a glance which agents are schema authors.

---

## 8. Tool catalog (`defineTool()` specs)

One file per area under `lib/tools/`, aggregated in `lib/tools/index.ts`. Every tool: `import
"server-only"`, Zod input, self-authorize against `ctx` FIRST, scope Prisma queries, return
`ToolResult`. Tiers below; **only `agent_deploy` is `confirm`** (per §6). All sim tools are `auto`
when fired by the runtime — the deploy gate already authorized them.

### 8.1 Observe / read (`auto`; all roles)
- `route_list` — routes with status, current pace %, delivered count. *(read)*
- `route_inspect` — one route + its current run + active interventions + recent events. *(read)*
- `sim_metrics` — delivered, throughput/min, avg speed %, active agent count. *(read)*
- `events_query` — recent `SimEvent`s by type/route (feeds EVENT agents & analytics). *(read)*
- `run_history` — past `RouteRun`s + interventions for a route (the analytics surface). *(read)*

### 8.2 Annotate / flag (`auto`; all roles — read-capability)
- `route_flag` — attach a watch flag / note to a route (Intervention `kind:FLAG`). *(read)*
- `route_warn` — raise an explicit yellow warning for N seconds (Intervention `kind:WARN`). *(read)*

### 8.3 Route writes (`auto`; `TRANSPORT_PLANNER`, `OPS_MANAGER`, `ADMIN` per matrix)
- `route_boost` — speed × factor (>1). `kind:BOOST`, `params:{factor}`. *(write)*
- `route_throttle` — speed × factor (<1). `kind:THROTTLE`. *(write)*
- `route_set_speed` — absolute multiplier incl. `0` (adversarial stop). `kind:SET_SPEED`. *(write)*
- `route_hold` / `route_release` — pause/resume a route. `kind:HOLD`/`RELEASE`. *(write)*
- `route_cancel_run` — fail/cancel the current run, attribute reason. `kind:CANCEL`. *(write)*
- `route_reassign` — move the active delivery to the next available route.
  `kind:REASSIGN`, `params:{fromRouteId,toRouteId}`. *(write)*

### 8.4 Disruption / adversarial injection (`auto`; `ADMIN` only)
- `route_blockage` — block N routes for a duration. `kind:BLOCKAGE`. *(write/inject)*
- `inject_failure` — force an end-of-route delivery failure. `kind:INJECT_FAILURE`. *(write/inject)*

### 8.5 Customer comms / outbound (`auto`; `CX_LEAD`, `ADMIN`)
- `notification_enqueue` — queue an `OutboundMessage` (channel, to, body). *(write)*
- `outbox_status` — read queued/sent counts. *(read)*

### 8.6 Agent lifecycle
- `agent_deploy` — **`confirm`** — persists/activates an agent from an `AgentSpec`. The single human
  gate. Validates the spec's tools against the owner's role; rejects out-of-scope plans.
- `agent_pause` / `agent_resume` — `auto`. Suspend/resume background execution.
- `agent_decommission` — `confirm` (recommended). Removes the agent; interventions go `active=false`;
  history is retained.

### 8.7 Data definition (`OPS_MANAGER`, `TRANSPORT_PLANNER`, `ADMIN` — `DATA_DEFINE`)
- `data_define_field` — **`confirm`** — register a new `FieldDef` (§3.1): `{ key, label, entity,
  type, compute, expression, unit }`. Self-authorizes against `DATA_DEFINE`; **validates and compiles
  the `expression` to a safe AST (§5.6) at call time** and rejects anything outside the grammar.
  Additive only — it cannot alter or drop existing fields. Surfaced in the deploy approval card.
- `data_write` — `auto` — write a single computed value into an entity's `attributes` for a field the
  agent owns. Optional; for agents that compute a value inside a `generate` action rather than via a
  declarative `expression`. Declarative `FieldDef` compute (§5.6) is preferred.
- `data_query` — `auto` (read) — read current/historical attribute values for a route/run (analytics
  over agent-defined fields; available to all roles).

> Adding a future capability = add a tool here (+ maybe a new Intervention `kind` or `FieldDef`).
> The runtime, schema, and log all absorb it without a structural change or a migration.

---

## 9. UX / visual design spec (pixel-perfect — match the prototype)

The look is non-negotiable: **dark neon pixel-art ops console, CRT-tinged.** Rebuild it in
Next.js + Tailwind 4, but the *visual output* must match the prototype's `styles.css`. Treat the
bundle's `project/` files (`Sim Agent Bonanza.html`, `styles.css`, `sim.js`, `ui.js`, `log.js`,
`agents.js`) as the canonical visual + interaction reference. Port behavior; match pixels.

### 9.1 Type & palette
- Fonts: **Press Start 2P** (headings/labels) and **VT323** (body/terminal), via Google Fonts.
- Three palettes via `body[data-palette]`: **midnight** (default), **signal**, **ember** — copy the
  full CSS-variable sets from the prototype verbatim. Neon tokens: green `#34f5a0`, cyan `#3fdcff`,
  amber `#ffd23f`, pink `#ff4d8d`, purple `#bd7bff`, red `#ff5b5b`.
- `image-rendering: pixelated`; no font smoothing; CRT scanline overlay + vignette over the stage.

### 9.2 Layout — three columns + top bar
`#app` grid: rows `auto 1fr`; columns **`384px | 1fr | 366px`**; areas `top top top` / `nav stage log`.

- **Top bar (70px):** brand mark (notched neon-green square) + `SIM` / `AGENT BONANZA` + blinking
  pink `LIVE` pip · **stats** (Delivered, Throughput `/min`, Avg Speed `%` with good/warn/bad color,
  Active Agents) · **controls** (`1× / 2× / 4×` speed group, cyan = active; play/pause). The speed
  multiplier scales the **server tick rate** (and thus the visible sim), not just the animation.
- **Left navigator (384px):** persona bar ("Compose as", 3 personas, active = colored glow) ·
  `+ NEW AGENT` · thread/agent list (cards: dot, title, last line, "N rules · M routes" meta, an
  on/off toggle, and the eye/pencil capability badge bottom-right) · a **chat view that slides over
  the nav** (header with back/persona-avatar/title/toggle/decommission, message bubbles, effect
  chips, the approval card for `agent_deploy`, and the composer textarea + send).
- **Center stage:** the canvas sim (§7) with depot/destination edge labels, the indicator legend
  (bottom-left), and the hover tooltip.
- **Right activity log (366px):** header `ACTIVITY LOG` + green `STREAM` pip + `CLR` · the terminal
  body (each line: dim timestamp, `▌`+colored agent tag, message; `SYS` lines dim; `ALERT` lines
  emphasized) · a blinking `>█` prompt. Color each line by the acting agent's color. Cap ~320 lines,
  auto-scroll when near bottom. This is now fed by **real** `ActivityEvent` rows (agent firings,
  deploys, pauses, system notes) — not synthetic chatter.
- **Tweaks panel (optional, keep):** the React island for palette / route count (20–120) / show
  agent tabs. Reuse `tweaks-panel.jsx` shell.

### 9.3 Interaction parity checklist
- Compose-as persona tints the thread + all its log lines + sim highlights.
- Deploy shows an approval card; approve → agent appears ACTIVE and starts firing in the background.
- **The on/off toggle is the marquee interaction (§5.5):** off → the agent stops intervening on new
  conditions (in-flight effects it already applied persist); on → it resumes from the current state.
  The payoff is divergence over time — e.g. with the reassigner off, the slow-lane backlog grows.
- Hover any route for live stats + influencing agents; warnings/holds/failures render per §7.3.
- Speed `1×/2×/4×` and play/pause affect the live (server-driven) sim.

---

## 10. Seed data / demo state

Seed three personas (§4) and **four** agents that together produce a self-driving, legible demo
(each showcases a different trigger + capability + role):

1. **Agent A · Late-route flagger** — *Ops Manager*, **MONITOR**, **READ + DATA_DEFINE**.
   At authoring it **defines two tracked fields** (§3.1, §5.6): `projectedDelivery` (fixed
   `ON_RUN_START`) and `estimatedDelivery` (recomputed `EACH_TICK`). Its MONITOR condition flags any
   run whose live ETA slips past projection (`estimatedDelivery > projectedDelivery + slack`) via
   `route_flag` + `route_warn` → "ETA slip → ground ops". Showcases agent-authored schema extension,
   the sandboxed evaluator, yellow warnings, and green touch highlights. Makes no dispatch changes.
2. **Agent B · Route reassigner** — *Transport Planner*, **MONITOR**, **WRITE**.
   Condition `slowest:8`. Action: `route_boost ×1.6` (and/or `route_reassign`) + mark expedited.
   Visibly speeds the slowest routes; cyan touch highlights.
3. **Agent C · Disruption injector** — *Admin*, **SCHEDULE**, **WRITE (adversarial)**.
   Every ~20s: `route_blockage`/`inject_failure` on a few random routes. Generates the `FAILED`/
   `BLOCKED` events the others react to — the engine of the demo. Purple lines in the log.
4. **Agent D · Failed-delivery notifier** — *CX Lead*, **EVENT**, **READ_WRITE**.
   On `SimEvent FAILED`: `generate` a short customer message body, then `notification_enqueue`
   (SMS/EMAIL). Demonstrates EVENT triggers, the model-`generate` action, the outbound queue, and
   CX RBAC. Pink lines in the log; visible in the outbox count.

Result on load: C injects failures/blockages → D auto-notifies customers, A flags the lateness, B
repairs the slow routes — all color-coded in the terminal, all attributable, all queryable.

---

## 11. Build-order addendum (extends architecture §13)

Do the architecture prompt's steps 1–11 first (schema → db → auth → tool types → tools → registry →
client → events → serialize → system-prompt → loop), then:

12. **Domain schema** — add the §3 models + `AppRole` to `prisma/schema.prisma`, incl. `FieldDef`
    and the `attributes` JSON columns (§3.1).
13. **Tool catalog** — implement §8 across `lib/tools/route_*.ts`, `notifications_tools.ts`,
    `agent_tools.ts`, `data_tools.ts`; aggregate in `index.ts`. Wire `agent_deploy` as the confirm
    gate and `data_define_field` (confirm, `DATA_DEFINE`) with its deploy-time AST validation.
14. **Agent Runtime** — `lib/runtime/scheduler.ts` (§5): the tick loop, trigger evaluators, the
    `tool`/`generate` action executor (reusing `safeExecute` under the owner's `AuthContext`),
    SimEvent emission, ActivityEvent logging, and the sandboxed `FieldDef` evaluator + expression
    parser (§5.6, `lib/runtime/expr.ts`). Start it once on server boot.
15. **Chat API** — the architecture's SSE route for authoring; emit `confirmation_required` for
    `agent_deploy`.
16. **State/feed APIs** — a routes-snapshot endpoint + an ActivityEvent feed (poll or SSE) for the
    client viewer.
17. **UI** — three-column shell (§9), persona bar, agent list + capability badge, sliding chat view
    + approval card, canvas viewer fed by server state (port `sim.js`), terminal log (port `log.js`),
    Tweaks island.
18. **Seed** — the personas + four demo agents (§10).

---

## 12. Domain invariants (in addition to architecture §14)

1. **The server runtime is the source of truth for sim outcomes.** The client interpolates; it never
   decides deliveries, failures, or metrics.
2. **A route reset creates a new `RouteRun`; prior runs are retained.** No GC on reset — analytics
   depend on history.
3. **Interventions are append-only and attributable** (`agentId` + `ownerUserId`); reverting sets
   `active=false`, never deletes. The paper trail is permanent.
4. **Background agents run under their owner's `AuthContext`.** Tools self-authorize identically for
   human-driven and trigger-driven turns. No "trusted runtime" bypass.
5. **`agent_deploy` is the only human gate.** Once approved, the agent acts autonomously; widening
   capability on re-deploy requires re-approval.
6. **The Agent Runtime touches Gemini only via bounded `generate` actions** (per firing), never on
   every tick. Authoring uses the full model loop; runtime evaluation is deterministic.
7. **`Intervention.kind` is an open set.** New behaviors add a kind + params (+ a tool), never a
   schema migration. Keep the renderer and log resilient to unknown kinds (graceful default).
8. **Agent-defined fields are additive, sandboxed, and DDL-free.** Agents extend data only via
   `FieldDef` + the `attributes` JSON store (§3.1), gated by `DATA_DEFINE`, compiled to a safe AST at
   deploy (§5.6). No agent path ever edits `schema.prisma`, runs `prisma migrate`, issues `ALTER`/
   `DROP`, or executes arbitrary code. Definitions are reversible (`active=false`); core models are
   never mutated. The deploy approval card always shows new fields before they take effect.
8. **Match the prototype's pixels.** The retro pixel-art console, three-column layout, indicator
   system, and terminal log are product identity — port them faithfully.
```
