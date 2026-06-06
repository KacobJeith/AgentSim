import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Agent Builder",
  description: "Describe an agent in plain language; review the plan, test it, and deploy it into the live fleet.",
};

// The builder is a self-contained editorial-themed app served as static assets
// from /public/agent-builder. We host it in a full-viewport iframe so its light
// theme stays fully isolated from the sim's pixel-art global styles. It talks to
// the same origin's /api/builder/* endpoints to draft plans and deploy agents.
export default function BuilderPage() {
  return (
    <iframe
      src="/agent-builder/index.html"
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
