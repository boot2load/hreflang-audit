// A tiny two-language site with one deliberate mistake per page.
import http from "node:http";
import { gzipSync } from "node:zlib";

const page = ({ head = "", body = "" } = {}) =>
  `<!doctype html><html><head><meta charset="utf-8">${head}</head><body>${body}</body></html>`;
const can = (href) => `<link rel="canonical" href="${href}">`;
const alt = (lang, href) => `<link rel="alternate" hreflang="${lang}" href="${href}">`;

export function startFixture() {
  let O = "";
  const routes = {
    "/en/a": () => page({ head: can(`${O}/en/a`) + alt("en", `${O}/en/a`) + alt("de", `${O}/de/a`) + alt("x-default", `${O}/en/a`), body: `<a href="/en/orphan">x</a><a href="/style.css">css</a>` }),
    "/de/a": () => page({ head: can(`${O}/de/a`) + alt("en", `${O}/en/a`) + alt("de", `${O}/de/a`) + alt("x-default", `${O}/en/a`) }),
    "/en/b": () => page({ head: can(`${O}/en/b`) + alt("en", `${O}/en/b`) + alt("de", `${O}/de/b`) }),
    "/de/b": () => page({ head: can(`${O}/de/b`) + alt("de", `${O}/de/b`) }),
    "/en/c": () => page({ head: can(`${O}/en/c`) + alt("en", `${O}/en/c`) + alt("de", `${O}/de/c`) }),
    "/de/c2": () => page({ head: can(`${O}/de/c2`) }),
    // Streamed metadata: tags end up after </head>.
    "/en/d": () => page({ body: can(`${O}/en/d`) + alt("en", `${O}/en/d`) }),
    "/en/e": () => page({ head: `<meta name="robots" content="noindex, follow">` + can(`${O}/en/e`) }),
    "/en/f": () => page({ head: can(`${O}/en/f`) + alt("english", `${O}/en/f`) + `<!-- ${can(`${O}/elsewhere`)} -->` }),
    "/en/orphan": () => page({ head: can(`${O}/en/orphan`) }),
    "/en/a-tmp": { redirect: "/en/a", status: 308 },
    "/en/a/": { redirect: "/en/a-tmp", status: 301 },
    "/old": { redirect: "/old2", status: 301 },
    "/old2": { redirect: "/en/a", status: 308 },
    "/de/c": { redirect: "/de/c2", status: 301 },
    "/indexnow-key-123.txt": { text: "indexnow-key-123" },
    "/sitemap.xml": () =>
      `<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap><loc>${O}/sm-1.xml.gz</loc></sitemap><sitemap><loc>${O}/sm-2.xml</loc></sitemap></sitemapindex>`,
    "/sm-1.xml.gz": { gz: () => urlset(["/en/a", "/de/a", "/en/b", "/en/c"]) },
    "/sm-2.xml": () => urlset(["/en/d", "/en/e", "/en/f", "/en/gone", "/old"]),
  };
  const urlset = (paths) =>
    `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">${paths
      .map(
        (p) =>
          `<url><loc>${O}${p}</loc><lastmod>2026-12-01</lastmod>${
            p === "/en/a"
              ? `<xhtml:link rel="alternate" hreflang="en" href="${O}/en/a"/><xhtml:link rel="alternate" hreflang="de" href="${O}/de/a"/><xhtml:link rel="alternate" hreflang="fr" href="${O}/fr/a"/><xhtml:link rel="alternate" hreflang="x-default" href="${O}/en/a"/>`
              : ""
          }</url>`,
      )
      .join("")}</urlset>`;

  const server = http.createServer((req, res) => {
    const path = new URL(req.url, O).pathname;
    const r = routes[path];
    if (!r) {
      // Generic trailing-slash normalisation, one hop.
      if (path.length > 1 && path.endsWith("/")) {
        res.writeHead(308, { location: path.slice(0, -1) });
        return res.end();
      }
      res.writeHead(404, { "content-type": "text/html" });
      return res.end("not found");
    }
    if (typeof r === "function") {
      const out = r();
      res.writeHead(200, { "content-type": out.startsWith("<?xml") ? "application/xml" : "text/html; charset=utf-8" });
      return res.end(out);
    }
    if (r.redirect) {
      res.writeHead(r.status, { location: r.redirect });
      return res.end();
    }
    if (r.text) {
      res.writeHead(200, { "content-type": "text/plain" });
      return res.end(r.text);
    }
    if (r.gz) {
      res.writeHead(200, { "content-type": "application/gzip" });
      return res.end(gzipSync(r.gz()));
    }
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      O = `http://127.0.0.1:${server.address().port}`;
      resolve({ origin: O, close: () => new Promise((r) => server.close(r)) });
    }),
  );
}
