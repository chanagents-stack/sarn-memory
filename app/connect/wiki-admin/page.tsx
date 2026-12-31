"use client";

import { useState } from "react";
import AdminConsoleShell from "@/components/connect/AdminConsoleShell";
import WikiHistoryPanel from "@/components/connect/WikiHistoryPanel";
import TrashPanel from "@/components/connect/TrashPanel";
import s from "@/components/connect/IndexControlPlane.module.css";

type WikiTab = "history" | "trash";

function WikiAdminBody() {
  const [tab, setTab] = useState<WikiTab>("history");

  return (
    <section aria-labelledby="wiki-admin-title">
      <div className={s.head}>
        <div>
          <h1 id="wiki-admin-title">Wiki Management</h1>
          <p className={s.sub}>ตรวจสอบโครงสร้างไฟล์ ประวัติเวอร์ชัน และกู้คืนไฟล์จากถังขยะแบบมี ETag และ 2FA guard</p>
        </div>
      </div>

      <div className={s.tablist} role="tablist" aria-label="แท็บ Wiki Management">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "history"}
          className={`${s.tab} ${tab === "history" ? s.tabActive : ""}`}
          onClick={() => setTab("history")}
        >
          ประวัติไฟล์ &amp; โครงสร้าง
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "trash"}
          className={`${s.tab} ${tab === "trash" ? s.tabActive : ""}`}
          onClick={() => setTab("trash")}
        >
          ถังขยะ &amp; กู้คืน
        </button>
      </div>

      {tab === "history" ? <WikiHistoryPanel /> : <TrashPanel />}
    </section>
  );
}

export default function WikiAdminPage() {
  return (
    <AdminConsoleShell
      activeSection="wiki_admin"
      pageTitle="Wiki Management"
      nextPath="/connect/wiki-admin/"
    >
      <WikiAdminBody />
    </AdminConsoleShell>
  );
}
