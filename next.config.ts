import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The agent runtime is a long-lived in-process singleton started from
  // instrumentation.ts. Keep server external packages out of the bundle.
  serverExternalPackages: ["@prisma/client", "@google/genai"],
};

export default nextConfig;
