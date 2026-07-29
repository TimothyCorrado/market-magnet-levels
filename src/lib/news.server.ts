// Market-moving news retrieval (server-only).
//
// Only credible financial / official sources are polled. There is no static
// or seeded headline list anywhere: when every feed fails we surface an
// explicit "unavailable" state instead of inventing news.

export type Pressure =
  | "bullish"
  | "bearish"
  | "mixed"
  | "volatility"
  | "limited";
export type Confidence = "high" | "medium" | "low";

export type NewsItem = {
  title: string;
  url: string;
  source: string;
  publishedAt: string; // ISO
  score: number;
  tags: string[];
  pressure: Pressure | null;
  confidence: Confidence | null;
  rationale: string | null;
};


type Feed = { source: string; url: string; official?: boolean };

const FEEDS: Feed[] = [
  { source: "Federal Reserve", url: "https://www.federalreserve.gov/feeds/press_all.xml", official: true },
  // Treasury and BLS do not expose a publicly fetchable RSS endpoint
  // (404 / 403), so their releases arrive via the wire services below.

  // CNBC section feeds (top news, economy, markets, technology)
  { source: "CNBC", url: "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=100003114" },
  { source: "CNBC", url: "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=20910258" },
  { source: "CNBC", url: "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=10000664" },
  { source: "CNBC", url: "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=19854910" },
];

const HEADERS: Record<string, string> = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  Accept: "application/rss+xml, application/xml, text/xml, */*",
};

/* ─────────────────────────── relevance filtering ────────────────────────── */

type Rule = { tag: string; weight: number; re: RegExp };

const RULES: Rule[] = [
  // Monetary policy
  { tag: "Fed", weight: 60, re: /\b(fomc|federal open market|federal reserve|powell|rate (cut|hike|decision)|interest rates?|beige book|dot plot|monetary policy)\b/i },
  // Inflation / macro prints
  { tag: "Inflation", weight: 55, re: /\b(cpi|consumer price index|ppi|producer price|pce|inflation)\b/i },
  { tag: "Jobs", weight: 55, re: /\b(nonfarm|non-farm|jobs report|payrolls?|unemployment rate|jobless claims|employment situation)\b/i },
  { tag: "Growth", weight: 45, re: /\b(gdp|retail sales|ism |consumer confidence|recession)\b/i },
  // Rates / treasury
  { tag: "Treasury", weight: 45, re: /\b(treasury|yields?|10-year|two-year|bond market|debt ceiling|auction)\b/i },
  // Policy / politics with market impact
  { tag: "Tariffs", weight: 55, re: /\b(tariffs?|trade (deal|war|policy)|import duties|export (ban|restriction|control)s?|sanctions)\b/i },
  { tag: "White House", weight: 40, re: /\b(white house|president trump|the president|executive order|congress passes|shutdown)\b/i },
  // Geopolitics
  { tag: "Geopolitics", weight: 45, re: /\b(wars?|missile|strike on|military|opec|oil prices? (surge|plunge)|china retaliat|taiwan|middle east|ukraine|russia|iran|israel)\b/i },
  // Mega-cap / AI / semis
  { tag: "Mega-cap", weight: 45, re: /\b(nvidia|microsoft|apple|amazon|meta platforms|\bmeta\b|alphabet|google|tesla|broadcom|\bamd\b)\b/i },
  { tag: "AI / Semis", weight: 40, re: /\b(ai chips?|artificial intelligence|semiconductor|chip (stocks?|sell-?off|breakthrough)|chipmakers?|data ?center capex)\b/i },
  // Index-level moves
  { tag: "Index", weight: 40, re: /\b(s&p 500|nasdaq|dow jones|(stock|equity|index) futures|stocks? (rally|slide|slump|jump|fall|drop|sink|surge)|sell-?off|wall street)\b/i },

];

const EARNINGS_RE = /\b(earnings|quarterly results|guidance|revenue beat|revenue miss|reports q[1-4])\b/i;

