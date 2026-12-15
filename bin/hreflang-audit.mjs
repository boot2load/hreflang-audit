#!/usr/bin/env node
import fs from "node:fs";
import { parseArgs } from "node:util";
import { audit } from "../src/audit.mjs";
import { submitIndexNow } from "../src/indexnow.mjs";
import { markdownReport, textReport } from "../src/report.mjs";

const HELP = `hreflang-audit — check that a multilingual site's sitemap, canonicals and hreflang
agree with each other, the way a search engine sees them.

Usage
  hreflang-audit audit <site> [options]
  hreflang-audit indexnow <site> --key <key> [options]

audit options
  --sitemap <url>        sitemap or sitemap index (default <site>/sitemap.xml)
  --follow-links         also crawl internal links to find pages missing from the sitemap
  --max-pages <n>        stop queueing after n pages (default 20000)
  --concurrency <n>      parallel requests (default 4)
  --delay <ms>           pause before each request (default 0)
  --ua <name|string>     googlebot (default), bingbot, browser, or a literal user agent
  --variants <n>         probe http:// and trailing-slash variants of n URLs (default 25)
  --json <file>          write the full result as JSON
  --md <file>            write a Markdown report
  --examples <n>         examples per issue in the console report (default 5)
  --fail-on <level>      exit 1 on error (default), warning, or never

indexnow options
  --key <key>            your IndexNow key; <site>/<key>.txt must serve it
  --key-location <url>   if the key file lives elsewhere on the host
  --sitemap <url>        default <site>/sitemap.xml
  --state <file>         remembers what was sent (default .indexnow-state.json)
  --all                  submit every sitemap URL, not only new or changed ones
  --endpoint <name|url>  indexnow (default), bing, yandex, naver, seznam; repeatable
  --dry-run              show what would be sent
`;

const { values: v, positionals: pos } = parseArgs({
  allowPositionals: true,
  options: {
    sitemap: { type: "string" },
    "follow-links": { type: "boolean" },
    "max-pages": { type: "string" },
    concurrency: { type: "string" },
    delay: { type: "string" },
    ua: { type: "string" },
    variants: { type: "string" },
    json: { type: "string" },
    md: { type: "string" },
    examples: { type: "string" },
    "fail-on": { type: "string" },
    key: { type: "string" },
    "key-location": { type: "string" },
    state: { type: "string" },
    all: { type: "boolean" },
    endpoint: { type: "string", multiple: true },
    "dry-run": { type: "boolean" },
    help: { type: "boolean", short: "h" },
  },
});

const [cmd, siteArg] = pos;
if (v.help || !cmd || !siteArg) {
  process.stdout.write(HELP);
  process.exit(v.help ? 0 : 2);
}
const site = /^https?:\/\//.test(siteArg) ? siteArg : `https://${siteArg}`;
const log = (m) => process.stderr.write(`${m}\n`);
const num = (s, d) => (s === undefined ? d : Number(s));

try {
  if (cmd === "audit") {
    const r = await audit({
      site,
      sitemap: v.sitemap,
      followLinks: v["follow-links"],
      maxPages: num(v["max-pages"]),
      concurrency: num(v.concurrency),
      delayMs: num(v.delay, 0),
      userAgent: v.ua,
      variants: num(v.variants),
      log,
    });
    console.log(textReport(r, { examples: num(v.examples, 5), color: process.stdout.isTTY }));
    if (v.json) fs.writeFileSync(v.json, JSON.stringify(r, null, 1));
    if (v.md) fs.writeFileSync(v.md, markdownReport(r));
    const failOn = v["fail-on"] || "error";
    const fail = failOn === "never" ? false : failOn === "warning" ? r.counts.error + r.counts.warning > 0 : r.counts.error > 0;
    process.exit(fail ? 1 : 0);
  } else if (cmd === "indexnow") {
    if (!v.key) throw new Error("--key is required");
    const r = await submitIndexNow({
      site,
      key: v.key,
      keyLocation: v["key-location"],
      sitemap: v.sitemap,
      statePath: v.state || ".indexnow-state.json",
      all: v.all,
      endpoints: v.endpoint,
      dryRun: v["dry-run"],
      log,
    });
    console.log(`${r.submitted} URL(s) ${v["dry-run"] ? "would be" : ""} submitted${r.stateSaved ? "; state saved" : ""}`);
    for (const x of r.results) console.log(`  ${x.endpoint} ${x.count} → ${x.status}`);
    process.exit(r.results.some((x) => typeof x.status === "number" && x.status >= 300) ? 1 : 0);
  } else {
    process.stdout.write(HELP);
    process.exit(2);
  }
} catch (e) {
  log(`hreflang-audit: ${e.message || e}`);
  process.exit(2);
}
