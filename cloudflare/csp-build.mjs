// Compute script hashes from the actual static export, never from request data.
import { createHash } from "node:crypto";
import { globSync, readFileSync, writeFileSync } from "node:fs";
import { relative, sep } from "node:path";
let rules = readFileSync("public/_headers","utf8");
for (const file of globSync("out/**/*.html")) {
  const path = "/" + relative("out",file).split(sep).join("/").replace(/(^|\/)index\.html$/, "$1");
  const html = readFileSync(file,"utf8");
  const hashes = new Set();
  for (const [,attrs,body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/\bsrc\s*=/i.test(attrs) || !body.trim()) continue;
    hashes.add("'sha256-" + createHash("sha256").update(body.replace(/\r\n?/g,"\n")).digest("base64") + "'");
  }
  if (!hashes.size) continue;
  // Split from the base policy to keep each _headers line under the limit.
  const field = "  X-Sarn-Script-Hashes: " + [...hashes].join(" ");
  if (field.length > 1990) throw Error("Review CSP size on " + path);
  rules += "\n" + path + "\n" + field + "\n";
  console.log("CSP", path, hashes.size);
}
writeFileSync("out/_headers",rules);
