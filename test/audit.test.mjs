import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { audit } from "../src/audit.mjs";
import { extractSeo, validHreflang } from "../src/html.mjs";
import { parseSitemap } from "../src/sitemap.mjs";
import { submitIndexNow } from "../src/indexnow.mjs";
import { markdownReport, textReport } from "../src/report.mjs";
import { startFixture } from "./fixture-site.mjs";

let site;
let result;
before(async () => {
  site = await startFixture();
  result = await audit({ site: site.origin, followLinks: true, concurrency: 3 });
});
after(() => site.close());

const has = (code, suffix) => result.issues.some((i) => i.code === code && (!suffix || i.url.endsWith(suffix)));
const codesFor = (suffix) => result.issues.filter((i) => i.url.endsWith(suffix)).map((i) => i.code).sort();

test("reads a gzipped sitemap index and its children", () => {
  assert.equal(result.sitemapFiles.length, 3);
  assert.equal(result.sitemapUrls, 9);
});

test("a clean, reciprocal pair raises nothing but the sitemap-alternates mismatch", () => {
  assert.deepEqual(codesFor("/de/a"), []);
  assert.deepEqual(codesFor("/en/a"), ["SITEMAP_ALTERNATES_MISMATCH"]);
});

test("detects a missing return link", () => assert.ok(has("HREFLANG_NOT_RECIPROCAL", "/en/b")));
test("detects hreflang that points at a redirect", () => assert.ok(has("HREFLANG_TARGET_BROKEN", "/en/c")));

test("detects canonical and hreflang that only appear in <body>", () => {
  assert.ok(has("CANONICAL_ONLY_IN_BODY", "/en/d"));
  assert.ok(has("HREFLANG_ONLY_IN_BODY", "/en/d"));
});

test("detects noindex, 404 and redirecting sitemap URLs", () => {
  assert.ok(has("SITEMAP_URL_NOINDEX", "/en/e"));
  assert.ok(has("SITEMAP_URL_NOT_200", "/en/gone"));
  assert.ok(has("SITEMAP_URL_REDIRECTS", "/old"));
  assert.ok(has("REDIRECT_CHAIN", "/old"));
});

test("ignores tags inside HTML comments and flags invalid codes", () => {
  assert.ok(has("HREFLANG_INVALID_CODE", "/en/f"));
  assert.ok(!has("SITEMAP_URL_CANONICAL_ELSEWHERE", "/en/f"));
});

test("finds indexable pages missing from the sitemap, skipping assets", () => {
  assert.ok(has("MISSING_FROM_SITEMAP", "/en/orphan"));
  assert.ok(!result.issues.some((i) => i.url.endsWith(".css")));
});

test("probes trailing-slash variants for chains", () => assert.ok(has("REDIRECT_CHAIN", "/en/a/")));

test("counts indexable pages per language", () => {
  assert.equal(result.coverage.en, 3); // /en/a, /en/b, /en/c (en/f has an invalid self code)
  assert.equal(result.coverage.de, 1);
});

test("reports render", () => {
  const t = textReport(result);
  assert.match(t, /HREFLANG_NOT_RECIPROCAL × 1/);
  assert.match(markdownReport(result), /## error: /);
});

test("extractSeo handles attribute order, quotes and case", () => {
  const s = extractSeo(
    `<HEAD><LINK HREF='/x' REL=canonical><link href="/de" hrefLang="de" rel="alternate"><meta content="NOINDEX" name="robots"></HEAD><body><a href="/y#z">y</a></body>`,
    "https://e.com/p",
  );
  assert.equal(s.canonicals[0].href, "https://e.com/x");
  assert.equal(s.hreflangs[0].lang, "de");
  assert.equal(s.robots[0].content, "noindex");
  assert.equal(s.links[0], "https://e.com/y#z");
});

test("validHreflang", () => {
  for (const ok of ["en", "en-GB", "zh-Hant", "zh-Hant-TW", "es-419", "x-default", "pt-br"]) assert.ok(validHreflang(ok), ok);
  for (const bad of ["english", "en_GB", "uk-UA-x", ""]) assert.ok(!validHreflang(bad), bad);
});

test("parseSitemap decodes entities", () => {
  const { urls } = parseSitemap(`<urlset><url><loc>https://e.com/?a=1&amp;b=2</loc></url></urlset>`);
  assert.equal(urls[0].loc, "https://e.com/?a=1&b=2");
});

test("indexnow: verifies the key, sends only new or changed URLs, keeps state", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hla-"));
  const statePath = path.join(dir, "state.json");
  const sent = [];
  const post = async (endpoint, body) => (sent.push({ endpoint, body }), { status: 200 });
  const base = { site: site.origin, key: "indexnow-key-123", statePath, post };

  const first = await submitIndexNow(base);
  assert.equal(first.submitted, 9);
  assert.equal(sent[0].body.urlList.length, 9);
  assert.equal(sent[0].body.keyLocation, `${site.origin}/indexnow-key-123.txt`);
  assert.ok(first.stateSaved);

  const second = await submitIndexNow(base);
  assert.equal(second.submitted, 0);

  await assert.rejects(submitIndexNow({ ...base, key: "wrong-key-456" }), /key file/);
  fs.rmSync(dir, { recursive: true });
});
