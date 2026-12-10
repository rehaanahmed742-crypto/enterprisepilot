import type { Metadata } from "next";
import { IBM_Plex_Mono, IBM_Plex_Sans } from "next/font/google";
import type { ReactNode } from "react";
import "./globals.css";

const ibmPlexSans = IBM_Plex_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-ep-sans",
  display: "swap",
});

const ibmPlexMono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-ep-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "EnterprisePilot — Multi-Branch Operations Workbench",
  description:
    "Multi-Agent AI for Multi-Branch Inventory, Procurement, and Sales Intelligence.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: ReactNode;
}>) {
  return (
    <html lang="en" className={`h-full ${ibmPlexSans.variable} ${ibmPlexMono.variable}`}>
      <body className="min-h-full bg-background text-foreground">{children}</body>
    </html>
  );
}
