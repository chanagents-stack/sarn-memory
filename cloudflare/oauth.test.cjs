const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash, randomBytes } = require("node:crypto");
const { Miniflare, convertV4MiniflareOptions } =
  require("node:module").createRequire(require.resolve("wrangler"))(
    "miniflare",
  );
const base = "https://sarn-memory.chan-agents.workers.dev";
const resource = base + "/oauth/mcp",
  redirect_uri = "https://chatgpt.com/connector_platform_oauth_redirect";
const hash = (s) => createHash("sha256").update(s).digest("base64url");
const random = (n) => randomBytes(n).toString("base64url");
test("SARN OAuth lifecycle, scope isolation, revocation and legacy compatibility", async (t) => {
  const old = random(32),
    mf = new Miniflare(
      convertV4MiniflareOptions({
        modules: true,
        scriptPath: ".wrangler/oauth-dist/oauth.js",
        compatibilityDate: "2025-05-01",
        kvNamespaces: ["OAUTH_KV"],
        d1Databases: ["KEY_DB"],
        r2Buckets: ["WIKI_BUCKET"],
        bindings: {
          AGENT_KEYS_JSON: JSON.stringify({
            alpha: { key: old, scope: "edit" },
          }),
          RATE_MODE: "off",
        },
      }),
    );
  t.after(() => mf.dispose());
  const db = await mf.getD1Database("KEY_DB");
  await db
    .prepare(require("fs").readFileSync("cloudflare/agent-keys.sql", "utf8"))
    .run();
  const id = random(12),
    key = "sarn_v1_" + id + "." + random(32);
  await db
    .prepare(
      "INSERT INTO agent_keys(id,digest,agent,scope,created_at,created_by,expires_at) VALUES(?,?,'alpha','read',1,'test',?)",
    )
    .bind(id, hash(key), Date.now() + 600000)
    .run();
  const send = (path, opt = {}) =>
    mf.dispatchFetch(base + path, { redirect: "manual", ...opt });
  const post = (path, data, headers = {}) =>
    send(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(data),
    });
  const list = (token, path = "/oauth/mcp", extra = {}) =>
    post(
      path,
      { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
      {
        Accept: "application/json, text/event-stream",
        ...(token ? { Authorization: "Bearer " + token } : {}),
        ...extra,
      },
    );
  const check = async (r, status = 200) => {
    if (r.status !== status)
      assert.fail(
        r.status + " expected " + status + " " + (await r.text()).slice(0, 180),
      );
    return r;
  };
  const plain = base.replace("https:", "http:");
  await check(await mf.dispatchFetch(plain + "/", {redirect:"manual"}),308);
  await check(await mf.dispatchFetch(plain + "/api/wiki/index", {redirect:"manual"}),400);
  for (const target of ["/api/wiki/index","/api/auth/me","/api/graph"]) {
    const denied=await check(await send(target),401);
    assert.match(denied.headers.get("cache-control"),/no-store/);
    assert.equal(denied.headers.get("strict-transport-security"),"max-age=31536000; includeSubDomains");
    assert.match(denied.headers.get("permissions-policy"),/camera=/);
    assert.match(denied.headers.get("content-security-policy"),/default-src 'none'/);
  }
  const unauth = await check(await list(), 401);
  assert.match(unauth.headers.get("WWW-Authenticate"), /resource_metadata/);
  assert.equal(
    (
      await (
        await send("/.well-known/oauth-protected-resource/oauth/mcp")
      ).json()
    ).resource,
    resource,
  );
  assert.equal(
    (await (await send("/.well-known/oauth-authorization-server")).json())
      .issuer,
    base,
  );
  const register = (uri) =>
    post("/oauth/register", {
      redirect_uris: [uri],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      client_name: "ChatGPT",
    });
  await check(await register("https://example.org/callback"), 400);
  const { client_id } = await (
    await check(await register(redirect_uri), 201)
  ).json();
  const code_verifier = random(32);
  const params = {
    client_id,
    redirect_uri,
    resource,
    state: random(16),
    scope: "sarn.agent offline_access",
    response_type: "code",
    code_challenge_method: "S256",
    code_challenge: hash(code_verifier),
  };
  const path = "/oauth/authorize?" + new URLSearchParams(params);
  await check(await send(path.replace("S256", "plain")), 400);
  const form = await check(await send(path));
  assert.equal(form.headers.get("referrer-policy"), "origin");
  const cookie = form.headers.get("set-cookie").split(";")[0],
    nonce = (await form.text()).match(/name="nonce" value="([^"]+)"/)[1];
  const grant = (fields = {}, origin = base) =>
    send(path, {
      method: "POST",
      headers: {
        origin,
        cookie,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        key,
        nonce,
        permission: "read",
        decision: "allow",
        ...fields,
      }).toString(),
    });
  await check(await grant({}, "null"), 403);
  await check(await grant({}, "https://example.org"), 403);
  await check(await grant({ nonce: "wrong" }), 403);
  await check(await grant({ permission: "edit" }), 403);
  await check(await grant({ key: random(32) }), 401);
  assert.match(
    (await check(await grant({ decision: "deny" }), 303)).headers.get(
      "location",
    ),
    /access_denied/,
  );
  const exchange = async (fields) => {
    const location = new URL(
      (await check(await grant(fields), 303)).headers.get("location"),
    );
    assert.equal(location.searchParams.get("state"), params.state);
    assert(!location.href.includes(key));
    return location.searchParams.get("code");
  };
  const token = (data) =>
    send("/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id, resource, ...data }).toString(),
    });
  const redeem = (code) =>
    token({
      grant_type: "authorization_code",
      code,
      redirect_uri,
      code_verifier,
    });
  await check(await send(path.replace(encodeURIComponent(resource), encodeURIComponent("https://example.org/mcp"))),400);
  await check(await list("foreign-issuer-token"),401);
  const badCode = await exchange({});
  assert(
    (
      await token({
        grant_type: "authorization_code",
        code: badCode,
        redirect_uri,
        code_verifier: random(32),
      })
    ).status >= 400,
  );
  const wrongTarget = await exchange({});
  assert((await token({grant_type:"authorization_code",code:wrongTarget,redirect_uri,code_verifier,resource:base+"/api/mcp"})).status >= 400);
  const code = await exchange({});
  const tokens = await (await check(await redeem(code))).json();
  assert(
    tokens.refresh_token &&
      tokens.access_token &&
      !JSON.stringify(tokens).includes(key),
  );
  const output = await (await check(await list(tokens.access_token))).text();
  assert.match(output, /wiki_index/);
  assert.doesNotMatch(output, /wiki_write|memory_ingest/);
  const wiki = await mf.getR2Bucket("WIKI_BUCKET");
  await wiki.put("wiki/AGENTS.md", "test protocol");
  const call = async (name, args) => (await check(await post("/oauth/mcp",
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name, arguments: args } },
    { Accept: "application/json, text/event-stream", Authorization: "Bearer " + tokens.access_token }
  ))).text();
  assert.match(await call("wiki_read", {path:"AGENTS.md"}), /test protocol/);
  assert.match(await call("wiki_write", {path:"blocked.md",content:"test"}), /scope_forbidden|isError.*true|not found/i);
  assert.equal(await wiki.get("wiki/blocked.md"), null);
  await check(
    await list(tokens.access_token, "/oauth/mcp", {
      Cookie: "sarn_session=test",
    }),
    400,
  );
  await check(await list(key), 401);
  await db.prepare("UPDATE agent_keys SET scope='edit'").run();
  await check(await list(tokens.access_token), 401);
  await db.prepare("UPDATE agent_keys SET scope='read'").run();
  const refreshed = await (
    await check(
      await token({
        grant_type: "refresh_token",
        refresh_token: tokens.refresh_token,
      }),
    )
  ).json();
  await check(await list(refreshed.access_token));
  await check(await list(key, "/api/mcp"));
  await db.prepare("UPDATE agent_keys SET revoked_at=2").run();
  await check(await list(refreshed.access_token), 401);
  await check(await token({grant_type:"refresh_token",refresh_token:refreshed.refresh_token}), 400);
  await check(await list(key, "/api/mcp"), 401);
  await check(await grant({ key: old, agent: "alpha", permission: "edit" }), 400);
  await check(await list(old, "/api/mcp", { "X-Sarn-Agent-Id": "alpha" }));
  assert((await redeem(code)).status >= 400);
  for (const permission of ["edit","ingest"]) {
    await db.prepare("UPDATE agent_keys SET scope=?,revoked_at=NULL").bind(permission).run();
    await check(await grant({permission}),403);
    await check(await grant({permission:"read"}),403);
  }
  await db.prepare("UPDATE agent_keys SET scope='read',expires_at=1").run();
  await check(await grant(),401);
});
