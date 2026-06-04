# SIM — Logistics Agent Bonanza

A retro, pixel-art **logistics operations console** where human operators author **AI agents that
monitor and intervene in a live delivery simulation**. Agents aren't one-shot chatbots — you brief
one in plain language, approve it once, and it runs **autonomously in the background**: monitoring
route conditions, reacting to events, or firing on a schedule. Every action is attributed, logged to
a terminal-style activity feed, and reversible.

Built per two design documents in [`docs/`](docs/):
- [`agent_architecture_prompt.md`](docs/agent_architecture_prompt.md) — the interaction architecture
  (Next.js + Postgres + Prisma + Gemini agent loop, `defineTool()` registry, two-tier confirm flow,
  SSE streaming, RBAC).
- [`sim_application_design_prompt.md`](docs/sim_application_design_prompt.md) — the Sim domain
  (schema, the autonomous runtime, the tool catalog, personas/RBAC, the simulation + UX).

---

## Quick start

### Option A — Docker (recommended)

```bash
cp .env.example .env          # optionally add GEMINI_API_KEY (not required)
docker compose up --build
```

Open **http://localhost:3000**. The entrypoint automatically waits for Postgres, pushes the schema,
seeds the demo (3 personas + 4 agents + 64 routes), and starts the dev server. The simulation and
all four seed agents run **without a Gemini key** — a key only adds LLM-authored agent chat and
generated customer-message text.

To re-run schema push or seed manually:

```bash
docker compose exec app npx prisma db push
docker compose exec app npm run db:seed
```

### Option B — Local (Node 20+/22, your own Postgres)

> **Note:** You need a Postgres instance running on localhost. Update `DATABASE_URL` in `.env` to
> point at it (change `db` → `localhost`):
> `DATABASE_URL="postgresql://postgres:postgres@localhost:5432/agentsim?schema=public"`

```bash
npm install
cp .env.example .env          # edit DATABASE_URL to use localhost (see above)
npm run db:push               # sync schema to your Postgres
npm run db:seed               # personas + demo agents + routes
npm run dev                   # http://localhost:3000
```

---

## What you'll see

The center stage is a live sim of **64 delivery routes** — one vehicle per lane, depot → destination;
on arrival it delivers and a fresh run begins. Faster vehicles deliver more often. Four agents are
deployed at boot and immediately go to work:

| Agent | Persona / role | Trigger | Does | Shows off |
|---|---|---|---|---|
| **A · Late-route flagger** | Mara · Ops Manager | MONITOR | flags + warns routes running below pace | `DATA_DEFINE` — defines & tracks `projectedDelivery` / `estimatedDelivery` fields (purple DB badge) |
| **B · Route reassigner** | Iris · Transport Planner | MONITOR | boosts the slowest 8 routes ×1.6 | route writes; cyan touch highlights |
| **C · Disruption injector** | (Admin) | SCHEDULE | every 16s, fails 3 random deliveries | adversarial injection; emits `FAILED` events |
| **D · Failed-delivery notifier** | Theo · CX Lead | EVENT | on each `FAILED`, queues a customer SMS | EVENT trigger + the outbound queue + CX RBAC |

Together they form a self-driving loop: **C fails deliveries → D auto-notifies customers, while A
flags late routes and B rescues the slowest** — all color-coded in the activity log.

### Try it
- **Author an agent:** pick a persona ("Compose as"), hit **+ NEW AGENT**, describe a job
  ("boost the slowest 12 routes by 80%"), and **approve** the deploy card. It starts running.
- **The counterfactual toggle:** flip an agent off in the left panel — it stops intervening on new
  conditions (in-flight effects persist) so you can watch the fleet diverge; flip it back on to recover.
- **Hover any route** for live pace, multiplier, delivered count, warnings, and the agents influencing it.
- **Tweaks** (bottom-right): palette (midnight/signal/ember), lane count (20–120), agent tabs.

---

## Architecture

