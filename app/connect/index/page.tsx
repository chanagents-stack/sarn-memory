"use client";

import { useEffect, useState } from "react";
import Icon from "@/components/Icon";
import AdminConsoleShell from "@/components/connect/AdminConsoleShell";
import EmbeddingPanel from "@/components/connect/EmbeddingPanel";
import IndexStatusPanel from "@/components/connect/IndexStatusPanel";
import IndexJobsPanel from "@/components/connect/IndexJobsPanel";
import { formatThaiDateTime, type ConsoleStatus } from "@/components/connect/console-types";
import s from "@/components/connect/IndexControlPlane.module.css";

type TabId = "overview" | "embedding" | "auto" | "jobs";

const TABS: ReadonlyArray<{ id: TabId; label: string }> = [
  { id: "overview", label: "ภาพรวม (Overview)" },
  { id: "embedding", label: "โมเดล Embedding" },
  { id: "auto", label: "Auto Index" },
  { id: "jobs", label: "Manual Index & งาน" },
];

function SearchIndexBody() {
  const [tab, setTab] = useState<TabId>("overview");
  const [status, setStatus] = useState<ConsoleStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    const raw = new URLSearchParams(window.location.search).get("tab");
    if (raw === "overview" || raw === "embedding" || raw === "auto" || raw === "jobs") {
      setTab(raw);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    void fetch("/api/admin/console/status", {
      cache: "no-store",
      credentials: "same-origin",
      signal: controller.signal,
    })
      .then(async res => {
        if (controller.signal.aborted) return;
        if (!res.ok) {
          const data = await res.json().catch(() => ({} as { error?: string }));
          throw new Error(data.error || `http_${res.status}`);
        }
        const data = (await res.json()) as ConsoleStatus;
        if (controller.signal.aborted) return;
        setStatus(data);
      })
      .catch(err => {
        if (!controller.signal.aborted) {
          const code = err instanceof Error ? err.message : "network_error";
          setError(`โหลดสถานะ Search & Index ไม่สำเร็จ (${code})`);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [reloadTick]);

  function selectTab(next: TabId) {
    setTab(next);
    const url = new URL(window.location.href);
    if (next === "overview") url.searchParams.delete("tab");
    else url.searchParams.set("tab", next);
    window.history.replaceState(null, "", url.toString());
  }

  return (
    <section aria-labelledby="index-control-title">
      <div className={s.head}>
        <div>
          <h1 id="index-control-title">Search &amp; Index</h1>
          <p className={s.sub}>
            ศูนย์ควบคุม Catalog, โมเดล Embedding, Auto Index และรายการงาน (ตรวจล่าสุด: {formatThaiDateTime(status?.checked_at)})
          </p>
        </div>
        <button
          type="button"
          className={s.btn}
          disabled={loading}
          onClick={() => setReloadTick(t => t + 1)}
        >
          <Icon name="refresh" size={14} />
          <span>{loading ? "กำลังตรวจ…" : "รีเฟรชสถานะ"}</span>
        </button>
      </div>

      <div className={s.tablist} role="tablist" aria-label="แท็บ Search & Index">
        {TABS.map(item => {
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              id={`tab-${item.id}`}
              aria-selected={active}
              aria-controls={`panel-${item.id}`}
              className={`${s.tab} ${active ? s.tabActive : ""}`}
              onClick={() => selectTab(item.id)}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      {error && (tab === "overview" || tab === "auto") && (
        <div role="alert" className={s.alert}>{error}</div>
      )}

      <div id={`panel-${tab}`} role="tabpanel" aria-labelledby={`tab-${tab}`}>
        {tab === "overview" && (
          <IndexStatusPanel
            mode="overview"
            status={status}
            loading={loading}
            onOpenEmbeddingTab={() => selectTab("embedding")}
          />
        )}
        {tab === "embedding" && <EmbeddingPanel embedded />}
        {tab === "auto" && (
          <IndexStatusPanel
            mode="auto"
            status={status}
            loading={loading}
            onRefreshStatus={() => setReloadTick(t => t + 1)}
          />
        )}
        {tab === "jobs" && <IndexJobsPanel />}
      </div>
    </section>
  );
}

export default function SearchIndexPage() {
  return (
    <AdminConsoleShell
      activeSection="index"
      pageTitle="Search & Index"
      nextPath="/connect/index/"
    >
      <SearchIndexBody />
    </AdminConsoleShell>
  );
}
