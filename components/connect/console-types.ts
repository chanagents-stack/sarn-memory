export interface ConsoleStatus {
  checked_at: string;
  role: "owner" | "admin";
  flags: {
    SEARCH_CATALOG: boolean;
    AUTO_INDEX: boolean;
    SEARCH_VECTOR: boolean;
  };
  bindings_status: {
    search_db: boolean;
    wiki_bucket: boolean;
    wiki_vectorize: boolean;
    workers_ai: boolean;
    credential_store: boolean;
  };
  catalog: {
    available: boolean;
    complete: boolean | null;
    counts: {
      total: number;
      ready: number;
      pending: number;
      stale: number;
      partial: number;
      failed: number;
    } | null;
    last_reconciled_at: string | null;
    last_reconcile_started_at: string | null;
    reconcile_status: string | null;
  };
  vector: {
    enabled: boolean;
    active_generation: string | null;
    counts: {
      none: number;
      pending: number;
      accepted: number;
      ready: number;
      failed: number;
    } | null;
  };
  outbox: {
    pending: number;
    processing: number;
    failed: number;
    dlq: number;
    oldest_pending_at: string | null;
  } | null;
  cron_last_run: {
    started_at: string | null;
    finished_at: string | null;
    duration_ms: number | null;
    status: "running" | "succeeded" | "partial" | "failed" | "skipped";
    skip_reason: string | null;
    error_code: string | null;
    vector_embed_allowed: boolean;
    outbox: { processed: number; failed: number; dlq: number };
    reconcile: { scanned: number; indexed: number; deleted: number; completed_pass: boolean | null };
    vectors: { checked: number; promoted: number };
  } | null;
  cron_schedule: string;
  provider:
    | { configured: false }
    | {
        configured: true;
        provider: "9router" | "vercel_ai_gateway" | "workers_ai";
        model_id: string;
        dimensions: number;
        enabled: boolean;
        auto_index: boolean;
        daily_token_budget: number;
        generation: string;
        updated_at: string | null;
      };
  provider_test: null | {
    status: string;
    tested_at: string | null;
    latency_ms: number | null;
    error_code: string | null;
  };
}

export interface IndexJobSummary {
  job_id: string;
  status: string;
  mode: string;
  scope_prefix: string;
  requested_by: string;
  max_documents: number;
  max_input_tokens: number;
  generation: string | null;
  processed_count: number;
  failed_count: number;
  estimated_tokens: number;
  sanitized_error: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface IndexJobsResponse {
  jobs: IndexJobSummary[];
  next_cursor: string | null;
}

export function formatThaiDateTime(iso: string | null | undefined): string {
  if (!iso) return "ยังไม่ทราบ";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "ยังไม่ทราบ";
  try {
    return new Intl.DateTimeFormat("th-TH", {
      timeZone: "Asia/Bangkok",
      dateStyle: "medium",
      timeStyle: "medium",
    }).format(new Date(ms)) + " (TH)";
  } catch {
    return new Date(ms).toISOString();
  }
}

export const JOB_STATUS_LABELS: Record<string, string> = {
  queued: "รอคิว",
  accepted: "รับงานแล้ว",
  pending: "รอดำเนินการ",
  running: "กำลังทำงาน",
  succeeded: "สำเร็จ",
  partial: "สำเร็จบางส่วน",
  failed: "ล้มเหลว",
  cancel_requested: "กำลังยกเลิก",
  cancelled: "ยกเลิกแล้ว",
};

export const CRON_STATUS_LABELS: Record<string, string> = {
  running: "กำลังทำงาน",
  succeeded: "สำเร็จ",
  partial: "สำเร็จบางส่วน",
  failed: "ล้มเหลว",
  skipped: "ข้ามรอบ",
};

export const CRON_ERROR_HINTS: Record<string, string> = {
  outbox_failed: "ระบายคิว Outbox ไม่สำเร็จ — ตรวจสอบ SEARCH_DB และ WIKI_BUCKET",
  profile_failed: "อ่านโปรไฟล์ Embedding ไม่สำเร็จ — ตรวจสอบตาราง embedding_profiles",
  reconcile_failed: "ตรวจเทียบ Catalog กับ R2 ไม่สำเร็จ — ตรวจสอบ WIKI_BUCKET และสิทธิ์เข้าถึง",
  promote_failed: "ยืนยันสถานะเวกเตอร์ไม่สำเร็จ — ตรวจสอบ WIKI_VECTORIZE (ค้นหาคำหลักยังใช้งานได้ปกติ)",
  auto_index_disabled: "AUTO_INDEX ถูกปิดไว้ใน Worker — ระบบจะไม่อัปเดตอัตโนมัติในรอบ Cron",
  wiki_bucket_not_bound: "ยังไม่ได้ผูก WIKI_BUCKET กับ Worker",
};
