import fs from "node:fs";
import { loadSitemap } from "./sitemap.mjs";
import { makeFetcher, USER_AGENTS } from "./fetch.mjs";

// api.indexnow.org shares every submission with all participating engines.
export const ENDPOINTS = {
  indexnow: "https://api.indexnow.org/indexnow",
  bing: "https://www.bing.com/indexnow",
  yandex: "https://yandex.com/indexnow",
  naver: "https://searchadvisor.naver.com/indexnow",
  seznam: "https://search.seznam.cz/indexnow",
};

const BATCH = 10000; // protocol limit per request

/**
 * Submit new or changed sitemap URLs to IndexNow.
 * "Changed" means the <lastmod> differs from the one recorded in the state file.
 */
export async function submitIndexNow(o) {
  const origin = new URL(o.site).origin;
  const host = new URL(origin).host;
  const sitemapUrl = o.sitemap || `${origin}/sitemap.xml`;
  const keyLocation = o.keyLocation || `${origin}/${o.key}.txt`;
  const log = o.log || (() => {});
  const http = makeFetcher({ userAgent: USER_AGENTS.browser });
  const post = o.post || ((url, body) =>
    fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    }));

  if (!/^[a-zA-Z0-9-]{8,128}$/.test(o.key || "")) throw new Error("key must be 8–128 characters of a-z, A-Z, 0-9 or '-'");

  const keyRes = await http.raw(keyLocation);
  if (keyRes.status !== 200 || keyRes.body.toString("utf8").trim() !== o.key)
    throw new Error(`the key file ${keyLocation} must return 200 with the key as its only content (got HTTP ${keyRes.status})`);

  const sm = await loadSitemap(sitemapUrl, (u) => http.raw(u));
  if (sm.errors.length) throw new Error(`sitemap: ${sm.errors.map((e) => `${e.url} ${e.error}`).join("; ")}`);

  const state = o.statePath && fs.existsSync(o.statePath) ? JSON.parse(fs.readFileSync(o.statePath, "utf8")) : { urls: {} };
  const current = new Map(sm.urls.filter((u) => new URL(u.loc).host === host).map((u) => [u.loc, u.lastmod || ""]));
  const todo = o.all ? [...current.keys()] : [...current].filter(([u, m]) => state.urls[u] === undefined || state.urls[u] !== m).map(([u]) => u);
  log(`${current.size} URLs in the sitemap, ${todo.length} to submit`);

  const endpoints = (o.endpoints?.length ? o.endpoints : ["indexnow"]).map((e) => ENDPOINTS[e] || e);
  const results = [];
  for (let i = 0; i < todo.length; i += BATCH) {
    const urlList = todo.slice(i, i + BATCH);
    for (const endpoint of endpoints) {
      if (o.dryRun) {
        results.push({ endpoint, count: urlList.length, status: "dry-run" });
        continue;
      }
      const res = await post(endpoint, { host, key: o.key, keyLocation, urlList });
      results.push({ endpoint, count: urlList.length, status: res.status });
      log(`  ${endpoint}: ${urlList.length} URLs → HTTP ${res.status}`);
    }
  }

  // Only remember URLs once every endpoint accepted them (200 or 202).
  const ok = !o.dryRun && results.every((r) => r.status === 200 || r.status === 202);
  if (ok && o.statePath) {
    for (const u of todo) state.urls[u] = current.get(u);
    state.updated = new Date().toISOString();
    fs.writeFileSync(o.statePath, JSON.stringify(state, null, 1));
  }
  return { submitted: todo.length, results, stateSaved: ok && !!o.statePath };
}
