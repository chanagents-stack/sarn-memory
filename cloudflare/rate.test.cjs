const { test } = require("node:test");
const assert = require("node:assert/strict");
const worker = require("../.wrangler/rate-test/worker.js").default;
const { shouldLimit } = require("../.wrangler/rate-test/middleware/rate-observe.js");
const { signToken, verifyToken } = require("../.wrangler/rate-test/security/crypto-totp.js");

test("cookie screening accepts signed sessions and rejects malformed input", async () => {
  const payload = { exp: Date.now() + 60000, sub: "user", mfa_verified: true };
  const signed = await signToken(payload, "local");
  assert.deepEqual(await verifyToken(signed, "local"), payload);
  for (const value of ["a.b", signed + ".", "a".repeat(8193) + signed]) {
    assert.equal(await verifyToken(value, "local"), null);
  }
});

function guarded() {
  let reads = 0;
  const counters = new Map();
  const binding = max => ({ async limit({ key }) {
    const count = (counters.get(key) || 0) + 1;
    counters.set(key, count);
    return { success: count <= max };
  } });
  const env = {
    RATE_MODE: "off", BURST_MODE: "enforce", BURST_LIMITER: binding(2), WRITE_LIMITER: binding(1),
    WIKI_BUCKET: { async get() { reads++; return null; } }, AGENT_KEYS_JSON: JSON.stringify(Object.fromEntries(Array.from({length:10},(_,i)=>["agent-"+i,{key:"x".repeat(40)+i,scope:"edit"}])))
  };
  async function send(i, path = "/api/wiki/index", method = "GET", authorized = true) {
    const req = new Request("https://local.test" + path, { method, headers: {
      "CF-Connecting-IP": "192.0.2." + i, "X-Sarn-Agent-Id": "agent-" + i,
      ...(authorized && { Authorization: "Bearer "+"x".repeat(40)+i })
    } });
    return worker.fetch(req, env, { waitUntil() {} });
  }
  return { env, send, counters, reads: () => reads };
}

test("rotating IPs and agent IDs share a budget only after successful auth", async () => {
  const { send, reads, counters } = guarded();
  assert.equal((await send(1, undefined, "GET", false)).status, 401);
  assert.equal(counters.size, 0);
  for (const i of [2, 3]) assert.equal((await send(i)).status, 200);
  const before = reads();
  const limited = await send(4);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "10");
  assert.equal(limited.headers.get("cache-control"), "no-store");
  assert.equal(reads(), before);
  assert.equal(counters.get("agent:read"), 3);
  assert.equal((await send(5, "/api/wiki/page.md", "PUT")).status, 400);
  assert.equal((await send(6, "/api/wiki/page.md", "PUT")).status, 429);
});

test("public traffic cannot exhaust storage, callback or MFA budgets", async () => {
  const { send, counters } = guarded();
  for (const path of ["/api/health", "/api/auth/google"]) {
    for (const i of [1, 2]) assert.notEqual((await send(i, path)).status, 429);
    assert.equal((await send(3, path)).status, 429);
  }
  await send(4, "/api/auth/google/callback");
  await send(5, "/api/auth/2fa/verify", "POST");
  await send(6, "/api/health", "OPTIONS");
  assert.deepEqual([...counters], [["health", 3], ["login", 3]]);
  assert.equal((await send(7)).status, 200);
});

test("a guard outage or rollback preserves normal access controls", async () => {
  const { env, send, counters } = guarded();
  env.BURST_LIMITER = { limit: async () => { throw Error("private"); } };
  assert.equal((await send(1)).status, 200);
  assert.equal((await send(2, undefined, "GET", false)).status, 401);
  env.BURST_MODE = "off";
  await send(3, "/api/wiki/page.md", "PUT");
  assert.equal(counters.size, 0);
});

test("distributed burst shares a key across IPs without blocking or double counting agents", async () => {
  const tasks = [], keys = [], logs = [];
  const ctx = { waitUntil: task => tasks.push(task) };
  const env = {
    RATE_MODE: "observe",
    RATE_OBSERVER: { limit: async () => ({ success: true }) },
    AUTH_RATE_LIMITER: { limit: async () => ({ success: true }) },
    BURST_OBSERVER: { limit: async ({ key }) => ({ success: keys.push(key) === 1 }) }
  };
  const original = console.log;
  try {
    console.log = line => logs.push(JSON.parse(line));
    for (const [i, scope] of ["api", "api", "agent", "auth"].entries()) {
      const req = new Request("https://local.test", { headers: { "CF-Connecting-IP": "192.0.2." + i } });
      assert.equal(await shouldLimit(ctx, env, req, scope), false);
    }
    await Promise.all(tasks);
    assert.deepEqual(keys, ["api", "api", "auth"]);
    assert.ok(logs.some(l => l.scope === "api" && l.aggregate_over_limit === true));
  } finally {
    console.log = original;
  }
});

