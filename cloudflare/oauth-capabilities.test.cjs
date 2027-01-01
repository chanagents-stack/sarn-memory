"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash, randomBytes } = require("node:crypto");
const fs = require("node:fs");
const { Miniflare, convertV4MiniflareOptions } =
  require("node:module").createRequire(require.resolve("wrangler"))("miniflare");
const base = "https://sarn-stage.invalid", resource = base + "/oauth/mcp";
const redirect_uri = "https://chatgpt.com/connector_platform_oauth_redirect";
const hash = s => createHash("sha256").update(s).digest("base64url");
const rand = n => randomBytes(n).toString("base64url");
const read = ["wiki_index","wiki_read","wiki_list","wiki_search","wiki_related","wiki_index_status"];
const write = [...read,"wiki_write"];
const curator = [...write,"wiki_mkdir","wiki_rename","wiki_move","wiki_folder_move"];
const maintain = [...curator,"wiki_history","wiki_version_read","wiki_diff","wiki_restore","wiki_activity","wiki_trash","wiki_trash_list","wiki_trash_restore"];
const addons = ["index.manage","memory.ingest","agent.register","agent.send","agent.inbox"];
const all = [...maintain,"wiki_reindex","wiki_index_job","wiki_index_cancel","memory_ingest","agent_register","agent_send","agent_inbox"];
async function schema(db, path) {
  await db.exec(fs.readFileSync(path,"utf8").split(/\r?\n/).filter(l=>!l.trim().startsWith("--")).join(" ").replace(/\s+/g," ").replaceAll("; ",";\n").trim());
}
test("isolated OAuth staging: all 26 tools, L1–L4, key-driven add-ons, direct invocation and revocation", async t => {
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules:true, scriptPath:".wrangler/oauth-dist/oauth.js", compatibilityDate:"2025-05-01",
    kvNamespaces:["OAUTH_KV"], d1Databases:["KEY_DB","SEARCH_DB"], r2Buckets:["WIKI_BUCKET"],
    bindings:{RATE_MODE:"off",OAUTH_ISSUER:base,SEARCH_CATALOG:"true",AUTO_INDEX:"true",
      STRUCTURE_TOOLS:"true",HISTORY_TOOLS:"true",TRASH_TOOLS:"true",A2A_TOOLS:"true",
      OAUTH_ALLOW_EDIT:"true",OAUTH_ALLOW_STRUCTURE:"true",OAUTH_ALLOW_MAINTAINER:"true",OAUTH_ALLOW_ADDONS:"true"}
  }));
  t.after(()=>mf.dispose());
  const keydb=await mf.getD1Database("KEY_DB"), catalog=await mf.getD1Database("SEARCH_DB"), bucket=await mf.getR2Bucket("WIKI_BUCKET");
  await schema(keydb,"cloudflare/agent-keys.sql");
  await schema(catalog,"cloudflare/search-catalog.sql");
  await bucket.put("wiki/index.md","# Synthetic staging index");
  await bucket.put("wiki/AGENTS.md","# Synthetic protocol");
  const send=(path,opt={})=>mf.dispatchFetch(base+path,{redirect:"manual",...opt});
  const jsonPost=(path,obj,headers={})=>send(path,{method:"POST",headers:{"Content-Type":"application/json",...headers},body:JSON.stringify(obj)});
  async function check(r,status=200){ assert.equal(r.status,status, (r.status===status?"":await r.text()));return r; }
  assert.equal((await (await check(await send("/.well-known/oauth-protected-resource/oauth/mcp"))).json()).resource,resource);
  assert.equal((await (await check(await send("/.well-known/oauth-authorization-server"))).json()).issuer,base);

  async function issue(actor,preset,extra=[],prefixes=[],scope=preset==="L1"?"read":"edit") {
    const id=rand(12), key="sarn_v1_"+id+"."+rand(32);
    await keydb.prepare("INSERT INTO agent_keys(id,digest,agent,scope,role_preset,capabilities_json,allowed_prefixes_json,created_at,created_by,expires_at) VALUES(?,?,?,?,?,?,?,1,'test',?)")
      .bind(id,hash(key),actor,scope,preset,JSON.stringify(extra),JSON.stringify(prefixes),Date.now()+3600000).run();
    return {id,key,actor};
  }
  async function consent(key,permission,expected=303) {
  const {client_id}=await (await check(await jsonPost("/oauth/register",{redirect_uris:[redirect_uri],token_endpoint_auth_method:"none",grant_types:["authorization_code","refresh_token"],response_types:["code"],client_name:"synthetic-staging"}),201)).json();
    const verifier=rand(32), state=rand(16);
    const path="/oauth/authorize?"+new URLSearchParams({client_id,redirect_uri,resource,state,scope:"sarn.agent offline_access",response_type:"code",code_challenge_method:"S256",code_challenge:hash(verifier)});
    const form=await check(await send(path));
    const cookie=form.headers.get("set-cookie").split(";")[0], html=await form.text();
    assert.equal(form.headers.get("referrer-policy"),"origin");
    assert.doesNotMatch(html, /name="addon"/, "Add-on checkboxes should not be rendered on OAuth consent");
    const nonce=html.match(/name="nonce" value="([^"]+)"/)[1];
    const body=new URLSearchParams({key:key.key,nonce,permission,decision:"allow"});
    const result=await check(await send(path,{method:"POST",headers:{origin:base,cookie,"content-type":"application/x-www-form-urlencoded"},body:body.toString()}),expected);
    if(expected!==303)return;
    const loc=new URL(result.headers.get("location"));
    assert.equal(loc.searchParams.get("state"),state);
    assert(!loc.href.includes(key.key));
    const tok=await check(await send("/oauth/token",{method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},body:new URLSearchParams({client_id,resource,grant_type:"authorization_code",code:loc.searchParams.get("code"),redirect_uri,code_verifier:verifier}).toString()}));
    return (await tok.json()).access_token;
  }
  async function rpc(token,method,params={},extra={},endpoint="/oauth/mcp"){
    const r=await check(await jsonPost(endpoint,{jsonrpc:"2.0",id:1,method,params},{Accept:"application/json, text/event-stream",Authorization:"Bearer "+token,...extra}));
    const raw=await r.text();
    return JSON.parse(r.headers.get("content-type").startsWith("text/event-stream")?raw.split("\n").find(l=>l.startsWith("data:")).slice(5).trim():raw);
  }
  const listed=async tok=>(await rpc(tok,"tools/list")).result.tools.map(x=>x.name).sort();
  const exact=async(tok,expected)=>assert.deepEqual(await listed(tok),[...expected].sort());
  const exercised=new Set();
  async function call(tok,name,args={},success=true){
    const r=await rpc(tok,"tools/call",{name,arguments:args});
    if(!success){assert.ok(r.error||r.result?.isError,JSON.stringify(r));return r;}
    assert.ok(r.result&&!r.result.isError,name+": "+JSON.stringify(r));
    exercised.add(name);
    return JSON.parse(r.result.content[0].text);
  }
  const k1=await issue("stage_l1","L1"),k2=await issue("stage_l2","L2"),
    k3=await issue("stage_l3","L3"),k4=await issue("stage_l4_plain","L4"),
    k4Full=await issue("stage_l4","L4",addons);
  const t1=await consent(k1,"read"),t2=await consent(k2,"edit"),t3=await consent(k3,"curator"),
    t4=await consent(k4,"maintainer"),full=await consent(k4Full,"maintainer");
  await exact(t1,read);await exact(t2,write);await exact(t3,curator);await exact(t4,maintain);await exact(full,all);
  assert.equal(all.length,26);
  await consent(k1,"maintainer",403);
  await consent(k2,"curator",403);
  await call(t1,"wiki_write",{path:"notes/forbidden.md",content:"blocked",if_none_match:"*"},false);
  await call(t2,"wiki_move",{path:"notes/x.md",destination:"notes/y.md",if_match:"x"},false);
  await call(t3,"wiki_trash",{path:"notes/x.md",if_match:"x"},false);
  await call(t4,"agent_send",{to_agent:"stage_l1",subject:"blocked",task:"blocked"},false);
  assert.equal(await bucket.get("wiki/notes/forbidden.md"),null);
  await call(t1,"wiki_index");await call(t1,"wiki_read",{path:"AGENTS.md"});
  // OAuth MCP allows authenticated large Thai UTF-8 writes (> 64 KiB, <= 2 MiB) and rejects > 2 MiB with 413.
  const largeThai = "# เอกสารภาษาไทยขนาดใหญ่ผ่าน OAuth\n\n" + "การทดสอบเขียนเอกสารภาษาไทยขนาดเกินหกสิบสี่กิโลไบต์ผ่าน OAuth MCP\n".repeat(600);
  assert.ok(new TextEncoder().encode(largeThai).byteLength > 100 * 1024);
  const largeWrite = await call(t2, "wiki_write", { path: "notes/oauth-large-thai.md", content: largeThai, if_none_match: "*" });
  assert.equal(largeWrite.ok, true);
  const largeRead = await call(t1, "wiki_read", { path: "notes/oauth-large-thai.md" });
  assert.equal(largeRead.content, largeThai);
  await check(
    await jsonPost(
      "/oauth/mcp",
      { jsonrpc: "2.0", id: 99, method: "tools/call", params: { name: "wiki_write", arguments: { path: "notes/too-big.md", content: "ก".repeat(750_000), if_none_match: "*" } } },
      { Accept: "application/json, text/event-stream", Authorization: "Bearer " + t2 },
    ),
    413,
  );
  let v1=await call(t2,"wiki_write",{path:"notes/stage.md",content:"# Synthetic staging\n\nVersion one.",if_none_match:"*"});
  let v2=await call(t3,"wiki_write",{path:"notes/stage.md",content:"# Synthetic staging\n\nVersion two.",if_match:v1.etag});
  await call(t1,"wiki_list",{prefix:"notes/"});await call(t1,"wiki_search",{query:"Synthetic",mode:"keyword"});
  await call(t1,"wiki_related",{path:"notes/stage.md"});await call(t1,"wiki_index_status");
  const h=await call(t4,"wiki_history",{path:"notes/stage.md"});
  assert.equal(h.revisions.length,2);
  const older=h.revisions[1].revision_id,newer=h.revisions[0].revision_id;
  await call(t4,"wiki_version_read",{path:"notes/stage.md",version_id:older});
  await call(t4,"wiki_diff",{path:"notes/stage.md",from_version:older,to_version:newer});
  const plan=await call(t4,"wiki_restore",{path:"notes/stage.md",version_id:older,if_match:v2.etag,dry_run:true});
  const restore=await call(t4,"wiki_restore",{path:"notes/stage.md",version_id:older,if_match:v2.etag,dry_run:false,approved_plan_id:plan.plan_id});
  await call(t3,"wiki_mkdir",{path:"concepts/archive"});
  const ren=await call(t3,"wiki_rename",{path:"notes/stage.md",new_name:"renamed.md",if_match:restore.etag,dry_run:true});
  const renamed=await call(t3,"wiki_rename",{path:"notes/stage.md",new_name:"renamed.md",if_match:restore.etag,dry_run:false,approved_plan_id:ren.plan_id});
  const move=await call(t3,"wiki_move",{path:"notes/renamed.md",destination:"concepts/archive/moved.md",if_match:renamed.etag,dry_run:true});
  const moved=await call(t3,"wiki_move",{path:"notes/renamed.md",destination:"concepts/archive/moved.md",if_match:renamed.etag,dry_run:false,approved_plan_id:move.plan_id});
  const fp=await call(t3,"wiki_folder_move",{prefix:"concepts/archive/",destination_prefix:"notes/archive/",dry_run:true});
  await call(t3,"wiki_folder_move",{prefix:"concepts/archive/",destination_prefix:"notes/archive/",dry_run:false,approved_plan_id:fp.plan_id});
  const current=await call(t1,"wiki_read",{path:"notes/archive/moved.md"});
  const tp=await call(t4,"wiki_trash",{path:"notes/archive/moved.md",if_match:current.etag,dry_run:true,reason:"synthetic"});
  const trash=await call(t4,"wiki_trash",{path:"notes/archive/moved.md",if_match:current.etag,dry_run:false,approved_plan_id:tp.plan_id,reason:"synthetic"});
  await call(t4,"wiki_trash_list");
  const tr=await call(t4,"wiki_trash_restore",{trash_id:trash.trash_id,dry_run:true});
  await call(t4,"wiki_trash_restore",{trash_id:trash.trash_id,dry_run:false,approved_plan_id:tr.plan_id});
  await call(t4,"wiki_activity");
  const rp=await call(full,"wiki_reindex",{mode:"rebuild",prefix:"notes/",dry_run:true});
  const job=await call(full,"wiki_reindex",{mode:"rebuild",prefix:"notes/",dry_run:false,approved_plan_id:rp.plan_id,idempotency_key:"stage-reindex"});
  await call(full,"wiki_index_job",{job_id:job.job_id});
  // A pending synthetic record verifies cancellation changes state, not just an already-finished job.
  await catalog.prepare("INSERT INTO index_jobs(job_id,requested_by,mode,status,created_at,updated_at) VALUES('stage-pending','stage_l4','rebuild','pending',1,1)").run();
  assert.equal((await call(full,"wiki_index_cancel",{job_id:"stage-pending"})).status,"cancelled");
  await call(full,"memory_ingest",{filename:"staging.txt",content:"synthetic source"});
  await call(full,"agent_register",{name:"Staging maintainer"});
  await call(full,"agent_register",{name:"Spoofed",agent_id:"stage_l1"},false);
  await call(full,"agent_send",{to_agent:"stage_l4",subject:"Staging task",task:"Synthetic task"});
  const inbox=await call(full,"agent_inbox");
  assert.match(inbox.inbox_markdown,/Synthetic task/);
  await call(full,"agent_inbox",{agent_id:"stage_l1"},false);
  await call(t1,"agent_inbox",{},false);
  await check(await jsonPost("/api/agents/send",{to_agent:"stage_l4",subject:"blocked",task:"blocked"},
    {Authorization:"Bearer "+k1.key,"X-Sarn-OAuth-Grant-Caps":"agent.send"}),403);
  await check(await send("/api/agents/inbox",{headers:{Authorization:"Bearer "+k1.key}}),403);
  // Recheck actual key caps on every request. Add-on changes on the key take
  // effect immediately without reconnecting OAuth.
  await keydb.prepare("UPDATE agent_keys SET capabilities_json='[]' WHERE id=?").bind(k4Full.id).run();
  await exact(full,maintain);
  await call(full,"memory_ingest",{filename:"blocked.txt",content:"blocked"},false);
  await keydb.prepare("UPDATE agent_keys SET capabilities_json=? WHERE id=?").bind(JSON.stringify(addons),k4Full.id).run();
  await exact(full,all);
  // Forged grant header does not broaden low-level token.
  const forged=await rpc(t1,"tools/list",{},{"X-Sarn-OAuth-Grant-Caps":"document.write,agent.send"});
  assert.deepEqual(forged.result.tools.map(x=>x.name).sort(),[...read].sort());
  const scoped=await issue("stage_scoped","L3",["agent.send"],["notes/"]);
  const scopedToken=await consent(scoped,"curator");
  assert.ok(!(await listed(scopedToken)).includes("agent_send"));
  assert.ok(!(await listed(scopedToken)).includes("wiki_index"));
  await call(scopedToken,"wiki_write",{path:"concepts/blocked.md",content:"blocked",if_none_match:"*"},false);
  await keydb.prepare("UPDATE agent_keys SET revoked_at=2 WHERE id=?").bind(k3.id).run();
  await check(await jsonPost("/oauth/mcp",{jsonrpc:"2.0",id:1,method:"tools/list",params:{}},{Accept:"application/json, text/event-stream",Authorization:"Bearer "+t3}),401);
  assert.deepEqual([...exercised].sort(),[...all].sort());
  t.diagnostic("Successfully invoked 26/26 distinct MCP functions in isolated OAuth staging");
});
