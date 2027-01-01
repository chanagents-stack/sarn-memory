const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const React = require("react");
const {renderToStaticMarkup} = require("react-dom/server");

function loadTsx(filePath, overrides = {}) {
  const source = fs.readFileSync(filePath, "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2022,
    },
  });
  const mod = { exports: {} };
  const dir = path.dirname(filePath);
  const customRequire = name => {
    if (name in overrides) return overrides[name];
    if (name.endsWith(".css")) return new Proxy({}, { get: (_, prop) => String(prop) });
    if (name === "next/link") {
      return { default: ({ href, children, ...rest }) => React.createElement("a", { href, ...rest }, children) };
    }
    if (name.startsWith("@/")) {
      const target = path.join(process.cwd(), name.slice(2));
      for (const ext of [".tsx", ".ts", ""]) {
        if (fs.existsSync(target + ext) && fs.statSync(target + ext).isFile()) return loadTsx(target + ext, overrides);
      }
    }
    if (name.startsWith("./") || name.startsWith("../")) {
      const target = path.resolve(dir, name);
      for (const ext of [".tsx", ".ts", ""]) {
        if (fs.existsSync(target + ext) && fs.statSync(target + ext).isFile()) return loadTsx(target + ext, overrides);
      }
    }
    return require(name);
  };
  new Function("exports", "module", "require", compiled.outputText)(mod.exports, mod, customRequire);
  return mod.exports;
}

test("Markdown renderer treats HTML, handlers and untrusted URLs as text",()=>{
  const mod = loadTsx("app/wiki/MarkdownView.tsx");
  const html=renderToStaticMarkup(React.createElement(mod.default,{
    content:'<script>alert(1)</script> <img src=x onerror=alert(1)> [test](javascript:alert(1)) [[javascript:bad|<svg>]]'
  }));
  assert.match(html,/&lt;script&gt;/);
  assert.doesNotMatch(html,/<script|<img|<svg|<[^>]*(?:href|src|onerror)=/i);
});

