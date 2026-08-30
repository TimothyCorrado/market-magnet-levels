// Server-only Yahoo chart fetcher with cookie/crumb session + backoff.
// Yahoo rate-limits anonymous requests from datacenter IPs (HTTP 429), so we
// reuse an authenticated session the same way the options fetcher does.

const BROWSER_HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0 Safari/537.36",
  Accept: "application/json,text/plain,*/*",
  "Accept-Language": "en-US,en;q=0.9",
};

let session: { cookie: string; crumb: string; ts: number } | null = null;
const SESSION_TTL = 20 * 60_000;

async function getSession() {
  if (session && Date.now() - session.ts < SESSION_TTL) return session;
  const cRes = await fetch("https://fc.yahoo.com/", { headers: BROWSER_HEADERS });
  const setCookie = cRes.headers.get("set-cookie") ?? "";
  const cookie = setCookie
    .split(",")
    .map((c) => c.split(";")[0].trim())
    .filter(Boolean)
    .join("; ");
  if (!cookie) throw new Error("Yahoo cookie missing");
  const crRes = await fetch("https://query2.finance.yahoo.com/v1/test/getcrumb", {
    headers: { ...BROWSER_HEADERS, Cookie: cookie },
  });
  const crumb = (await crRes.text()).trim();
  if (!crumb) throw new Error("Yahoo crumb empty");
  session = { cookie, crumb, ts: Date.now() };
  return session;
}

export async function fetchChart(symbol: string): Promise<any | null> {
  const path = `v8/finance/chart/${encodeURIComponent(symbol)}?interval=1m&range=1d`;
  let delay = 400;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const s = await getSession().catch(() => null);
      const url = `https://query2.finance.yahoo.com/${path}${s ? `&crumb=${encodeURIComponent(s.crumb)}` : ""}`;
      const res = await fetch(url, {
        headers: { ...BROWSER_HEADERS, ...(s ? { Cookie: s.cookie } : {}) },
      });
      console.warn(`[yahoo-chart] ${symbol} attempt ${attempt} status ${res.status} session ${s ? "yes" : "no"}`);
      if (res.ok) return await res.json();
      if (res.status === 401 || res.status === 403) session = null;
      if (res.status !== 429 && res.status < 500) return null;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, delay));
    delay *= 2;
  }
  return null;
}
