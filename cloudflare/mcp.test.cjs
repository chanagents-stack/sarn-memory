const { test } = require("node:test");
const assert = require("node:assert/strict");
const worker = require("../.wrangler/rate-test/worker.js").default;
const { sha256Base64Url } = require("../.wrangler/rate-test/security/crypto-totp.js");

const origin = "https://local.test";
const endpoint = "/api/mcp";
const agent = {
  Authorization: "Bearer "+"a".repeat(40),
  "X-Sarn-Agent-Id": "alpha",
  Accept: "application/json, text/event-stream",
  "Content-Type": "application/json",
};

function fixture() {
  const calls = [];
  const env = {
    RATE_MODE: "off",
    AGENT_KEYS_JSON: JSON.stringify({alpha:{key:"a".repeat(40),scope:"edit"}}),
    WIKI_BUCKET: {
      async get(key) {
        calls.push(["get", key]);
        if (key === "wiki/notes/test.md") {
          return { etag: "current", text: async () => "hello" };
        }
        return null;
      },
      async put(key, value, options) {
        if (key === "wiki/new.md") assert.equal(options.onlyIf.etagDoesNotMatch,"*");
        if (key === "wiki/notes/test.md" && options.onlyIf.etagMatches !== "current") return null;
        calls.push(["put", key]);
        return { etag: "saved" };
      },
    },
  };
  const send = (body, headers = agent, method = "POST") =>
    worker.fetch(new Request(origin + endpoint, {
      method,
      headers,
      body: method === "POST" ? JSON.stringify(body) : undefined,
    }), env, { waitUntil() {} });
  return { env, calls, send };
}

async function rpc(send, method, params = {}, headers = agent) {
  const response = await send({ jsonrpc: "2.0", id: 1, method, params }, headers);
  return { response, body: response.headers.get("content-type")?.startsWith("text/event-stream") ? JSON.parse((await response.text()).split("\n").find(line => line.startsWith("data:")).slice(5).trim()) : await response.json() };
}

test("MCP handshake, ping and batch protocol responses", async () => {
  const { send } = fixture();
  const initialize = await rpc(send, "initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1.0.0" } });
  assert.equal(initialize.response.status, 200);
  assert.equal(initialize.body.result.protocolVersion, "2025-03-26");
  assert.equal(initialize.body.result.capabilities.tools.listChanged, true);

  const ping = await rpc(send, "ping");
  assert.deepEqual(ping.body.result, {});

  const notification = await send({
    jsonrpc: "2.0",
    method: "notifications/initialized",
  });
  assert.equal(notification.status, 202);

  const batch = await send([
    { jsonrpc: "2.0", id: "init", method: "ping" },
    { jsonrpc: "2.0", id: "ping", method: "ping" },
  ]);
  assert.equal(batch.status, 200);
  const batchBody = batch.headers.get("content-type")?.startsWith("text/event-stream") ? (await batch.text()).split("\n").filter(line => line.startsWith("data:")).map(line => JSON.parse(line.slice(5).trim())).flat() : await batch.json();
  assert.deepEqual(batchBody.map((item) => item.id), ["init", "ping"]);
});

test("MCP transport rejects invalid Accept and Content-Type", async () => {
  const { send } = fixture();
  const body = { jsonrpc: "2.0", id: 1, method: "ping" };
  const missingAccept = await send(body, { "Content-Type": "application/json" });
  assert.equal(missingAccept.status, 406);
  const wrongType = await send(body, { Accept: "application/json, text/event-stream", "Content-Type": "text/plain" });
  assert.equal(wrongType.status, 415);
});