test("AdminConsoleView enforces unauthorized, 2FA, denied and server-gated navigation states", () => {
  const { AdminConsoleView } = loadTsx("components/connect/AdminConsoleShell.tsx", {
    "@/components/Session": {
      useSession: () => ({ kind: "signed-out" }),
      sessionChanged: () => {},
      accountName: a => a.name || a.id,
    },
  });

  // Signed-out: login prompt, no sidebar, no children leaked
  const anonHtml = renderToStaticMarkup(React.createElement(AdminConsoleView, {
    activeSection: "overview",
    pageTitle: "ภาพรวมระบบ",
    nextPath: "/connect/console/",
    sessionKind: "signed-out",
    access: "loading",
  }, React.createElement("div", null, "SECRET_ADMIN_CONTENT")));
  assert.match(anonHtml, /\/api\/auth\/google\?next=%2Fconnect%2Fconsole%2F/);
  assert.doesNotMatch(anonHtml, /SECRET_ADMIN_CONTENT|admin-console-nav/);

  // Ordinary signed-in user denied by server (403): no nav, no children
  const deniedHtml = renderToStaticMarkup(React.createElement(AdminConsoleView, {
    activeSection: "overview",
    pageTitle: "ภาพรวมระบบ",
    nextPath: "/connect/console/",
    sessionKind: "signed-in",
    actorLabel: "member",
    access: "denied",
  }, React.createElement("div", null, "SECRET_ADMIN_CONTENT")));
  assert.match(deniedHtml, /ไม่มีสิทธิ์เข้าถึง/);
  assert.doesNotMatch(deniedHtml, /SECRET_ADMIN_CONTENT|admin-console-nav/);

  // Two-factor pending
  const mfaHtml = renderToStaticMarkup(React.createElement(AdminConsoleView, {
    activeSection: "keys",
    pageTitle: "Agents & API Keys",
    nextPath: "/connect/keys/",
    sessionKind: "two-factor",
    access: "loading",
  }, React.createElement("div", null, "SECRET_ADMIN_CONTENT")));
  assert.match(mfaHtml, /\/connect\/#auth/);
  assert.doesNotMatch(mfaHtml, /SECRET_ADMIN_CONTENT/);

  // Ready L6 owner with Wave A sections only (Wave C hidden until server enables)
  const adminHtml = renderToStaticMarkup(React.createElement(AdminConsoleView, {
    activeSection: "index",
    pageTitle: "Search & Index",
    nextPath: "/connect/index/",
    sessionKind: "signed-in",
    actorLabel: "chan",
    access: "ready",
    role: "owner",
    sections: { overview: true, keys: true, index: true, embedding: true, wiki_admin: false, system: false },
    drawerOpen: true,
  }, React.createElement("div", null, "CONSOLE_BODY")));
  assert.match(adminHtml, /CONSOLE_BODY/);
  assert.match(adminHtml, /L6 Owner/);
  assert.match(adminHtml, /href="\/connect\/console\/"/);
  assert.match(adminHtml, /href="\/connect\/keys\/"/);
  assert.match(adminHtml, /href="\/connect\/index\/"[^>]*aria-current="page"/);
  assert.match(adminHtml, /aria-expanded="true"/);
  assert.doesNotMatch(adminHtml, /\/connect\/wiki-admin\/|\/connect\/system\//);
});

test("IndexStatusPanel and IndexJobsView show explicit zero catalog, accepted != ready, and T3 Manual Index controls", () => {
  const { default: IndexStatusPanel } = loadTsx("components/connect/IndexStatusPanel.tsx", {
    "@/components/Session": { sessionChanged: () => {} },
  });
  const { IndexJobsView } = loadTsx("components/connect/IndexJobsPanel.tsx", {
    "@/components/Session": { sessionChanged: () => {} },
  });

  const zeroHtml = renderToStaticMarkup(React.createElement(IndexStatusPanel, {
    mode: "overview",
    status: {
      checked_at: "2027-01-01T00:00:00.000Z",
      role: "owner",
      flags: { SEARCH_CATALOG: true, AUTO_INDEX: true, SEARCH_VECTOR: true },
      bindings_status: { search_db: true, wiki_bucket: true, wiki_vectorize: true, workers_ai: false, credential_store: true },
      catalog: { available: true, complete: null, counts: { total: 0, ready: 0, pending: 0, stale: 0, partial: 0, failed: 0 }, last_reconciled_at: null, last_reconcile_started_at: null, reconcile_status: null },
      vector: { enabled: true, active_generation: null, counts: { none: 0, pending: 0, accepted: 2, ready: 0, failed: 0 } },
      outbox: { pending: 0, processing: 0, failed: 0, dlq: 0, oldest_pending_at: null },
      cron_last_run: null,
      cron_schedule: "*/15 * * * *",
      provider: { configured: false },
      provider_test: null,
    },
  }));
  assert.match(zeroHtml, /Catalog ว่าง \(0 เอกสาร\)/);
  assert.match(zeroHtml, /Accepted \(ยังไม่ยืนยันการค้นพบ\)/);
  assert.match(zeroHtml, /ยังไม่ทราบ/);

  // L5 Admin sees Rebuild disabled; preview & execute controls render cleanly
  const adminJobsHtml = renderToStaticMarkup(React.createElement(IndexJobsView, {
    role: "admin",
    operation: "catalog_scan",
    prefix: "notes/",
    maxDocuments: 50,
    maxTokens: 100000,
    preview: {
      plan_id: "plan_idx_1",
      operation: "catalog_scan",
      scope_prefix: "notes/",
      generation: null,
      expires_at: "2027-01-01T00:15:00.000Z",
      estimated_input_tokens: 1200,
      manifest_summary: { total_documents: 2, oversized_skipped: 0, sample_paths: ["notes/a.md"] },
      warnings: [],
    },
    busy: false,
    needsMfa: false,
    mfaCode: "",
    actionNotice: "",
    actionError: "",
    jobs: [],
    loading: false,
    error: "",
    statusFilter: "",
    nextCursor: null,
    selectedJob: { job_id: "job_1", status: "partial", operation: "catalog_scan", processed_count: 1, total_items: 2, failed_count: 1, estimated_tokens: 1200, sanitized_error: "index_failed" },
    selectedEvents: [],
    detailError: "",
  }));
  assert.match(adminJobsHtml, /Owner L6/);
  assert.match(adminJobsHtml, /plan_idx_1/);
  assert.match(adminJobsHtml, /ยืนยันและเข้าคิวงาน/);
  assert.match(adminJobsHtml, /รันต่อเฉพาะรายการที่ล้มเหลว/);
});

test("SystemSecurityView displays L5/L6 separation and L6 scoped operation controls", () => {
  const { SystemSecurityView } = loadTsx("components/connect/SystemSecurityPanel.tsx", {
    "@/components/Session": { sessionChanged: () => {} },
  });
  const html = renderToStaticMarkup(React.createElement(SystemSecurityView, {
    overview: {
      checked_at: "2027-01-01T00:00:00.000Z",
      role: "admin",
      auth: { mode: "dual-auth", rate_mode: "auth", mfa_enforced: true, universal_admin_bearer: false },
      bindings: { key_db: true, search_db: true, wiki_bucket: true, wiki_vectorize: true, workers_ai: false, credential_store: true },
      flags: { RBAC_V2: true },
      rbac: { current_role: "admin", owner_count: 1, admin_count: 2 },
      keys_summary: { available: true, total: 3, active: 2, revoked: 1, expired: 0, expiring_within_7d: 1, allowed_expiry_days: [7, 30, 90] },
      l6_scoped_operations: [{ id: "policy_update", label: "ปรับนโยบาย", available: true, reason: "owner_l6_2fa" }],
    },
    loading: false,
    error: "",
    activities: [],
    actLoading: false,
    actError: "",
    actionFilter: "",
    nextCursor: null,
  }));
  assert.match(html, /L5 Admin/);
  assert.match(html, /7 \/ 30 \/ 90 วัน/);
  assert.match(html, /สงวนไว้สำหรับ Owner L6/);
});

test("export contains enforced CSP and build-specific Next hashes",()=>{
  const rules=fs.readFileSync("out/_headers","utf8");
  assert.match(rules,/Content-Security-Policy: .*default-src 'self'.*script-src 'self'.*style-src .*img-src .*connect-src /);
  assert.doesNotMatch(rules,/unsafe-inline|unsafe-eval/);
  for(const p of ["/","/graph/","/login/","/connect/","/connect/console/","/connect/keys/","/connect/index/","/connect/embedding/","/connect/wiki-admin/","/connect/system/","/wiki/"]){
    assert.ok(rules.includes("\n"+p+"\n  X-Sarn-Script-Hashes: 'sha256-"),p);
  }
});
