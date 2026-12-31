import type { Env, R2Bucket } from "./types";
import { sanitizeStorageKey } from "./middleware/path-guard";
import { isPathRetired, isPathTrashed } from "./policy/access";

// Keep R2 requests, memory and response size bounded per graph load.
async function graphFiles(bucket: R2Bucket, prefix: string, admin: boolean, env?: Env) {
  const listing = await bucket.list({ prefix, limit: 256 });
  const candidates = listing.objects.filter(({ key }) => {
    const path = key.slice(prefix.length);
    return key.startsWith(prefix) && !/^(?:agents|inbox|raw)\//i.test(path) &&
      !path.split("/").some(part => /^[._]/.test(part)) &&
      (/^(AGENTS|log)\.md$/i.test(path) ? admin : sanitizeStorageKey(prefix, path) === key);
  });
  const eligible: typeof candidates = [];
  for (const obj of candidates) {
    const rel = obj.key.slice(prefix.length);
    if (env?.SEARCH_DB) {
      if ((await isPathRetired(env, rel, obj.etag)) || (await isPathTrashed(env, rel, obj.etag))) {
        continue;
      }
    }
    eligible.push(obj);
  }
  const files = eligible.slice(0, 36);
  return { files, truncated: Boolean(listing.truncated || eligible.length > files.length) };
}

// Resolve a selection against the same filtered listing as the graph. Never
// use a client-provided path as an R2 key.
export async function graphFile(bucket: R2Bucket, prefix: string, admin: boolean, slug: string, env?: Env) {
  const { files } = await graphFiles(bucket, prefix, admin, env);
  return files.find(({key}) => key.slice(prefix.length, -3) === slug);
}

export async function wikiGraph(bucket: R2Bucket, prefix: string, admin: boolean, env?: Env) {
  const { files, truncated } = await graphFiles(bucket, prefix, admin, env);
  const pages = files.map(({ key }) => key.slice(prefix.length, -3));
  const paths = new Map<string, number>();
  const aliases = new Map<string, number>();
  pages.forEach((page, i) => {
    paths.set(page, i);
    const name = page.split("/").pop()!;
    aliases.set(name, aliases.has(name) ? -1 : i);
  });
  const edges: [number, number][] = [];
  let partial = truncated;
  let budget = 1024 * 1024;
  for (let i = 0; i < files.length; i++) {
    const { key, size } = files[i];
    if (size > 192 * 1024 || size > budget) { partial = true; continue; }
    budget -= size;
    const file = await bucket.get(key);
    if (!file || (file.size ?? size) > size) { partial = true; continue; }
    const content = (await file.text()).replace(/```[\s\S]*?```|\x60[^\x60\n]*\x60/g, "");
    const seen = new Set<number>();
    for (const match of content.matchAll(/\[\[([^\[\]\n]{1,300})\]\]/g)) {
      const target = match[1].split(/[|#]/)[0].trim().replace(/^(?:wiki\/|\.\/)/, "").replace(/\.md$/i, "");
      const local = pages[i].slice(0, pages[i].lastIndexOf("/") + 1) + target;
      const to = paths.get(target) ?? paths.get(local) ?? aliases.get(target);
      if (to !== undefined && to >= 0 && to !== i && !seen.has(to)) {
        edges.push([i, to]);
        seen.add(to);
      }
    }
  }
  return { pages, edges, partial };
}
