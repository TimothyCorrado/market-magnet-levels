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
  await classifyPressure(top);
  return top;
}

/* ───────────────────── market-pressure classification ────────────────────── */
// Semantic (not keyword) assessment of the likely immediate pressure on
// SPY / SPX / QQQ. Runs through the Lovable AI gateway; on any failure the
// items simply keep `pressure: null` and the UI omits the badge rather than
// guessing.

const PRESSURES: Pressure[] = ["bullish", "bearish", "mixed", "volatility", "limited"];
const CONFIDENCES: Confidence[] = ["high", "medium", "low"];

const SYSTEM_PROMPT = `You assess how financial headlines are likely to pressure US equity indices (SPY, SPX, QQQ) in the immediate term.

Reason about the MEANING and transmission mechanism of the event — economic impact, earnings impact, interest rates, inflation expectations, treasury yields, energy prices, semiconductors, AI capex, consumer spending, financial conditions, geopolitical risk, broad risk sentiment. Never classify from the mere presence of a word like "tariffs", "inflation", "NVIDIA", "Trump" or "earnings".

Labels:
- bullish: better-than-expected earnings/guidance, more accommodative Fed, inflation cooling more than expected, strong growth without inflation worry, tariffs removed, positive trade deals, major AI investment.
- bearish: escalating war, new tariffs, export restrictions, geopolitical oil spikes, weak guidance, hotter inflation, unexpected hikes, major tech selloffs, worsening recession fears.
- mixed: conflicting implications (earnings beat but guidance cut, strong jobs raising rate fears, good GDP with rising inflation, mixed Fed messaging).
- volatility: a pending, not-yet-known outcome (FOMC decision, CPI release, NFP, major after-close earnings, Fed press conference).
- limited: CEO interviews, product announcements, minor company news, opinion, anything unlikely to move the indices.

Rules: prefer "mixed" or "volatility" whenever the outcome depends heavily on interpretation. If confidence would be low, do NOT assign bullish or bearish — use mixed, volatility or limited. Never guarantee direction.

Confidence: high = well-established historical relationship; medium = context dependent; low = unclear or conflicting.

Reply with JSON only: {"items":[{"i":0,"pressure":"bearish","confidence":"high","why":"one short neutral sentence, max 15 words, hedged with may/could"}]} — one entry per input index, same order.`;

async function classifyPressure(items: NewsItem[]): Promise<void> {
  const key = process.env.LOVABLE_API_KEY;
  if (!key || items.length === 0) return;

  try {
    const res = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "google/gemini-3-flash-preview",
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          {
            role: "user",
            content: JSON.stringify(
              items.map((n, i) => ({ i, title: n.title, source: n.source, publishedAt: n.publishedAt })),
            ),
          },
        ],
      }),
    });
    if (!res.ok) return;
    const json = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const raw = json.choices?.[0]?.message?.content ?? "";
    const m = raw.match(/\{[\s\S]*\}/);
    if (!m) return;
    const parsed = JSON.parse(m[0]) as {
      items?: { i?: number; pressure?: string; confidence?: string; why?: string }[];
    };
    for (const r of parsed.items ?? []) {
      const idx = typeof r.i === "number" ? r.i : -1;
      const target = items[idx];
      if (!target) continue;
      const p = String(r.pressure ?? "").toLowerCase() as Pressure;
      let c = String(r.confidence ?? "").toLowerCase() as Confidence;
      if (!PRESSURES.includes(p)) continue;
      if (!CONFIDENCES.includes(c)) c = "low";
      // Guardrail: low-confidence directional calls are downgraded, never shown.
      const pressure: Pressure = c === "low" && (p === "bullish" || p === "bearish") ? "mixed" : p;
      target.pressure = pressure;
      target.confidence = c;
      const why = (r.why ?? "").trim();
      target.rationale = why ? why.slice(0, 160) : null;
    }
  } catch {
    // Leave items unclassified — the card renders without badges.
  }
}

