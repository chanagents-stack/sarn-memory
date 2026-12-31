"use client";

import AdminConsoleShell from "@/components/connect/AdminConsoleShell";
import EmbeddingPanel from "@/components/connect/EmbeddingPanel";

export default function EmbeddingPage() {
  return (
    <AdminConsoleShell
      activeSection="index"
      pageTitle="โมเดล Embedding"
      breadcrumbTrail={[
        { label: "Search & Index", href: "/connect/index/" },
        { label: "โมเดล Embedding" },
      ]}
      nextPath="/connect/embedding/"
    >
      <EmbeddingPanel />
    </AdminConsoleShell>
  );
}