async function run(mode, path = "/api/wiki/index", outcome = "deny", method = "GET", ip = true, authorized = true) {
  const keys = [], tasks = [], logs = [];
  let reads = 0;
  const binding = name => outcome === "missing" ? undefined : {
    async limit({ key }) {
      keys.push([name, key]);
      if (outcome === "throw") throw Error("private-error");
      return { success: outcome === "allow" };
    }
  };
  const env = {
    RATE_MODE: mode, RATE_OBSERVER: binding("general"), AUTH_RATE_LIMITER: binding("login"),
    AGENT_KEYS_JSON: JSON.stringify({"test-agent":"x".repeat(40)}), WIKI_BUCKET: { async get() { reads++; return null; } },
    ASSETS: { fetch: async () => new Response("asset") }
  };
  const request = new Request("https://local.test" + path + "?secret=hidden", {
    method, headers: {
      ...(authorized && { Authorization: "Bearer "+"x".repeat(40) }), "X-Sarn-Agent-Id": "test-agent",
      "X-Forwarded-For": "192.0.2.9", ...(ip && { "CF-Connecting-IP": "192.0.2.1" })
    }
  });
  const { log, warn } = console;
  try {
    console.log = console.warn = (...args) => logs.push(args.join(" "));
    const response = await worker.fetch(request, env, { waitUntil: p => tasks.push(p) });
    await Promise.all(tasks);
    assert.doesNotMatch(logs.join(" "), /192\.0|test-key|test-agent|local\.test|hidden|private-error|\/api\//);
    return { response, keys, reads, logs: logs.map(line => JSON.parse(line)), tasks };
  } finally {
    Object.assign(console, { log, warn });
  }
}

for (const outcome of ["allow", "deny", "throw", "missing"]) {
  test("shadow preserves agent access on " + outcome, async () => {
    const { response, keys, logs, tasks } = await run(undefined, undefined, outcome);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).agent_id, "test-agent");
    assert.deepEqual(keys, outcome === "missing" ? [] :
      [["general", "api:192.0.2.1"], ["general", "agent:192.0.2.1"]]);
    assert.equal(tasks.length, keys.length);
    assert.equal(logs.filter(l => l.event === "traffic_baseline").length, 2);
    if (outcome === "deny") assert.ok(logs.some(l => l.would_limit && l.scope === "agent"));
    if (outcome === "throw") assert.ok(logs.some(l => l.event === "rate_shadow_error"));
  });
}

test("enforcement stops before storage", async () => {
  const { response, reads, keys } = await run("enforce");
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("retry-after"), "60");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(reads, 0);
  assert.equal(keys.length, 1);
});

test("auth-only rollout separates login and general API", async () => {
  const { response, keys } = await run("auth", "/api/auth/2fa/verify", "deny", "POST");
  assert.equal(response.status, 429);
  assert.deepEqual(keys, [["login", "auth:192.0.2.1"]]);
  assert.equal((await run("auth")).response.status, 200);
});

test("allowed requests and limiter failures continue through authentication", async () => {
  for (const outcome of ["allow", "throw", "missing"]) {
    assert.equal((await run("enforce", undefined, outcome)).response.status, 200);
  }
  assert.deepEqual((await run("enforce", undefined, "deny", "GET", false)).keys, []);
});

test("limiter outage does not bypass authentication", async () => {
  const { response, reads } = await run("enforce", undefined, "throw", "GET", true, false);
  assert.equal(response.status, 401);
  assert.equal(reads, 0);
});

test("preflight, assets and disabled mode skip counting", async () => {
  for (const result of [await run("enforce", "/api/auth/me", "deny", "OPTIONS"),
    await run("enforce", "/"), await run("off")]) {
    assert.ok(result.response.ok);
    assert.deepEqual(result.keys, []);
  }
});

test("actor quota is isolated, retries are bounded, denied traffic never hits storage",async () => {
  const {env,send,reads}=guarded();
  env.BURST_MODE="off";
  env.ACTOR_MODE="enforce";
  const ids = new Set();
  env.ACTOR_READ={limit:async ({key})=>{
    const success=!ids.has(key);
    ids.add(key);
    return {success};
  }};
  assert.equal((await send(1)).status,200);
  const start=performance.now();
  for(let i=0;i<20;i++){
    const res=await send(1);
    assert.equal(res.status,429);
    assert.equal(res.headers.get("retry-after"),"60");
  }
  console.log(JSON.stringify({fixtureRequests:20,elapsedMs:Math.round(performance.now()-start)}));
  assert.equal((await send(2)).status,200);
  assert.equal(reads(),2);
  assert.equal(ids.size,2);
  assert.doesNotMatch([...ids].join(" "),/agent-|xxxxxxxx/);
  assert.equal((await send(1,"/api/wiki/a.md","PUT")).status,429);
});
test("enforced login and admin reject missing and unavailable limiters",async()=>{
  for(const path of ["/api/auth/google","/api/admin/keys"]) for (const mode of ["throw","missing"]){
    assert.equal((await run("auth",path,mode)).response.status,429);
  }
});
