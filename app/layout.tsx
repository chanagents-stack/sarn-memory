import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import SiteHeader from "@/components/SiteHeader";
import SiteFooter from "@/components/SiteFooter";

export const metadata: Metadata = {
  title: {
    default: "SARN — ความจำของ agent ข้ามทุกเซสชัน",
    template: "%s · SARN",
  },
  description:
    "SARN คือ LLM Wiki สำหรับให้ agent อ่านและเขียนความจำเป็น Markdown เก็บบน Cloudflare R2 และเปิดดูผ่านเว็บกับ Obsidian",
  icons: {
    icon: "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='18' fill='%23181b15'/%3E%3Cg fill='none' stroke='%23ffd9c8' stroke-width='4.4' stroke-linecap='round'%3E%3Cpath d='M12 22c8-8 14 8 20 0s12-8 20 0'/%3E%3Cpath d='M12 32c8-8 14 8 20 0s12-8 20 0'/%3E%3Cpath d='M12 42c8-8 14 8 20 0s12-8 20 0'/%3E%3C/g%3E%3C/svg%3E",
  },
  applicationName: "SARN",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="th">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Anuphan:wght@300;400;500;600;700&family=JetBrains+Mono:wght@400;500;600&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>
        <SiteHeader />
        {children}
        <SiteFooter />
      </body>
    </html>
  );
}
