import { extractSeo, isNoindex, validHreflang } from "./html.mjs";
import { loadSitemap } from "./sitemap.mjs";
import { makeFetcher, pool, USER_AGENTS } from "./fetch.mjs";

const ASSET = /\.(png|jpe?g|gif|webp|avif|svg|ico|css|js|mjs|map|json|xml|txt|pdf|zip|gz|mp4|webm|mp3|woff2?|ttf|ics)$/i;

export const SEVERITY = {
  SITEMAP_FETCH_FAILED: "error",
  SITEMAP_TOO_LARGE: "error",
  SITEMAP_WRONG_HOST: "error",
  SITEMAP_DUPLICATE_URL: "warning",
  SITEMAP_URL_NOT_200: "error",
  SITEMAP_URL_REDIRECTS: "error",
  SITEMAP_URL_NOINDEX: "error",
  SITEMAP_URL_CANONICAL_ELSEWHERE: "error",
  SITEMAP_ALTERNATES_MISMATCH: "warning",
  CANONICAL_ONLY_IN_BODY: "error",
  CANONICAL_CONFLICT: "error",
  CANONICAL_MISSING: "warning",
  HREFLANG_ONLY_IN_BODY: "error",
  HREFLANG_INVALID_CODE: "error",
  HREFLANG_CONFLICT: "error",
  HREFLANG_TARGET_BROKEN: "error",
  HREFLANG_NOT_RECIPROCAL: "error",
  HREFLANG_NO_SELF: "warning",
  HREFLANG_NO_X_DEFAULT: "notice",
  REDIRECT_LOOP: "error",
  REDIRECT_CHAIN: "warning",
  VARIANT_BAD_TARGET: "error",
  MISSING_FROM_SITEMAP: "warning",
  FETCH_FAILED: "error",
};

const strip = (u) => {
  try {
    const x = new URL(u);
    x.hash = "";
    return x.href;
  } catch {
    return u;
  }
};

/**
 * @param {object} o
 * @param {string} o.site            e.g. https://example.com
 * @param {string} [o.sitemap]       defaults to <site>/sitemap.xml
 * @param {boolean} [o.followLinks]  also crawl internal links to find pages missing from the sitemap
 * @param {number} [o.maxPages]
 * @param {number} [o.concurrency]
 * @param {string} [o.userAgent]     key of USER_AGENTS or a literal UA string
 * @param {number} [o.variants]      how many sitemap URLs to probe with http:// and trailing-slash variants
 * @param {(msg:string)=>void} [o.log]
 */