const NOISE_RE =
  /\b(op-?ed|opinion|commentary|analyst says|analysts? (say|see|raise|lower)|price target|top picks|best stocks|how to|watch live|podcast|jim cramer|cramer|mad money|here's why you should|newsletter|sponsored|your portfolio|your money|retirement|how (they|it) may fit|what it means for you|should you buy|etfs? to buy|personal finance|credit cards?|mortgage rates?|savings account|stocks making the biggest moves|how .* interpret|what to watch|things to know)\b/i;


// US-market relevance: purely foreign policy/market stories are excluded unless
// they involve the US via trade, tariffs, or the Fed.
const FOREIGN_ONLY_RE =
  /\b(singapore|japan|india|australia|brazil|south korea|indonesia|thailand|malaysia|vietnam|philippines|new zealand|south africa|nigeria|turkey|argentina|mexico'?s)\b/i;
const US_RELEVANT_RE =
  /\b(u\.?s\.?|american|wall street|fed|fomc|powell|treasury|tariffs?|trade (deal|war)|export (ban|restriction|control)s?|s&p|nasdaq|dow)\b/i;


function scoreHeadline(title: string, official: boolean): { score: number; tags: string[] } {
  if (NOISE_RE.test(title)) return { score: 0, tags: [] };
  if (FOREIGN_ONLY_RE.test(title) && !US_RELEVANT_RE.test(title)) return { score: 0, tags: [] };

  let score = 0;
  const tags: string[] = [];
  for (const r of RULES) {
    if (r.re.test(title)) {
      score += r.weight;
      tags.push(r.tag);
    }
  }
  // Mega-cap news only counts when it is earnings//policy grade, not any mention.
  if (tags.length === 1 && tags[0] === "Mega-cap" && !EARNINGS_RE.test(title)) score -= 20;
  if (EARNINGS_RE.test(title) && tags.includes("Mega-cap")) score += 20;
  if (official) score += 25;
  return { score, tags };
}

const MIN_SCORE = 40;

/* ────────────────────────────── RSS parsing ─────────────────────────────── */

function decode(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;|&#x27;/gi, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .trim();
}

function pick(block: string, tag: string): string {
  const m = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, "i"));
  return m ? decode(m[1]) : "";
}

function parseFeed(xml: string, feed: Feed): NewsItem[] {
  const blocks = xml.match(/<(item|entry)\b[\s\S]*?<\/\1>/gi) ?? [];
  const out: NewsItem[] = [];
  for (const b of blocks) {
    const title = pick(b, "title");
    if (!title) continue;
    let url = pick(b, "link");
    if (!url) {
      const href = b.match(/<link[^>]*href="([^"]+)"/i);
      url = href ? href[1] : "";
    }
    const dateRaw = pick(b, "pubDate") || pick(b, "published") || pick(b, "updated") || pick(b, "dc:date");
    const d = dateRaw ? new Date(dateRaw) : null;
    if (!d || !isFinite(d.getTime())) continue;
    const { score, tags } = scoreHeadline(title, !!feed.official);
    if (score < MIN_SCORE) continue;
    out.push({
      title,
      url,
      source: feed.source,
      publishedAt: d.toISOString(),
      score,
      tags,
      pressure: null,
      confidence: null,
      rationale: null,
    });

  }
  return out;
}

function normalizeKey(t: string): string {
  return t.toLowerCase().replace(/[^a-z0-9 ]/g, "").split(/\s+/).slice(0, 8).join(" ");
}

const MAX_AGE_MS = 24 * 3600_000;

export async function fetchMarketNews(): Promise<NewsItem[]> {
  const results = await Promise.allSettled(
    FEEDS.map(async (f) => {
      const res = await fetch(f.url, { headers: HEADERS });
      if (!res.ok) throw new Error(`${f.source} HTTP ${res.status}`);
      return parseFeed(await res.text(), f);
    }),
  );
  const ok = results.filter((r) => r.status === "fulfilled") as PromiseFulfilledResult<NewsItem[]>[];
  if (ok.length === 0) throw new Error("All news providers unavailable");

  const cutoff = Date.now() - MAX_AGE_MS;
  const seen = new Set<string>();
  const items: NewsItem[] = [];
  for (const item of ok.flatMap((r) => r.value)) {
    if (new Date(item.publishedAt).getTime() < cutoff) continue;
    const key = normalizeKey(item.title);
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(item);
  }
  // Keep the highest-impact stories, then present them newest first.
  items.sort((a, b) => b.score - a.score || b.publishedAt.localeCompare(a.publishedAt));
  const top = items.slice(0, 6);
  top.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  return top;
}
