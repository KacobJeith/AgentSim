export function roleLabel(role: string): string {
  return (
    {
      OPS_MANAGER: "Ops Manager",
      CX_LEAD: "CX Lead",
      TRANSPORT_PLANNER: "Transport Planner",
      ADMIN: "Systems Admin",
    }[role] ?? role
  );
}

export const SUGGESTIONS = [
  "Boost the slowest 10 routes by 60%",
  "Flag routes whose ETA slips past plan",
  "Notify customers when a delivery fails",
  "Every 15s, block 3 random routes",
];
