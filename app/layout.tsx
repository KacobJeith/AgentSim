import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "SIM — Logistics Agent Bonanza",
  description: "Author background AI agents that monitor and intervene in a live delivery simulation.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Press+Start+2P&family=VT323&display=swap"
          rel="stylesheet"
        />
      </head>
      <body data-palette="midnight">{children}</body>
    </html>
  );
}
