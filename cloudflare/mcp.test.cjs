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
