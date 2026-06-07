import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Agent Builder",
  description: "Describe an agent in plain language; review the plan, test it, and deploy it into the live fleet.",
};

// The builder is a self-contained editorial-themed app served as static assets
// from /public/agent-builder. We host it in a full-viewport iframe so its light
// theme stays fully isolated from the sim's pixel-art global styles. It talks to
// the same origin's /api/builder/* endpoints to draft plans and deploy agents.
// An optional ?agent=<id> is forwarded into the iframe so the builder can
// re-open that deployed agent for editing.
export default async function BuilderPage({ searchParams }: { searchParams: Promise<{ agent?: string }> }) {
  const { agent } = await searchParams;
  const src = agent ? `/agent-builder/index.html?agent=${encodeURIComponent(agent)}` : "/agent-builder/index.html";
  return (
    <iframe
      src={src}
      title="Agent Builder"
      style={{
        position: "fixed",
        inset: 0,
        width: "100vw",
        height: "100vh",
        border: "none",
      }}
    />
  );
}
