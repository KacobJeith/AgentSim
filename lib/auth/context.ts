import "server-only";
import { cookies } from "next/headers";
import { prisma } from "@/lib/db";
import type { AppRole } from "@prisma/client";

export class UnauthorizedError extends Error {
  constructor(message = "Not authenticated.") {
    super(message);
    this.name = "UnauthorizedError";
  }
}
export class ForbiddenError extends Error {
  constructor(message = "Forbidden.") {
    super(message);
    this.name = "ForbiddenError";
  }
}

export type AuthContext = {
  user: { id: string; email: string; name: string | null };
  role: AppRole;
  color: string;
  // Set by the background runtime when a tool is executed on behalf of a
  // deployed agent (so interventions are attributed and lanes tinted in the
  // agent's color). Undefined for human-driven (chat) tool calls.
  actingAgent?: { id: string; color: string } | null;
  // Set by the chat loop so agent_deploy can bind the new agent to its thread.
  conversationId?: string | null;
};

const ACTIVE_PERSONA_COOKIE = "sim_persona";

/**
 * Sandbox auth (architecture prompt §6). The "logged-in" actor is the active
 * persona chosen in the UI's "Compose as" bar, stored in a cookie. Falls back
 * to the first ADMIN/OPS user. NOT production auth.
 */
export async function getAuthContext(): Promise<AuthContext | null> {
  let userId: string | undefined;
  try {
    const store = await cookies();
    userId = store.get(ACTIVE_PERSONA_COOKIE)?.value;
  } catch {
    // cookies() unavailable outside a request scope (e.g. runtime) — fine.
  }

  const select = { id: true, email: true, name: true, role: true, color: true } as const;
  // Look up the cookie's persona; if it's stale (e.g. the DB was reseeded with
  // new ids), fall back to the first user instead of failing auth entirely.
  let user = userId ? await prisma.user.findUnique({ where: { id: userId }, select }) : null;
  if (!user) user = await prisma.user.findFirst({ orderBy: { createdAt: "asc" }, select });

  if (!user) return null;
  return {
    user: { id: user.id, email: user.email, name: user.name },
    role: user.role,
    color: user.color,
  };
}

export async function requireAuthContext(): Promise<AuthContext> {
  const ctx = await getAuthContext();
  if (!ctx) throw new UnauthorizedError();
  return ctx;
}

/** Build an AuthContext for a user id (used by the background runtime to act AS an agent's owner). */
export async function authContextForUser(userId: string): Promise<AuthContext> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, email: true, name: true, role: true, color: true },
  });
  if (!user) throw new UnauthorizedError(`No user ${userId}`);
  return {
    user: { id: user.id, email: user.email, name: user.name },
    role: user.role,
    color: user.color,
  };
}

// ── Capability model (design §4) ─────────────────────────────────────────────
export type Capability =
  | "read"
  | "flag"
  | "route_write"
  | "cx_systems"
  | "data_define"
  | "inject"
  | "agent_admin";

const ROLE_CAPS: Record<AppRole, Capability[]> = {
  ADMIN: ["read", "flag", "route_write", "cx_systems", "data_define", "inject", "agent_admin"],
  OPS_MANAGER: ["read", "flag", "route_write", "data_define", "agent_admin"],
  TRANSPORT_PLANNER: ["read", "flag", "route_write", "data_define", "inject"],
  // CX writes to its own systems of record (Salesforce, NetSuite, Gmail) but is
  // read-only on route management — no flag/route_write.
  CX_LEAD: ["read", "cx_systems"],
};

export function hasCapability(ctx: AuthContext, cap: Capability): boolean {
  return ROLE_CAPS[ctx.role]?.includes(cap) ?? false;
}

/** Whether a role holds a capability, independent of a request context. */
export function roleHasCapability(role: AppRole, cap: Capability): boolean {
  return ROLE_CAPS[role]?.includes(cap) ?? false;
}

export function requireCapability(ctx: AuthContext, cap: Capability): void {
  if (!hasCapability(ctx, cap)) {
    throw new ForbiddenError(
      `Role ${ctx.role} lacks the "${cap}" capability for this action.`,
    );
  }
}

export const PERSONA_COOKIE = ACTIVE_PERSONA_COOKIE;
