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