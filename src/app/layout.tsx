import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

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
    <html lang="en" className="h-full">
      <body className="min-h-full bg-background text-foreground">{children}</body>
    </html>
  );
}