```
Browser (pixel console)                  Next.js server (single Node process)
─────────────────────────               ─────────────────────────────────────
SimCanvas  ── poll /api/state ─────────▶ in-memory World  ◀── Agent Runtime (tick ~500ms)
ActivityLog ─ poll /api/activity ──────▶ Postgres (Prisma) ◀──  • advances runs, emits SimEvents
ChatView ── SSE /api/chat ─────────────▶ Agent loop (Gemini)    • fires MONITOR/EVENT/SCHEDULE agents
                                          + TOOLS registry        • writes interventions + activity
```

- **Coarse server-authoritative sim.** The runtime owns each route's live run as a coarse progress
  scalar advanced on a slow tick (not 60fps physics). The browser interpolates motion from snapshots,
  so it's smooth — but the server is the source of truth and agents keep running with no browser open.
  (Live `progress` stays in memory; everything that matters — agents, interventions, sim events,
  completed runs, outbound messages, fields, activity — is persisted for the paper trail & analytics.)
- **The agent loop** (`lib/agent/`) is the request-driven authoring brain: Gemini function-calling,
  two tiers (`auto` / `confirm`), resumable pending actions, SSE. `agent_deploy` is the single
  human-approval gate. Without a `GEMINI_API_KEY`, a local interpreter compiles briefs into the same
  deploy/approve flow so the app is fully usable offline.
- **The agent runtime** (`lib/runtime/scheduler.ts`) is the autonomous brain: an in-process tick that
  evaluates deployed agents against live conditions / events / timers and runs their tools **as their
  owner** (RBAC re-checked every time). Started once via `instrumentation.ts`.
- **Tools** (`lib/tools/`) are the agent's only way to touch data — Zod-validated, self-authorizing,
  one `ToolResult` shape. Adding a capability = adding a tool.
- **Agent-defined fields** (`FieldDef` + a JSON `attributes` store) let agents track new data
  (e.g. ETA) via a **sandboxed expression evaluator** (`lib/runtime/expr.ts`) compiled at deploy —
  never DDL, never `eval`, fully additive & reversible.

### RBAC (personas)

| Role | read/flag | route writes | customer comms | define fields | inject |
|---|---|---|---|---|---|
| Ops Manager | ✓ | hold/cancel | — | ✓ | — |
| CX Lead | ✓ | — | ✓ | — | — |
| Transport Planner | ✓ | speed/reassign/hold | — | ✓ | — |
| Admin | ✓ | ✓ | ✓ | ✓ | ✓ |

---

## Project layout

```
app/                      Next.js App Router (page + API routes)
  api/{chat,state,activity,bootstrap,agents,conversation,personas,control}/
components/               Console, SimCanvas, ChatView, Tweaks, CapBadge …
hooks/                    useSimState (poll+interpolate), useActivity
lib/
  agent/                  loop, client, events, serialize, system-prompt
  auth/context.ts         AuthContext + capability model (sandbox auth)
  runtime/                world (in-memory sim), scheduler, expr (sandbox),
                          authoring (brief→spec), registry, fields, persist, boot
  tools/                  route / notification / data / agent tools + registry
  sim/constants.ts        shared geometry, colors, snapshot types
prisma/                   schema.prisma + seed.ts
docs/                     the two design prompts this was built from
```

## Environment

| Var | Required | Notes |
|---|---|---|
| `DATABASE_URL` | yes | Postgres connection string |
| `GEMINI_API_KEY` | no | enables LLM agent chat + generated message text; sim runs without it |
| `GEMINI_MODEL` | no | defaults to `gemini-2.5-flash` |
| `SIM_TICK_MS` | no | runtime tick interval (default 500) |

## Notes & deliberate simplifications

- **Sandbox auth.** The "logged-in" actor is the active "Compose as" persona (a cookie). Not
  production auth — see `lib/auth/context.ts`.
- **In-memory live progress.** Sub-second car position is ephemeral (rebuilt from DB agents on boot);
  this avoids hammering Postgres while keeping it authoritative for the paper trail and analytics.
- **Agents are compiled, then deterministic.** Authoring (Gemini) compiles a brief into a declarative
  spec; the runtime executes it without per-tick model calls. The one exception is the CX notifier's
  `generate` step (one bounded call per failure), which falls back to a template without a key.
- **Seed demo** is idempotent — re-running `db:seed` resets to the four-agent showcase.
