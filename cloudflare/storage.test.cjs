"use strict";
const {test} = require("node:test");
const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const {Miniflare, convertV4MiniflareOptions} = require("node:module").createRequire(require.resolve("wrangler"))("miniflare");
const {appendEntry} = require("../.wrangler/rate-test/worker.js");
const fs = require("node:fs");
const digest = value => createHash("sha256").update(value).digest("hex");
const create = {"If-None-Match":"*"};

test("isolated R2 atomic writes, merge, append, raw collisions and restore", async t => {
  const edit = "e".repeat(40), ingest = "i".repeat(40);
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules:true, scriptPath:".wrangler/oauth-dist/oauth.js", compatibilityDate:"2025-05-01",
    kvNamespaces:["OAUTH_KV"], r2Buckets:["WIKI_BUCKET","RESTORED"],
    d1Databases:["KEY_DB","RESTORED_DB"],
    bindings:{RATE_MODE:"off",AGENT_KEYS_JSON:JSON.stringify({
      editor:{key:edit,scope:"edit"}, importer:{key:ingest,scope:"ingest"}
    })}
  }));
  t.after(()=>mf.dispose());
  const bucket = await mf.getR2Bucket("WIKI_BUCKET");
  const send = (content, headers={}, raw=false) => mf.dispatchFetch(
    "https://local.test/api/" + (raw ? "memory/ingest" : "wiki/race.md"), {
      method:raw?"POST":"PUT", headers:{"Content-Type":"application/json",
        Authorization:"Bearer "+(raw?ingest:edit), "X-Sarn-Agent-Id":raw?"importer":"editor", ...headers},
      body:JSON.stringify({content,filename:"fixture.txt"})
    });
  const race = async (headers, raw=false) => {
    const start=performance.now();
    const results=await Promise.all(["first","second"].map(v=>send((headers["If-Match"]?"updated-":"")+v,headers,raw)));
    const codes=results.map(r=>r.status).sort();
    t.diagnostic(JSON.stringify({race:raw?"raw":headers["If-Match"]?"update":"create",codes,ms:Math.round(performance.now()-start)}));
    assert.deepEqual(codes,[200,raw?409:412]);
  };
  for(const h of [{},{"If-Match":"*"},{"If-Match":'W/"etag"'},{...create,"If-Match":"etag"}]){
    assert.equal((await send("invalid",h)).status,428);
  }
  await race(create);
  const key="wiki/race.md", old=await bucket.get(key);
  await race({"If-Match":old.httpEtag});
  const current=await bucket.get(key);
  assert.equal((await send("merged",{"If-Match":current.etag})).status,200);
  assert.equal((await send("stale",{"If-Match":current.etag})).status,412);
  assert.equal(await (await bucket.get(key)).text(),"merged");
  await race({},true);
  for (const path of ["wiki/log.md","wiki/inbox/fixture.md"]) {
    await Promise.all([1,2,3].map(i=>appendEntry(bucket,path,"# Header","event-"+i+"\n")));
    const text=await (await bucket.get(path)).text();
    for (const i of [1,2,3]) assert.equal(text.split("event-"+i).length,2);
    const events=await bucket.list({prefix:"_events/"+path+"/"});
    assert.equal(events.objects.length,path.endsWith("log.md")?7:3);
  }
  // Roll back the content using the current ETag, never an unconditional overwrite.
  const merged = await bucket.get(key);
  assert.equal((await send(await old.text(),{"If-Match":merged.etag})).status,200);
  assert.equal((await bucket.get(key)).etag,old.etag);
  const db=await mf.getD1Database("KEY_DB"), db2=await mf.getD1Database("RESTORED_DB");
  for (const d of [db,db2]) for(const sql of ["agent-keys","auth-state"]){
    await d.exec(fs.readFileSync("cloudflare/"+sql+".sql","utf8").replace(/\s+/g," ").replaceAll("; ",";\n").trim());
  }
  await db.prepare("INSERT INTO revoked_sessions VALUES (?,?)").bind("synthetic",Date.now()+60000).run();
  await db.prepare("INSERT INTO auth_mfa VALUES ('fixture',3,100,200)").run();
  await db.prepare("INSERT INTO agent_keys(id,digest,agent,scope,created_at,created_by,expires_at,revoked_at) VALUES('fixture','dummy','reader','read',1,'test',100,2)").run();
  const backup=[];
  for(const {key} of (await bucket.list()).objects){
    const value=await (await bucket.get(key)).arrayBuffer();
    backup.push({key,value,sha:digest(Buffer.from(value))});
  }
  const tables={};
  for(const table of ["revoked_sessions","auth_mfa","agent_keys"]){
    tables[table]=(await db.prepare("SELECT * FROM "+table).all()).results;
  }
  const start=performance.now();
  const target=await mf.getR2Bucket("RESTORED");
  for(const {key,value,sha} of backup){
    await target.put(key,value);
    assert.equal(digest(Buffer.from(await (await target.get(key)).arrayBuffer())),sha);
  }
  for(const [name,rows] of Object.entries(tables)){
    for(const row of rows) await db2.prepare("INSERT INTO "+name+" VALUES("+Object.keys(row).map(()=>"?").join(",")+")").bind(...Object.values(row)).run();
    assert.deepEqual((await db2.prepare("SELECT * FROM "+name).all()).results,rows);
  }
  t.diagnostic(JSON.stringify({restoreMs:Math.round(performance.now()-start),objects:backup.length,tables:3,fixtureWritesLost:0}));
});

test("conditional append handles racing snapshots and retains event on projection outage",async()=>{
  const data=new Map();
  const bucket={
    get:async key=>data.get(key),
    put:async (key,text,{onlyIf})=>{
      if (onlyIf.etagDoesNotMatch === "*" ? data.has(key) : data.get(key)?.etag!==onlyIf.etagMatches) return null;
      const obj={etag:digest(text),text:async()=>text};
      data.set(key,obj);
      return obj;
    }
  };
  const path="wiki/inbox/demo.md";
  await Promise.all(["A","B"].map(v=>appendEntry(bucket,path,"# Inbox",v)));
  const page=await data.get(path).text();
  assert.match(page,/A/);
  assert.match(page,/B/);
  const events=[];
  const original=console.error;
  try{
    console.error=line=>events.push(line);
    await appendEntry({...bucket,get:async()=>{throw Error("sensitive failure")}},path,"# Inbox","private body");
  } finally { console.error=original; }
  assert.match(events.join(""),/projection_pending/);
  assert.doesNotMatch(events.join(""),/private body|sensitive failure/);
  assert.equal([...data.keys()].filter(k=>k.startsWith("_events/")).length,3);
});
