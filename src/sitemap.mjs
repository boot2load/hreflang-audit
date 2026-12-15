import { gunzipSync } from "node:zlib";
import { decodeEntities, parseAttrs } from "./html.mjs";

/**
 * Parse one sitemap document. Returns either child sitemaps (for an index)
 * or URL entries with their lastmod and xhtml:link hreflang alternates.
 */
export function parseSitemap(xml) {
  const sitemaps = [...xml.matchAll(/<sitemap\b[\s\S]*?<\/sitemap>/gi)].map((m) => {
    const loc = /<loc>\s*([\s\S]*?)\s*<\/loc>/i.exec(m[0]);
    return loc ? decodeEntities(loc[1].trim()) : null;
  }).filter(Boolean);

  const urls = [...xml.matchAll(/<url\b[\s\S]*?<\/url>/gi)].map((m) => {
    const block = m[0];
    const loc = /<loc>\s*([\s\S]*?)\s*<\/loc>/i.exec(block);
    const lastmod = /<lastmod>\s*([\s\S]*?)\s*<\/lastmod>/i.exec(block);
    const alternates = [...block.matchAll(/<xhtml:link\b[^>]*>/gi)]
      .map((t) => parseAttrs(t[0]))
      .filter((a) => (a.rel || "").toLowerCase() === "alternate" && a.hreflang && a.href)
      .map((a) => ({ lang: a.hreflang, href: a.href }));
    return {
      loc: loc ? decodeEntities(loc[1].trim()) : null,
      lastmod: lastmod ? lastmod[1].trim() : undefined,
      alternates,
    };
  }).filter((u) => u.loc);

  return { sitemaps, urls };
}

/**
 * Fetch a sitemap (or sitemap index) and every child sitemap it lists.
 * @param {string} url
 * @param {(url:string)=>Promise<{status:number, body:Buffer, headers:Headers}>} fetchRaw
 */
export async function loadSitemap(url, fetchRaw, { maxFiles = 500 } = {}) {
  const seen = new Set();
  const queue = [url];
  const urls = [];
  const errors = [];
  const files = [];
  while (queue.length && seen.size < maxFiles) {
    const next = queue.shift();
    if (seen.has(next)) continue;
    seen.add(next);
    let res;
    try {
      res = await fetchRaw(next);
    } catch (e) {
      errors.push({ url: next, error: String(e.message || e) });
      continue;
    }
    if (res.status !== 200) {
      errors.push({ url: next, error: `HTTP ${res.status}` });
      continue;
    }
    let buf = res.body;
    if (buf[0] === 0x1f && buf[1] === 0x8b) buf = gunzipSync(buf);
    const doc = parseSitemap(buf.toString("utf8"));
    files.push({ url: next, bytes: buf.length, urls: doc.urls.length });
    queue.push(...doc.sitemaps);
    urls.push(...doc.urls);
  }
  return { urls, errors, files };
}
