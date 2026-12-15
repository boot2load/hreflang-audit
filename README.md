# hreflang-audit

Check that a multilingual site's **sitemap, canonicals and hreflang tags agree with each other**, the way Googlebot sees them. One command, zero dependencies, CI-friendly exit codes.

```
npx github:boot2load/hreflang-audit audit example.com
```

Multilingual sites lose indexing quietly. A page translated into several languages can stay out of Google for months. The cause is usually one of a handful of mistakes that no browser shows you:

- **hreflang without a return link.** If `/en/page` lists `/de/page` but `/de/page` does not list `/en/page`, Google ignores the pair.
- **hreflang or canonical in `<body>`.** Google only reads them in `<head>`. Frameworks that stream metadata can push the tags past `</head>` for some user agents. Next.js App Router does this, for example.
- **Alternates that redirect, 404, are `noindex`, or canonicalise somewhere else.**
- **Sitemap URLs that redirect, are `noindex`, or point their canonical elsewhere.** These are wasted crawl budget and mixed signals.
- **Redirect chains** on `http://` and trailing-slash variants. Search Console reports them as "Redirect error".
- **Uneven languages.** 400 English pages but 372 French ones, and nobody noticed.

## What it does

1. Reads your sitemap, including sitemap indexes, gzipped files and `xhtml:link` alternates.
2. Fetches every listed URL, and every hreflang target those pages mention, as **Googlebot** by default. It follows redirects by hand so whole chains are recorded.
3. Optionally crawls internal links (`--follow-links`) to find indexable pages the sitemap forgot.
4. Probes `http://` and trailing-slash variants of a sample of URLs.
5. Prints a grouped report and a per-language page count. It can also write JSON and Markdown.

```
hreflang-audit · https://example.com
sitemap https://example.com/sitemap.xml: 3 file(s), 1172 URLs · 1200 pages fetched

Indexable sitemap pages per language
  en                400
  de                400
  fr                372  (28 fewer than en)

error   HREFLANG_NOT_RECIPROCAL × 28  Page A lists B as an alternate but B does not list A; Google ignores the pair.
    https://example.com/en/guide  — fr → https://example.com/fr/guide does not link back
    …
warning REDIRECT_CHAIN × 2  Redirect chains of 2+ hops (Search Console may report them as redirect errors).
    http://example.com/blog/  — 2 hops: 301 → 308 → 200 ending at https://example.com/blog

28 errors, 2 warnings, 0 notices
```

## Usage

Requires Node.js 18.17 or newer.

```sh
# one-off
npx github:boot2load/hreflang-audit audit example.com

# or clone and run
git clone https://github.com/boot2load/hreflang-audit && cd hreflang-audit
./bin/hreflang-audit.mjs audit example.com --follow-links --md report.md
```

| Option | Default | |
|---|---|---|
| `--sitemap <url>` | `<site>/sitemap.xml` | sitemap or sitemap index |
| `--follow-links` | off | crawl internal links to find pages missing from the sitemap |
| `--max-pages <n>` | 20000 | stop queueing after n pages |
| `--concurrency <n>` | 4 | parallel requests; be kind to your server |
| `--delay <ms>` | 0 | pause before each request |
| `--ua <name\|string>` | `googlebot` | `googlebot`, `bingbot`, `browser`, or any user agent |
| `--variants <n>` | 25 | how many URLs to probe with `http://` and trailing-slash variants |
| `--json <file>` / `--md <file>` | | write the full result |
| `--fail-on <level>` | `error` | exit 1 on `error`, `warning`, or `never` |

Run it twice, with `--ua googlebot` and `--ua browser`, if you suspect your framework serves bots and browsers different `<head>` content.

### Checks

| Code | Severity |
|---|---|
| `SITEMAP_URL_NOT_200`, `SITEMAP_URL_REDIRECTS`, `SITEMAP_URL_NOINDEX`, `SITEMAP_URL_CANONICAL_ELSEWHERE` | error |
| `SITEMAP_TOO_LARGE` (over 50,000 URLs or 50 MB), `SITEMAP_WRONG_HOST`, `SITEMAP_FETCH_FAILED` | error |
| `CANONICAL_ONLY_IN_BODY`, `CANONICAL_CONFLICT` | error |
| `HREFLANG_ONLY_IN_BODY`, `HREFLANG_NOT_RECIPROCAL`, `HREFLANG_TARGET_BROKEN`, `HREFLANG_CONFLICT`, `HREFLANG_INVALID_CODE` | error |
| `REDIRECT_LOOP`, `VARIANT_BAD_TARGET`, `FETCH_FAILED` | error |
| `HREFLANG_NO_SELF`, `REDIRECT_CHAIN`, `SITEMAP_ALTERNATES_MISMATCH`, `MISSING_FROM_SITEMAP`, `CANONICAL_MISSING`, `SITEMAP_DUPLICATE_URL` | warning |
| `HREFLANG_NO_X_DEFAULT` | notice |

Tags inside HTML comments, `<script>`, `<template>` and `<noscript>` are ignored, as a search engine would.

### In CI

```yaml
# .github/workflows/seo.yml
on:
  schedule: [{ cron: "0 6 * * 1" }]
  workflow_dispatch:
jobs:
  hreflang:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: npx -y github:boot2load/hreflang-audit audit example.com --md report.md
      - if: always()
        run: cat report.md >> "$GITHUB_STEP_SUMMARY"
```

## IndexNow

[IndexNow](https://www.indexnow.org) tells Bing, Yandex, Naver, Seznam and others about new or changed URLs straight away. Google does not take part. The `indexnow` command sends only the sitemap URLs that are new, or whose `<lastmod>` changed, since the last run:

```sh
# 1. host your key at https://example.com/<key>.txt (the file contains just the key)
# 2. send
hreflang-audit indexnow example.com --key <key> --dry-run
hreflang-audit indexnow example.com --key <key>            # remembers what was sent in .indexnow-state.json
hreflang-audit indexnow example.com --key <key> --all      # resend everything
```

It checks that the key file is live before sending, batches 10,000 URLs per request, and updates the state file only when every endpoint accepted the batch. The default endpoint is `api.indexnow.org`, which shares submissions with every participating engine. Add `--endpoint bing --endpoint yandex` to send to them directly as well.

## As a library

```js
import { audit } from "hreflang-audit";
import { markdownReport } from "hreflang-audit/report";

const result = await audit({ site: "https://example.com", followLinks: true });
console.log(result.counts, result.coverage);
```

## Limits

- It reads HTML as served. It does not run JavaScript, and neither does Google's first pass.
- It checks consistency, not whether Google has actually indexed a page. Search Console's Page indexing report and URL Inspection answer that.
- Respect other people's servers: audit sites you run, keep concurrency low, and use `--delay` on small hosts.

## License

MIT