export async function audit(o) {
  const site = new URL(o.site);
  const origin = site.origin;
  const sitemapUrl = o.sitemap || new URL("/sitemap.xml", origin).href;
  const ua = USER_AGENTS[o.userAgent || "googlebot"] || o.userAgent;
  const http = makeFetcher({ userAgent: ua, delayMs: o.delayMs || 0 });
  const maxPages = o.maxPages ?? 20000;
  const concurrency = o.concurrency ?? 4;
  const log = o.log || (() => {});
  const issues = [];
  const issue = (code, url, detail) => issues.push({ code, severity: SEVERITY[code], url, detail });

  // 1. Sitemap
  log(`Reading ${sitemapUrl}`);
  const sm = await loadSitemap(sitemapUrl, (u) => http.raw(u));
  for (const e of sm.errors) issue("SITEMAP_FETCH_FAILED", e.url, e.error);
  for (const f of sm.files) {
    if (f.urls > 50000 || f.bytes > 50 * 1024 * 1024)
      issue("SITEMAP_TOO_LARGE", f.url, `${f.urls} URLs, ${(f.bytes / 1048576).toFixed(1)} MB (limit 50,000 URLs / 50 MB per file)`);
  }
  const sitemapEntries = new Map();
  for (const u of sm.urls) {
    const key = strip(u.loc);
    if (sitemapEntries.has(key)) issue("SITEMAP_DUPLICATE_URL", key, "listed more than once");
    else sitemapEntries.set(key, u);
    if (new URL(key).origin !== origin) issue("SITEMAP_WRONG_HOST", key, `not on ${origin}`);
  }
  log(`Sitemap: ${sm.files.length} file(s), ${sitemapEntries.size} URLs`);

  // 2. Crawl: sitemap URLs, every hreflang target they mention, and optionally internal links.
  const pages = new Map();
  const queued = new Set();
  let frontier = [];
  const enqueue = (u) => {
    const k = strip(u);
    if (queued.has(k) || queued.size >= maxPages) return;
    if (new URL(k).origin !== origin || ASSET.test(new URL(k).pathname)) return;
    queued.add(k);
    frontier.push(k);
  };
  for (const k of sitemapEntries.keys()) enqueue(k);
  for (const u of sitemapEntries.values()) for (const a of u.alternates) enqueue(a.href);

  let done = 0;
  while (frontier.length) {
    const batch = frontier;
    frontier = [];
    await pool(batch, concurrency, async (url) => {
      let r;
      try {
        r = await http.follow(url);
      } catch (e) {
        pages.set(url, { url, status: 0, error: String(e.message || e) });
        return;
      }
      const page = {
        url,
        status: r.status,
        finalUrl: r.finalUrl,
        chain: r.chain,
        loop: !!r.loop,
        tooManyRedirects: !!r.tooManyRedirects,
      };
      if (r.status === 200 && /html/i.test(r.contentType || "")) {
        const seo = extractSeo(r.body, r.finalUrl);
        page.noindex = isNoindex(seo, r.xRobotsTag);
        page.canonicals = seo.canonicals;
        page.hreflangs = seo.hreflangs;
        for (const h of seo.hreflangs) if (h.inHead) enqueue(h.href);
        if (o.followLinks) for (const l of seo.links) enqueue(l);
      }
      pages.set(url, page);
      if (++done % 250 === 0) log(`  fetched ${done} pages, ${frontier.length} queued`);
    });
  }
  log(`Fetched ${pages.size} pages`);

  // 3. Per-page checks
  const headCanonical = (p) => p.canonicals?.find((c) => c.inHead)?.href;
  const headHreflangs = (p) => (p.hreflangs || []).filter((h) => h.inHead);
  const indexable = (p) =>
    p && p.status === 200 && !p.chain?.length && !p.noindex && (!headCanonical(p) || strip(headCanonical(p)) === p.url);

  for (const p of pages.values()) {
    const inSitemap = sitemapEntries.has(p.url);
    if (p.error) {
      issue("FETCH_FAILED", p.url, p.error);
      continue;
    }
    if (p.loop) issue("REDIRECT_LOOP", p.url, p.chain.map((c) => c.url).join(" → "));
    else if (p.chain?.length > 1) issue("REDIRECT_CHAIN", p.url, `${p.chain.length} hops: ${[...p.chain.map((c) => c.status), p.status].join(" → ")} ending at ${p.finalUrl}`);

    if (inSitemap) {
      if (p.chain?.length && !p.loop) issue("SITEMAP_URL_REDIRECTS", p.url, `redirects to ${p.finalUrl}; list the final URL instead`);
      else if (p.status !== 200) issue("SITEMAP_URL_NOT_200", p.url, `HTTP ${p.status}`);
    }
    if (p.status !== 200 || !p.canonicals) continue;

    if (inSitemap && p.noindex) issue("SITEMAP_URL_NOINDEX", p.url, "noindex page listed in the sitemap");

    const headCans = p.canonicals.filter((c) => c.inHead);
    const bodyCans = p.canonicals.filter((c) => !c.inHead);
    if (!headCans.length && bodyCans.length)
      issue("CANONICAL_ONLY_IN_BODY", p.url, "rel=canonical is outside <head>; Google ignores it there (common with streamed metadata)");
    if (new Set(headCans.map((c) => c.href)).size > 1)
      issue("CANONICAL_CONFLICT", p.url, `several canonicals: ${[...new Set(headCans.map((c) => c.href))].join(", ")}`);
    if (!p.canonicals.length && inSitemap && !p.noindex) issue("CANONICAL_MISSING", p.url, "no rel=canonical");
    const can = headCanonical(p);
    if (inSitemap && can && strip(can) !== p.url && !p.noindex)
      issue("SITEMAP_URL_CANONICAL_ELSEWHERE", p.url, `canonical points to ${can}`);

    const hl = headHreflangs(p);
    if (!hl.length && p.hreflangs.length)
      issue("HREFLANG_ONLY_IN_BODY", p.url, "hreflang links are outside <head>; Google ignores them there");
    if (!hl.length) continue;

    const byLang = new Map();
    for (const h of hl) {
      if (!validHreflang(h.lang)) issue("HREFLANG_INVALID_CODE", p.url, `"${h.lang}" is not a valid hreflang value`);
      const k = h.lang.toLowerCase();
      if (byLang.has(k) && byLang.get(k) !== strip(h.href))
        issue("HREFLANG_CONFLICT", p.url, `${h.lang} points to both ${byLang.get(k)} and ${h.href}`);
      byLang.set(k, strip(h.href));
    }
    if (!hl.some((h) => strip(h.href) === p.url) && indexable(p))
      issue("HREFLANG_NO_SELF", p.url, "the page's own URL is missing from its hreflang set");
    if (!byLang.has("x-default") && inSitemap) issue("HREFLANG_NO_X_DEFAULT", p.url, "no x-default alternate");

    if (!indexable(p)) continue; // alternates on non-canonical pages are ignored anyway
    for (const h of hl) {
      const target = pages.get(strip(h.href));
      if (strip(h.href) === p.url || !target) continue;
      if (!indexable(target)) {
        const why = target.error
          ? target.error
          : target.chain?.length
            ? `redirects to ${target.finalUrl}`
            : target.status !== 200
              ? `HTTP ${target.status}`
              : target.noindex
                ? "noindex"
                : `canonical points to ${headCanonical(target)}`;
        issue("HREFLANG_TARGET_BROKEN", p.url, `${h.lang} → ${h.href}: ${why}`);
        continue;
      }
      const back = headHreflangs(target).some((t) => strip(t.href) === p.url);
      if (!back) issue("HREFLANG_NOT_RECIPROCAL", p.url, `${h.lang} → ${h.href} does not link back`);
    }

    // Sitemap xhtml:link annotations should agree with the page's own.
    const entry = sitemapEntries.get(p.url);
    if (entry?.alternates.length) {
      const a = new Set(entry.alternates.map((x) => `${x.lang.toLowerCase()} ${strip(x.href)}`));
      const b = new Set(hl.map((x) => `${x.lang.toLowerCase()} ${strip(x.href)}`));
      const onlySm = [...a].filter((x) => !b.has(x));
      const onlyPage = [...b].filter((x) => !a.has(x));
      if (onlySm.length || onlyPage.length)
        issue(
          "SITEMAP_ALTERNATES_MISMATCH",
          p.url,
          [onlySm.length && `only in sitemap: ${onlySm.join(", ")}`, onlyPage.length && `only on page: ${onlyPage.join(", ")}`]
            .filter(Boolean)
            .join("; "),
        );
    }
  }

  if (o.followLinks)
    for (const p of pages.values())
      if (!sitemapEntries.has(p.url) && indexable(p))
        issue("MISSING_FROM_SITEMAP", p.url, "indexable, self-canonical page that the sitemap does not list");

  // 4. http:// and trailing-slash variants of a sample of sitemap URLs.
  const sample = [...sitemapEntries.keys()].filter((k) => indexable(pages.get(k))).slice(0, o.variants ?? 25);
  const variants = [];
  for (const k of sample) {
    const u = new URL(k);
    if (u.protocol === "https:") variants.push({ from: k.replace(/^https:/, "http:"), expect: k });
    if (u.pathname !== "/") {
      const toggled = new URL(k);
      toggled.pathname = u.pathname.endsWith("/") ? u.pathname.slice(0, -1) : `${u.pathname}/`;
      variants.push({ from: toggled.href, expect: k });
    }
  }
  await pool(variants, concurrency, async (v) => {
    let r;
    try {
      r = await http.follow(v.from, { readBody: false });
    } catch (e) {
      issue("FETCH_FAILED", v.from, String(e.message || e));
      return;
    }
    if (r.loop) issue("REDIRECT_LOOP", v.from, r.chain.map((c) => c.url).join(" → "));
    else if (r.status === 200 && r.finalUrl !== v.expect && r.chain.length)
      issue("VARIANT_BAD_TARGET", v.from, `ends at ${r.finalUrl}, expected ${v.expect}`);
    else if (r.chain.length > 1)
      issue("REDIRECT_CHAIN", v.from, `${r.chain.length} hops: ${[...r.chain.map((c) => c.status), r.status].join(" → ")} ending at ${r.finalUrl}`);
  });

  // 5. Language coverage, from the hreflang sets of indexable sitemap pages.
  const coverage = {};
  for (const k of sitemapEntries.keys()) {
    const p = pages.get(k);
    if (!indexable(p)) continue;
    const self = headHreflangs(p).find((h) => strip(h.href) === p.url && h.lang.toLowerCase() !== "x-default");
    const lang = self ? self.lang : "(no hreflang)";
    coverage[lang] = (coverage[lang] || 0) + 1;
  }

  const counts = { error: 0, warning: 0, notice: 0 };
  for (const i of issues) counts[i.severity]++;
  return {
    site: origin,
    sitemap: sitemapUrl,
    userAgent: ua,
    sitemapFiles: sm.files,
    sitemapUrls: sitemapEntries.size,
    pagesFetched: pages.size,
    coverage,
    counts,
    issues,
  };
}