test("tools list and calls preserve existing authentication", async () => {
  const { send, calls } = fixture();
  const unauthorized = await rpc(send, "tools/list", {}, {
    Accept: agent.Accept,
    "Content-Type": agent["Content-Type"],
  });
  assert.equal(unauthorized.response.status, 401);
  assert.equal(unauthorized.body.error.code, -32001);
  assert.deepEqual(calls, []);

  const list = await rpc(send, "tools/list");
  assert.equal(list.response.status, 200);
  assert.deepEqual(list.body.result.tools.map(tool=>tool.name).sort(),["wiki_index","wiki_read","wiki_write"]);

  const read = await rpc(send, "tools/call", {
    name: "wiki_read",
    arguments: { path: "notes/test.md" },
  });
  assert.equal(read.response.status, 200);
  assert.equal(read.body.result.isError, undefined);
  assert.deepEqual(JSON.parse(read.body.result.content[0].text), {
    key: "wiki/notes/test.md",
    etag: "current",
    content: "hello",
  });
  assert.deepEqual(calls, [["get", "wiki/notes/test.md"]]);
});

test("MCP operations reuse API validation and optimistic locking", async () => {
  const { send, calls } = fixture();
  const invalid = await rpc(send, "tools/call", {
    name: "wiki_read",
    arguments: { path: "inbox%2Fbeta.md" },
  });
  assert.equal(invalid.body.result.isError, true);
  assert.match(invalid.body.result.content[0].text, /invalid_path/);

  const missing = await rpc(send, "tools/call", {name:"wiki_write",arguments:{path:"new.md",content:"fixture"}});
  assert.match(missing.body.result.content[0].text,/precondition_required/);
  const created = await rpc(send, "tools/call", {name:"wiki_write",arguments:{path:"new.md",content:"fixture",if_none_match:"*"}});
  assert.equal(created.body.result.isError,undefined);
  const stale = await rpc(send, "tools/call", {
    name: "wiki_write",
    arguments: { path: "notes/test.md", content: "updated", if_match: "stale" },
  });
  assert.equal(stale.body.result.isError, true);
  assert.match(stale.body.result.content[0].text, /conflict/);

  const write = await rpc(send, "tools/call", {
    name: "wiki_write",
    arguments: { path: "notes/test.md", content: "updated", if_match: "current" },
  });
  assert.equal(write.body.result.isError, undefined);
  assert.match(write.body.result.content[0].text, /"etag":"saved"/);
  assert.ok(calls.some(([kind, key]) => kind === "put" && key === "wiki/notes/test.md"));
});

test("managed key scopes remain enforced by MCP tool calls", async () => {
  const { env, send, calls } = fixture();
  const token = "sarn_v1_" + "A".repeat(16) + "." + "B".repeat(43);
  env.KEY_DB = {
    prepare() {
      let values;
      return {
        bind(...args) { values = args; return this; },
        async first() {
          assert.deepEqual(values, ["A".repeat(16), await sha256Base64Url(token)]);
          return {
            agent: "alpha",
            scope: "read",
            last_used: Date.now(),
            expires_at: Date.now() + 60000,
            revoked_at: null,
          };
        },
      };
    },
  };
  const headers = {
    Authorization: "Bearer " + token,
    "X-Sarn-Agent-Id": "alpha",
    Accept: agent.Accept,
    "Content-Type": agent["Content-Type"],
  };
  const list = await rpc(send, "tools/list", {}, headers);
  assert.deepEqual(list.body.result.tools.map(tool=>tool.name).sort(), ["wiki_index","wiki_read"]);
  const response = await rpc(send, "tools/call", {
    name: "wiki_write",
    arguments: { path: "notes/test.md", content: "blocked" },
  }, headers);
  assert.equal(response.body.result.isError, true);
  assert.match(response.body.result.content[0].text, /scope_forbidden/);
  assert.deepEqual(calls, []);
});
test("MCP current protocol serves tools", async () => {
  const { send } = fixture();
  const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" }, "io.modelcontextprotocol/clientCapabilities": {} };
  const headers = { ...agent, "MCP-Protocol-Version": "2026-07-28" };
  const discovery = await rpc(send, "server/discover", { _meta: meta }, { ...headers, "Mcp-Method": "server/discover" });
  assert.equal(discovery.response.status, 200, JSON.stringify(discovery.body));
  assert.ok(discovery.body.result.supportedVersions.includes("2026-07-28"));
  const listing = await rpc(send, "tools/list", { _meta: meta }, { ...headers, "Mcp-Method": "tools/list" });
  assert.equal(listing.response.status, 200);
  assert.ok(listing.body.result.tools.some((tool) => tool.name === "wiki_read"));
  const result = await rpc(send, "tools/call", { _meta: meta, name: "wiki_read", arguments: { path: "notes/test.md" } }, { ...headers, "Mcp-Method": "tools/call", "Mcp-Name": "wiki_read" });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  assert.match(result.body.result.content[0].text, /hello/);
});

