const ORDER = { error: 0, warning: 1, notice: 2 };

const EXPLAIN = {
  SITEMAP_FETCH_FAILED: "A sitemap file could not be fetched.",
  SITEMAP_TOO_LARGE: "A sitemap file is over the 50,000 URL / 50 MB limit; split it with a sitemap index.",
  SITEMAP_WRONG_HOST: "The sitemap lists URLs on another host.",
  SITEMAP_DUPLICATE_URL: "The same URL is listed more than once.",
  SITEMAP_URL_NOT_200: "The sitemap lists URLs that do not return 200.",
  SITEMAP_URL_REDIRECTS: "The sitemap lists URLs that redirect; list the final URLs.",
  SITEMAP_URL_NOINDEX: "The sitemap lists noindex pages; drop them or remove the noindex.",
  SITEMAP_URL_CANONICAL_ELSEWHERE: "The sitemap lists pages whose canonical points to another URL.",
  SITEMAP_ALTERNATES_MISMATCH: "The sitemap's xhtml:link alternates disagree with the page's own hreflang tags.",
  CANONICAL_ONLY_IN_BODY: "rel=canonical appears only in <body>, where Google ignores it.",
  CANONICAL_CONFLICT: "More than one different canonical in <head>.",
  CANONICAL_MISSING: "Indexable sitemap pages without rel=canonical.",
  HREFLANG_ONLY_IN_BODY: "hreflang links appear only in <body>, where Google ignores them.",
  HREFLANG_INVALID_CODE: "hreflang values that are not valid language(-region) codes.",
  HREFLANG_CONFLICT: "One hreflang value points to two different URLs.",
  HREFLANG_TARGET_BROKEN: "hreflang points to pages that redirect, fail, are noindex or canonicalised elsewhere.",
  HREFLANG_NOT_RECIPROCAL: "Page A lists B as an alternate but B does not list A; Google ignores the pair.",
  HREFLANG_NO_SELF: "The page's hreflang set does not include the page itself.",
  HREFLANG_NO_X_DEFAULT: "No x-default alternate (optional, but recommended).",
  REDIRECT_LOOP: "Redirect loops.",
  REDIRECT_CHAIN: "Redirect chains of 2+ hops (Search Console may report them as redirect errors).",
  VARIANT_BAD_TARGET: "An http:// or trailing-slash variant ends somewhere other than the canonical URL.",
  MISSING_FROM_SITEMAP: "Indexable pages found by crawling links that the sitemap does not list.",
  FETCH_FAILED: "Requests that failed (timeout, DNS, TLS).",
};

export function groupIssues(issues) {
  const groups = new Map();
  for (const i of issues) {
    if (!groups.has(i.code)) groups.set(i.code, { code: i.code, severity: i.severity, items: [] });
    groups.get(i.code).items.push(i);
  }
  return [...groups.values()].sort((a, b) => ORDER[a.severity] - ORDER[b.severity] || b.items.length - a.items.length);
}

export function textReport(r, { examples = 5, color = false } = {}) {
  const c = (code, s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
  const sev = { error: c("31", "error  "), warning: c("33", "warning"), notice: c("36", "notice ") };
  const lines = [];
  lines.push(c("1", `hreflang-audit · ${r.site}`));
  lines.push(`sitemap ${r.sitemap}: ${r.sitemapFiles.length} file(s), ${r.sitemapUrls} URLs · ${r.pagesFetched} pages fetched`);
  lines.push("");
  const cov = Object.entries(r.coverage).sort((a, b) => b[1] - a[1]);
  if (cov.length) {
    lines.push(c("1", "Indexable sitemap pages per language"));
    const max = Math.max(...cov.map(([, n]) => n));
    for (const [lang, n] of cov) lines.push(`  ${lang.padEnd(14)} ${String(n).padStart(6)}${n < max ? c("33", `  (${max - n} fewer than ${cov[0][0]})`) : ""}`);
    lines.push("");
  }
  const groups = groupIssues(r.issues);
  if (!groups.length) lines.push(c("32", "No issues found."));
  for (const g of groups) {
    lines.push(`${sev[g.severity]} ${c("1", g.code)} × ${g.items.length}  ${EXPLAIN[g.code] || ""}`);
    for (const i of g.items.slice(0, examples)) lines.push(`    ${i.url}${i.detail ? `  — ${i.detail}` : ""}`);
    if (g.items.length > examples) lines.push(`    … ${g.items.length - examples} more`);
  }
  lines.push("");
  lines.push(`${r.counts.error} errors, ${r.counts.warning} warnings, ${r.counts.notice} notices`);
  return lines.join("\n");
}

export function markdownReport(r, { examples = 20 } = {}) {
  const md = [`# hreflang-audit: ${r.site}`, "", `Sitemap \`${r.sitemap}\`: ${r.sitemapFiles.length} file(s), ${r.sitemapUrls} URLs. Pages fetched: ${r.pagesFetched}.`, ""];
  md.push(`**${r.counts.error} errors, ${r.counts.warning} warnings, ${r.counts.notice} notices**`, "");
  const cov = Object.entries(r.coverage).sort((a, b) => b[1] - a[1]);
  if (cov.length) {
    md.push("## Pages per language", "", "| Language | Indexable pages |", "|---|---:|");
    for (const [l, n] of cov) md.push(`| ${l} | ${n} |`);
    md.push("");
  }
  for (const g of groupIssues(r.issues)) {
    md.push(`## ${g.severity}: ${g.code} (${g.items.length})`, "", EXPLAIN[g.code] || "", "");
    for (const i of g.items.slice(0, examples)) md.push(`- ${i.url}${i.detail ? ` — ${i.detail.replace(/\|/g, "\\|")}` : ""}`);
    if (g.items.length > examples) md.push(`- … ${g.items.length - examples} more`);
    md.push("");
  }
  return md.join("\n");
}
