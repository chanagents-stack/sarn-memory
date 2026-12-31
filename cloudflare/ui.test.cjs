const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const React = require("react");
const {renderToStaticMarkup} = require("react-dom/server");

test("Markdown renderer treats HTML, handlers and untrusted URLs as text",()=>{
  const source = fs.readFileSync("app/wiki/MarkdownView.tsx","utf8");
  const compiled = ts.transpileModule(source,{compilerOptions:{
    module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022
  }});
  const mod={};
  new Function("exports","require",compiled.outputText)(mod, name=>name.endsWith(".css")?{default:{}}:require(name));
  const html=renderToStaticMarkup(React.createElement(mod.default,{
    content:'<script>alert(1)</script> <img src=x onerror=alert(1)> [test](javascript:alert(1)) [[javascript:bad|<svg>]]'
  }));
  assert.match(html,/&lt;script&gt;/);
  assert.doesNotMatch(html,/<script|<img|<svg|<[^>]*(?:href|src|onerror)=/i);
});

test("export contains report-only CSP and build-specific Next hashes",()=>{
  const rules=fs.readFileSync("out/_headers","utf8");
  assert.match(rules,/Content-Security-Policy-Report-Only: .*script-src 'self'/);
  assert.doesNotMatch(rules,/unsafe-inline|unsafe-eval/);
  for(const path of ["/","/graph/","/login/","/connect/","/connect/keys/","/wiki/"]){
    assert.ok(rules.includes("\n"+path+"\n  X-Sarn-Script-Hashes: 'sha256-"),path);
  }
});
