"use client";

import AdminConsoleShell from "@/components/connect/AdminConsoleShell";
import SystemSecurityPanel from "@/components/connect/SystemSecurityPanel";

export default function SystemSecurityPage() {
  return (
    <AdminConsoleShell
      activeSection="system"
      pageTitle="System & Security"
      nextPath="/connect/system/"
    >
      <SystemSecurityPanel />
    </AdminConsoleShell>
  );
}
