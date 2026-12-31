const { test } = require("node:test");
const assert = require("node:assert/strict");
const { DatabaseSync } = require("node:sqlite");
const { readFileSync } = require("node:fs");
const { signToken } = require("../.wrangler/rate-test/security/crypto-totp.js");
const worker = require("../.wrangler/rate-test/worker.js").default;
const origin = "https://local.test";
const endpoint = "/api/admin/keys";
async function fixture(extra = {}) {
  const db = new DatabaseSync(":memory:");
  db.exec(require("node:fs").readFileSync(__dirname + "/auth-state.sql","utf8"));
  db.exec(readFileSync(__dirname + "/agent-keys.sql", "utf8"));
  const env = {
    ALLOWED_EMAILS: "admin@example.org", KEY_ADMIN_EMAILS: "admin@example.org",
    TOTP_ACCOUNT_EMAIL: "admin@example.org", TOTP_SECRET_BASE32: "JBSWY3DPEHPK3PXP", SESSION_SECRET: "local-test", AGENT_API_KEY: "legacy",
    RATE_MODE: "off", WIKI_BUCKET: { get: async () => null, put: async () => ({etag:"a"}) },
    KEY_DB: { prepare(sql) {
      const stmt = db.prepare(sql);
      let args = [];
      return { bind(...a) { args = a; return this; },
        first: async () => stmt.get(...args) || null,
        run: async () => ({ meta: stmt.run(...args) }),
        all: async () => ({ results: stmt.all(...args) }) };
    } }
  };
  const session = await signToken({ sub: env.ALLOWED_EMAILS, google_sub: "user", exp: Date.now()+3600000,
    iat: Date.now(), totp_at: Date.now(), mfa_verified: true, ...extra }, env.SESSION_SECRET);
  const cookie = { Cookie: "sarn_session=" + session };
  const send = (path, headers = cookie, method = "GET", data) => worker.fetch(new Request(origin + path,
    { method, headers, body: data && JSON.stringify(data) }), env, { waitUntil() {} });
  const list = () => send(endpoint);
  const { csrf } = await (await list()).json();
  const post = (data, headers = {}) => send(endpoint, { ...cookie, Origin: origin, "Content-Type": "application/json",
    "X-Sarn-CSRF": csrf, ...headers }, "POST", data);
  const use = (secret, path = "/api/auth/me", method = "GET", data, agent = "demo") =>
    send(path, { Authorization: "Bearer " + secret, "X-Sarn-Agent-Id": agent }, method, data);
  return { db, list, post, use, env, send, cookie };
}
const create = { action: "create", agent: "demo", scope: "read", days: 7 };
test("all read and edit keys can read the protocol file, no agent can write it", async () => {
  const { env, post, send, use } = await fixture();
  const agent = "Hermes-openbot";
  const path = "/api/wiki/AGENTS.md";
  const issue = async (agent, scope) => (await (await post({...create, agent, scope})).json()).secret;
  const editor = await issue(agent, "edit");
  const other = await issue("Hermes", "edit");
  const reader = await issue("reader", "read");
  const access = [];
  env.WIKI_BUCKET = {
    get: async key => { access.push(key); return {etag:"abc", text: async () => "protocol"}; },
    put: async key => { access.push("write:" + key); }
  };
  const res = await use(editor, path, "GET", undefined, agent);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).content, "protocol");
  assert.equal((await send(path, {Authorization:"Bearer " + editor})).status, 200);
  assert.equal((await use(editor, path, "PUT", {content:"overwrite"}, agent)).status, 403);
  assert.equal((await use(editor, "/api/wiki/%41GENTS.md", "PUT", {content:"overwrite"}, agent)).status, 400);
  assert.equal((await use(editor, "/api/wiki/log.md", "GET", undefined, agent)).status, 400);
  assert.equal((await use(other, path, "GET", undefined, "Hermes")).status, 200);
  assert.equal((await use(reader, path, "GET", undefined, "reader")).status, 200);
  assert.equal((await use(reader, path, "PUT", {content:"overwrite"}, "reader")).status, 403);
  assert.equal((await use(other, path, "GET", undefined, agent)).status, 401);
  assert.equal((await use(editor, path, "GET", undefined, "hermes")).status, 401);
  assert.equal((await use(await issue(agent, "ingest"), path, "GET", undefined, agent)).status, 403);
  assert.equal((await send(path, {})).status, 401);
  assert.deepEqual(access, Array(4).fill("wiki/AGENTS.md"));
});
test("MFA belongs to one account and duplicate seeds or missing factors fail closed", async () => {
  const {env, send, cookie} = await fixture();
  const {accountTotp} = require("../.wrangler/rate-test/security/auth-state.js");
  const a = env.ALLOWED_EMAILS, b = "other@example.org";
  const seed = env.TOTP_SECRET_BASE32;
  env.ALLOWED_EMAILS += ","+b;
  assert.equal(accountTotp(env,b),undefined);
  assert.equal(accountTotp(env,a),seed);
  env.TOTP_SECRETS_JSON = JSON.stringify({[a]:seed,[b]:seed.toLowerCase()+"==="});
  assert.equal(accountTotp(env,a),undefined);
  env.TOTP_SECRETS_JSON = JSON.stringify({[a]:seed,[b]:"B".repeat(32)});
  assert.notEqual(accountTotp(env,a),accountTotp(env,b));
  assert.equal((await send("/api/auth/me",cookie)).status,401);
  delete env.TOTP_SECRETS_JSON;
  delete env.TOTP_SECRET_BASE32;
  assert.equal((await send("/api/auth/me",cookie)).status,401);
});
test("logout revokes the session family across tabs and isolates including step-up cookies", async () => {
  const {env,send,cookie} = await fixture({totp_at:Date.now()-910000});
  const { generateTotp } = require("../.wrangler/rate-test/security/crypto-totp.js");
  const updated = await send("/api/auth/2fa/verify",{...cookie,Origin:origin,"X-Sarn-Step-Up":"keys"},
    "POST",{code:await generateTotp(env.TOTP_SECRET_BASE32)});
  assert.equal(updated.status,200);
  const upgraded = {Cookie:updated.headers.get("set-cookie").split(";")[0]};
  assert.equal((await send("/api/auth/logout",{...upgraded,Origin:origin},"POST")).status,200);
  env.KEY_DB = {...env.KEY_DB};
  for (const h of [cookie, upgraded]) {
    for (const p of ["/api/auth/me",endpoint,"/api/graph","/api/wiki/index"]) {
      assert.equal((await send(p,h)).status,401);
    }
  }
});
test("D1 enforces one MFA budget across sessions and consumes a code only once", async () => {
  const {env,send} = await fixture();
  const { generateTotp } = require("../.wrangler/rate-test/security/crypto-totp.js");
  const { factorId, reserveAttempt } = require("../.wrangler/rate-test/security/auth-state.js");
  const seed = env.TOTP_SECRET_BASE32;
  const pending = async sid => ({Origin:origin,Cookie:"sarn_session="+await signToken({
    sid, google_sub:"user", sub:env.ALLOWED_EMAILS, iat:Date.now(), exp:Date.now()+600000,
    mfa_verified:false, factor:await factorId(seed,env)
  },env.SESSION_SECRET)});
  const verify = (headers,code)=>send("/api/auth/2fa/verify",headers,"POST",{code});
  const h1 = await pending("first"), h2 = await pending("second");
  const valid = await generateTotp(seed);
  const result = await Promise.all([verify(h1,valid),verify(h2,valid)]);
  assert.deepEqual(result.map(r=>r.status).sort(),[200,401]);
  const passed = result.find(r=>r.ok);
  const full = {Cookie:passed.headers.get("set-cookie").split(";")[0]};
  assert.equal((await send("/api/auth/me",full)).status,200);
  assert.equal((await send("/api/auth/me",result[0].ok?h1:h2)).status,401);
  const a = await pending("third"), b = await pending("fourth");
  for (let i=0;i<8;i++) {
    env.KEY_DB = {...env.KEY_DB};
    assert.equal((await verify(i%2?a:b,"bad")).status,400);
  }
  assert.equal((await verify(b,valid)).status,429);
  assert.equal((await reserveAttempt(env,"other@example.org",Date.now())).attempts,1);
  assert.equal((await reserveAttempt(env,env.ALLOWED_EMAILS,Date.now()+301000)).attempts,1);
});
test("step-up verifies the code without extending the Google session", async () => {
  const exp = Date.now()+1200000;
  const { cookie, env, send } = await fixture({totp_at:Date.now()-910000, exp});
  const { generateTotp } = require("../.wrangler/rate-test/security/crypto-totp.js");
  const headers = {...cookie,Origin:origin,"X-Sarn-Step-Up":"keys","Content-Type":"application/json"};
  const check = code => send("/api/auth/2fa/verify",headers,"POST",{code});
  assert.equal((await send("/api/auth/2fa/verify",{...headers,Origin:"https://other.test"},"POST",{code:"123456"})).status,403);
  assert.equal((await check("bad")).ok,false);
  const response = await check(await generateTotp(env.TOTP_SECRET_BASE32));
  assert.equal(response.status,200);
  const Cookie = response.headers.get("Set-Cookie").split(";")[0];
  const me = await (await send("/api/auth/me",{Cookie})).json();
  assert.equal(me.expiresAt,exp);
  const data = await (await send(endpoint,{Cookie})).json();
  assert.ok(data.writeUntil > Date.now());
  assert.equal((await send(endpoint,{...headers,Cookie,"X-Sarn-CSRF":data.csrf},"POST",create)).ok,true);
});
test("admin restricts sessions, agents, origins and CSRF", async () => {
  const { list, post, use, send, env } = await fixture();
  assert.equal((await list()).status, 200);
  assert.equal((await send(endpoint, {})).status, 401);
  assert.equal((await use("legacy", endpoint)).status, 401);
  assert.equal((await post(create, { Origin: "https://other.test" })).status, 403);
  assert.equal((await post(create, { "X-Sarn-CSRF": "" })).status, 403);
  env.KEY_ADMIN_EMAILS = "";
  assert.equal((await list()).status, 403);
  for (const change of [{totp_at: 0}, {mfa_verified: false}, {exp: Date.now()-1000}]) {
    assert.equal((await (await fixture(change)).list()).status, 401);
  }
});
test("older admin sessions can read metadata but require fresh MFA for changes", async () => {
  const exp = Date.now()+1200000;
  const { list, post } = await fixture({totp_at: Date.now()-910000, exp});
  const data = await (await list()).json();
  assert.equal(data.validUntil, exp);
  assert.ok(data.writeUntil < Date.now());
  for (const action of ["create","rotate","revoke"]) {
    const res = await post({...create, action});
    assert.equal(res.status, 401);
    assert.equal((await res.json()).error, "step_up_required");
  }
});
test("create, scope, rotate, revoke and expire without exposing material", async () => {
  const { db, list, post, use } = await fixture();
  for (const invalid of [{agent:"broadcast"}, {scope:"admin"}, {days:0}]) {
    assert.equal((await post({...create,...invalid})).status,400);
  }
  const response = await post(create);
  assert.equal(response.status, 201);
  assert.match(response.headers.get("cache-control"), /no-store/);
  const { secret, id } = await response.json();
  assert.ok(secret && id);
  assert.equal((await use(secret, "/api/wiki/index")).status, 200);
  assert.equal((await use(secret, "/api/wiki/index", "GET", undefined, "other")).status, 401);
  assert.equal((await use(secret, "/api/wiki/page.md", "PUT", {content:"x"})).status, 403);
  assert.equal((await use(secret, endpoint)).status, 401);
  const rows = (await (await list()).json()).keys;
  assert.ok(rows[0].last_used);
  assert.equal(rows[0].digest, undefined);
  assert.ok(!JSON.stringify(db.prepare("SELECT * FROM agent_keys").all()).includes(secret));
  const rotate = {action:"rotate", id, days:30, scope:"edit", agent:"other"};
  const second = await (await post(rotate)).json();
  assert.equal((await post(rotate)).status,409);
  assert.equal((await use(secret)).status,200);
  assert.equal((await (await use(second.secret)).json()).scope,"read");
  assert.equal((await post({action:"revoke",id})).status,200);
  assert.equal((await use(secret)).status,401);
  assert.equal((await use(second.secret)).status,200);
  db.exec("UPDATE agent_keys SET expires_at=1");
  assert.equal((await use(second.secret)).status,401);
  assert.equal((await use("legacy")).status,401);
});
test("editor and ingest restrictions, no shared key fallback during D1 outage", async () => {
  const { env, post, use, send } = await fixture();
  const key = async scope => (await (await post({...create,scope})).json()).secret;
  const editor = await key("edit"), ingest = await key("ingest");
  const input = {filename:"x",content:"hello"};
  assert.equal((await use(editor,"/api/wiki/test.md","PUT",input)).status,428);
  assert.equal((await send("/api/wiki/test.md",{Authorization:"Bearer "+editor,"If-None-Match":"*"},"PUT",input)).status,200);
  assert.equal((await use(editor,"/api/agents/send","POST",input)).status,403);
  assert.equal((await use(ingest,"/api/wiki/index")).status,403);
  assert.equal((await use(ingest,"/api/memory/ingest","POST",{...input,assign_to_agent:"demo"})).status,403);
  assert.equal((await use(ingest,"/api/memory/ingest","POST",input)).status,200);
  env.KEY_DB = undefined;
  assert.equal((await use(ingest)).status,503);
  assert.equal((await use("legacy","/api/wiki/index")).status,401);
});

test("MFA and authenticated data fail closed on D1 outage", async()=>{
  const {env,cookie,send}=await fixture();
  env.KEY_DB={prepare(){throw Error("unavailable")}};
  for(const path of ["/api/admin/keys","/api/auth/me","/api/wiki/index"]){
    const res=await send(path,cookie);
    assert.ok(res.status>=500);
    assert.doesNotMatch(await res.text(),/unavailable|admin@example/);
  }
});
