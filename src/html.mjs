// Minimal, dependency-free extraction of the SEO tags that matter for indexing.
// It is not a full HTML parser: it scans <link> and <meta> tags and notes
// whether each one sits inside <head>, because Google ignores rel=canonical
// and hreflang annotations that appear in <body>.

const ATTR = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

export function decodeEntities(s) {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)));
}

export function parseAttrs(tag) {
  const body = tag.replace(/^<\w+/, "").replace(/\/?>$/, "");
  const out = {};
  for (const m of body.matchAll(ATTR)) {
    const name = m[1].toLowerCase();
    const raw = m[2] ?? m[3] ?? m[4] ?? "";
    if (!(name in out)) out[name] = decodeEntities(raw);
  }
  return out;
}

/** Strip comments, scripts and styles so tags inside them are not counted. */
function stripNoise(html) {
  return html
    .replace(/<!--[\s\S]*?-->/g, (m) => " ".repeat(m.length))
    .replace(/<(script|style|template|noscript)\b[\s\S]*?<\/\1\s*>/gi, (m) => " ".repeat(m.length));
}

/**
 * @param {string} html
 * @param {string} pageUrl  absolute URL, used to resolve relative hrefs
 */
export function extractSeo(html, pageUrl) {
  const clean = stripNoise(html);
  const headEnd = (() => {
    const i = clean.search(/<\/head\s*>|<body[\s>]/i);
    return i < 0 ? clean.length : i;
  })();

  const abs = (href) => {
    try {
      return new URL(href, pageUrl).href;
    } catch {
      return null;
    }
  };

  const canonicals = [];
  const hreflangs = [];
  const robots = [];
  const links = [];

  for (const m of clean.matchAll(/<(link|meta|a)\b[^>]*>/gi)) {
    const tagName = m[1].toLowerCase();
    const a = parseAttrs(m[0]);
    const inHead = m.index < headEnd;
    if (tagName === "a") {
      if (a.href && !/^(#|mailto:|tel:|javascript:)/i.test(a.href)) {
        const u = abs(a.href);
        if (u) links.push(u);
      }
      continue;
    }
    if (tagName === "link") {
      const rel = (a.rel || "").toLowerCase().split(/\s+/);
      if (rel.includes("canonical") && a.href) canonicals.push({ href: abs(a.href), inHead });
      if (rel.includes("alternate") && a.hreflang && a.href)
        hreflangs.push({ lang: a.hreflang, href: abs(a.href), inHead });
      continue;
    }
    // meta
    const name = (a.name || "").toLowerCase();
    if ((name === "robots" || name === "googlebot") && a.content != null)
      robots.push({ name, content: a.content.toLowerCase(), inHead });
  }

  return { canonicals, hreflangs, robots, links };
}

export function isNoindex(seo, xRobotsTag) {
  const fromMeta = seo.robots.some((r) => /\b(noindex|none)\b/.test(r.content));
  const fromHeader = /\b(noindex|none)\b/i.test(xRobotsTag || "");
  return fromMeta || fromHeader;
}

// BCP 47 subset accepted by Google for hreflang: language, optional script,
// optional region, or the special value x-default.
const HREFLANG = /^(x-default|[a-z]{2,3}(-[a-z]{4})?(-([a-z]{2}|\d{3}))?)$/i;
export function validHreflang(code) {
  return HREFLANG.test(code);
}
