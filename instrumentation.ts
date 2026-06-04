// Next.js instrumentation — runs once when the server process boots.
// We start the agent runtime here (the in-process tick loop).
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { ensureRuntimeStarted } = await import("@/lib/runtime/boot");
  await ensureRuntimeStarted();
}
