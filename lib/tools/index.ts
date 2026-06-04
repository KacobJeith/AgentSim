import "server-only";
import type { ToolDefinition } from "./types";
import { routeTools } from "./route_tools";
import { notificationTools } from "./notification_tools";
import { dataTools } from "./data_tools";
import { agentTools } from "./agent_tools";

export const TOOLS: Record<string, ToolDefinition> = {
  ...routeTools,
  ...notificationTools,
  ...dataTools,
  ...agentTools,
} as Record<string, ToolDefinition>;

export function getTool(name: string): ToolDefinition | undefined {
  return TOOLS[name];
}

export function toolDeclarations() {
  return Object.values(TOOLS).map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.parametersJsonSchema,
  }));
}
