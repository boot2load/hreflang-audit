export const USER_AGENTS = {
  googlebot:
    "Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
  bingbot: "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
  browser:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A fetch wrapper with a fixed user agent, timeout and retry on 429/5xx. */
export function makeFetcher({ userAgent, timeoutMs = 20000, retries = 3, delayMs = 0 } = {}) {
  async function once(url, opts = {}) {
    for (let attempt = 0; ; attempt++) {
      if (delayMs) await sleep(delayMs);
      try {
        const res = await fetch(url, {
          redirect: "manual",
          headers: { "user-agent": userAgent, accept: "text/html,application/xml;q=0.9,*/*;q=0.8" },
          signal: AbortSignal.timeout(timeoutMs),
          ...opts,
        });
        if ((res.status === 429 || res.status >= 500) && attempt < retries) {
          await res.arrayBuffer().catch(() => {});
          const ra = Number(res.headers.get("retry-after"));
          await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra, 30) * 1000 : 1000 * 2 ** attempt);
          continue;
        }
        return res;
      } catch (e) {
        if (attempt >= retries) throw e;
        await sleep(1000 * 2 ** attempt);
      }
    }
  }

  /** Follow redirects by hand so the whole chain is recorded. */
  async function follow(url, { maxHops = 10, readBody = true } = {}) {
    const chain = [];
    let current = url;
    for (let hop = 0; hop <= maxHops; hop++) {
      const res = await once(current);
      const loc = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && loc) {
        await res.arrayBuffer().catch(() => {});
        const next = new URL(loc, current).href;
        chain.push({ url: current, status: res.status, location: next });
        if (chain.some((c) => c.url === next)) return { url, chain, loop: true, status: res.status };
        current = next;
        continue;
      }
      const type = res.headers.get("content-type") || "";
      const body = readBody && /html|xml/i.test(type) ? await res.text() : (await res.arrayBuffer(), "");
      return {
        url,
        finalUrl: current,
        chain,
        status: res.status,
        contentType: type,
        xRobotsTag: res.headers.get("x-robots-tag") || "",
        body,
      };
    }
    return { url, chain, tooManyRedirects: true, status: 0 };
  }

  async function raw(url) {
    let current = url;
    for (let hop = 0; hop < 10; hop++) {
      const res = await once(current);
      const loc = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && loc) {
        await res.arrayBuffer().catch(() => {});
        current = new URL(loc, current).href;
        continue;
      }
      return { status: res.status, headers: res.headers, body: Buffer.from(await res.arrayBuffer()) };
    }
    throw new Error(`too many redirects for ${url}`);
  }

  return { once, follow, raw };
}

/** Run `worker` over `items` with at most `limit` in flight. */
export async function pool(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  async function run() {
    while (next < items.length) {
      const i = next++;
      results[i] = await worker(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}