test("MCP preflight permits current protocol headers", async () => { const { send } = fixture(); const response = await send(null, { Origin: origin, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "MCP-Protocol-Version, Mcp-Method, Mcp-Name" }, "OPTIONS"); assert.ok(response.ok); assert.equal(response.headers.get("access-control-allow-origin"), origin); const allowed = response.headers.get("access-control-allow-headers").toLowerCase().split(",").map((h) => h.trim()); for (const header of ["mcp-protocol-version", "mcp-method", "mcp-name"]) assert.ok(allowed.includes(header), header); });

test("MCP refuses browser credentials and denies tools without bearer", async () => {
  const { send, calls } = fixture();
  const params = {name:"wiki_read",arguments:{path:"notes/test.md"}};
  const noAuth = {Accept:agent.Accept,"Content-Type":"application/json"};
  const response = await rpc(send,"tools/call",params,noAuth);
  assert.equal(response.body.result.isError,true);
  const mixed=await send({jsonrpc:"2.0",id:7,method:"tools/call",params},{...agent,Origin:origin,Cookie:"sarn_session=dummy"});
  assert.equal(mixed.status,401);
  assert.deepEqual(calls,[]);
});

test("MCP body limit: 64 KiB anonymous, 2 MiB authenticated Thai UTF-8, pre-body auth & rate-limit enforcement", async () => {
  const { env, calls, send } = fixture();
  let savedContent = null;
  const origPut = env.WIKI_BUCKET.put;
  env.WIKI_BUCKET.put = async (key, value, options) => {
    if (key === "wiki/new.md") savedContent = value;
    return origPut(key, value, options);
  };

  // 1. Anonymous request > 64 KiB -> 413 Request too large
  const anonOver64k = await send(
    { jsonrpc: "2.0", id: 1, method: "ping", params: { pad: "x".repeat(65 * 1024) } },
    { Accept: agent.Accept, "Content-Type": "application/json" },
  );
  assert.equal(anonOver64k.status, 413);

  // 2. Fake Bearer key with > 64 KiB stream -> 401 BEFORE reading body stream!
  let fakeBodyRead = false;
  const fakeReq = new Request(origin + endpoint, {
    method: "POST",
    duplex: "half",
    headers: { ...agent, Authorization: "Bearer " + "z".repeat(40) },
    body: new ReadableStream(
      {
        pull(controller) {
          fakeBodyRead = true;
          controller.enqueue(new TextEncoder().encode(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping", params: { pad: "x".repeat(100 * 1024) } })));
          controller.close();
        },
      },
      { highWaterMark: 0 },
    ),
  });
  const fakeRes = await worker.fetch(fakeReq, env, { waitUntil() {} });
  assert.equal(fakeRes.status, 401);
  assert.equal(fakeReq.bodyUsed, false, "Fake key request body must not be consumed");
  assert.equal(fakeBodyRead, false, "Fake key must be rejected before reading large body");

  // 3. Expired managed sarn_v1_ key with > 64 KiB stream -> 401 BEFORE reading body stream!
  const expiredToken = "sarn_v1_" + "E".repeat(16) + "." + "e".repeat(43);
  env.KEY_DB = {
    prepare() {
      return {
        bind() { return this; },
        async first() {
          return {
            agent: "expired-bot",
            scope: "edit",
            last_used: Date.now() - 120000,
            expires_at: Date.now() - 60000,
            revoked_at: null,
          };
        },
      };
    },
  };
  let expiredBodyRead = false;
  const expiredReq = new Request(origin + endpoint, {
    method: "POST",
    duplex: "half",
    headers: { ...agent, Authorization: "Bearer " + expiredToken },
    body: new ReadableStream(
      {
        pull(controller) {
          expiredBodyRead = true;
          controller.enqueue(new TextEncoder().encode("{}"));
          controller.close();
        },
      },
      { highWaterMark: 0 },
    ),
  });
  const expiredRes = await worker.fetch(expiredReq, env, { waitUntil() {} });
  assert.equal(expiredRes.status, 401);
  assert.equal(expiredReq.bodyUsed, false, "Expired key request body must not be consumed");
  assert.equal(expiredBodyRead, false, "Expired key must be rejected before reading large body");

  // 4. Rate-limited authenticated agent with > 64 KiB stream -> 429 BEFORE reading body stream!
  env.ACTOR_MODE = "enforce";
  env.ACTOR_WRITE = { limit: async () => ({ success: false }) };
  env.ACTOR_READ = { limit: async () => ({ success: true }) };
  let limitedBodyRead = false;
  const limitedReq = new Request(origin + endpoint, {
    method: "POST",
    duplex: "half",
    headers: { ...agent, "Content-Length": String(100 * 1024) },
    body: new ReadableStream(
      {
        pull(controller) {
          limitedBodyRead = true;
          controller.enqueue(new TextEncoder().encode("{}"));
          controller.close();
        },
      },
      { highWaterMark: 0 },
    ),
  });
  const limitedRes = await worker.fetch(limitedReq, env, { waitUntil() {} });
  assert.equal(limitedRes.status, 429);
  assert.equal(limitedReq.bodyUsed, false, "Rate-limited request body must not be consumed");
  assert.equal(limitedBodyRead, false, "Rate-limited actor must be rejected before reading large body");
  env.ACTOR_MODE = "off";

  // 5. Authenticated REST MCP with large UTF-8 Thai Markdown (> 64 KiB, < 2 MiB) -> 200 OK
  const thaiParagraph = "บันทึกความจำภาษาไทยขนาดใหญ่สำหรับทดสอบการเขียนผ่าน MCP โดยไม่ตัดคำและคงรหัส UTF-8 ครบถ้วน\n";
  const thaiDoc = "# บันทึกภาษาไทยขนาดใหญ่\n\n" + thaiParagraph.repeat(500);
  const thaiBytes = new TextEncoder().encode(thaiDoc).byteLength;
  assert.ok(thaiBytes > 100 * 1024 && thaiBytes < 2 * 1024 * 1024, `expected 100 KiB..2 MiB, got ${thaiBytes}`);

  const thaiWrite = await rpc(send, "tools/call", {
    name: "wiki_write",
    arguments: { path: "new.md", content: thaiDoc, if_none_match: "*" },
  });
  assert.equal(thaiWrite.response.status, 200);
  assert.equal(thaiWrite.body.result.isError, undefined);
  assert.equal(savedContent, thaiDoc);

  // 6. Authenticated REST MCP > 2 MiB -> 413 Request too large
  const over2MiB = await send({
    jsonrpc: "2.0",
    id: 99,
    method: "tools/call",
    params: { name: "wiki_write", arguments: { path: "new.md", content: "ก".repeat(750_000), if_none_match: "*" } },
  });
  assert.equal(over2MiB.status, 413);
  assert.ok(calls.some(([kind, key]) => kind === "put" && key === "wiki/new.md"));
});
