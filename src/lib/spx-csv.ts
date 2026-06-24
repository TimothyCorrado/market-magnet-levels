// SPX CSV Upload Parser
// ---------------------
// Accepts a user-uploaded SPX options chain CSV and produces an OptionsData
// object that the rest of the pipeline (computeGEX, useSpxConfirmation, etc.)
// can consume identically to CBOE / Yahoo feeds.
//
// Expected columns (case-insensitive, order-flexible):
//   Expiration   — ISO date YYYY-MM-DD or MM/DD/YYYY
//   Strike       — number
//   Call OI, Put OI
//   Call IV, Put IV         (decimal: 0.18 = 18%)
//   Call Gamma, Put Gamma   (per-share, dimensionless)
//   Call Volume, Put Volume
//
// Never invents missing data — blanks become 0. If the file has no usable
// rows, parse throws and the caller surfaces "SPX data unavailable".

import type { OptionsData, OIStats, StrikeRow, RawOptionSample } from "@/lib/options.functions";

export type SpxCsvParseResult = {
  data: OptionsData;
  rowCount: number;
  expirations: string[];
  uploadedAt: string;
  fileName: string;
};

const HEADER_ALIASES: Record<string, string> = {
  expiration: "expiration",
  exp: "expiration",
  expiry: "expiration",
  expirationdate: "expiration",
  strike: "strike",
  k: "strike",
  calloi: "callOI",
  callopeninterest: "callOI",
  putoi: "putOI",
  putopeninterest: "putOI",
  calliv: "callIV",
  putiv: "putIV",
  callgamma: "callGamma",
  putgamma: "putGamma",
  callvolume: "callVol",
  callvol: "callVol",
  putvolume: "putVol",
  putvol: "putVol",
};

const REQUIRED = [
  "expiration",
  "strike",
  "callOI",
  "putOI",
  "callIV",
  "putIV",
  "callGamma",
  "putGamma",
  "callVol",
  "putVol",
] as const;

function normHeader(h: string): string | null {
  const k = h.trim().toLowerCase().replace(/[\s_\-]+/g, "");
  return HEADER_ALIASES[k] ?? null;
}

function normExp(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  // ISO YYYY-MM-DD
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  // MM/DD/YYYY or M/D/YYYY
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (m) return `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  // YYYY/MM/DD
  m = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(s);
  if (m) return `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
  return null;
}

function num(raw: string | undefined): number {
  if (raw == null) return 0;
  const t = raw.trim().replace(/[, $]/g, "");
  if (!t || t === "-" || t.toLowerCase() === "n/a") return 0;
  const n = Number(t);
  return isFinite(n) ? n : 0;
}

// Minimal CSV splitter that respects double-quoted fields.
function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQ) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') {
        inQ = false;
      } else cur += c;
    } else {
      if (c === '"') inQ = true;
      else if (c === ",") {
        out.push(cur);
        cur = "";
      } else cur += c;
    }
  }
  out.push(cur);
  return out;
}

export function parseSpxCsv(text: string, fileName = "spx-upload.csv", spotPrice = 0): SpxCsvParseResult {
  const lines = text
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length < 2) throw new Error("CSV is empty or missing a header row.");

  const headers = parseCsvLine(lines[0]).map(normHeader);
  const missing = REQUIRED.filter((r) => !headers.includes(r));
  if (missing.length) {
    throw new Error(`CSV missing required columns: ${missing.join(", ")}`);
  }

  type Row = Record<(typeof REQUIRED)[number], string>;
  const rows: Row[] = [];
  for (let i = 1; i < lines.length; i++) {
    const cells = parseCsvLine(lines[i]);
    const r: Partial<Row> = {};
    headers.forEach((h, idx) => {
      if (h) (r as any)[h] = cells[idx] ?? "";
    });
    if (r.strike && r.expiration) rows.push(r as Row);
  }
  if (!rows.length) throw new Error("CSV has no parseable data rows.");

  // Group by expiration.
  const byExp = new Map<string, Map<number, StrikeRow>>();
  for (const r of rows) {
    const exp = normExp(r.expiration);
    if (!exp) continue;
    const strike = num(r.strike);
    if (!strike) continue;
    let strikes = byExp.get(exp);
    if (!strikes) {
      strikes = new Map();
      byExp.set(exp, strikes);
    }
    let sr = strikes.get(strike);
    if (!sr) {
      sr = {
        strike,
        callOI: 0, putOI: 0, callVol: 0, putVol: 0,
        callIV: 0, putIV: 0, callGamma: 0, putGamma: 0,
        callGammaScore: 0, putGammaScore: 0,
        totalOI: 0, combinedGammaScore: 0, callMid: 0, putMid: 0,
      };
      strikes.set(strike, sr);
    }
    sr.callOI += num(r.callOI);
    sr.putOI += num(r.putOI);
    sr.callVol += num(r.callVol);
    sr.putVol += num(r.putVol);
    sr.callIV = num(r.callIV) || sr.callIV;
    sr.putIV = num(r.putIV) || sr.putIV;
    sr.callGamma = num(r.callGamma) || sr.callGamma;
    sr.putGamma = num(r.putGamma) || sr.putGamma;
  }

  const todayIso = new Date().toISOString().slice(0, 10);
  const expirations = Array.from(byExp.keys())
    .filter((e) => e >= todayIso)
    .sort();
  if (!expirations.length) throw new Error("CSV has no future expirations.");

  const primaryExp = expirations[0];
  const strikeMap = byExp.get(primaryExp)!;
  // Merge ALL expirations' strikes into a single chain (mirrors CBOE behaviour
  // where computeGEX consumes the active expiration; multi-exp matrix re-fetches
  // per expiration via fetchCboeSpxChain — here we expose the primary only).
  // We expose the merged primary expiration here; the matrix shows it as 0DTE.
  const strikes = Array.from(strikeMap.values())
    .map((s) => {
      s.callGammaScore = s.callOI * s.callGamma * 100;
      s.putGammaScore = s.putOI * s.putGamma * 100;
      s.totalOI = s.callOI + s.putOI;
      s.combinedGammaScore = s.callGammaScore + s.putGammaScore;
      return s;
    })
    .sort((a, b) => a.strike - b.strike);

  // Best-effort spot: caller may pass current SPX spot. Otherwise pick the
  // strike with the largest total OI as a midpoint approximation.
  const spot = spotPrice && isFinite(spotPrice) && spotPrice > 0
    ? spotPrice
    : (strikes.slice().sort((a, b) => b.totalOI - a.totalOI)[0]?.strike ?? 0);

  const above = strikes.filter((s) => s.strike > spot);
  const below = strikes.filter((s) => s.strike < spot);
  const best = (arr: StrikeRow[], key: (s: StrikeRow) => number) =>
    arr.reduce<StrikeRow | null>((b, s) => (!b || key(s) > key(b) ? s : b), null);

  const totalCallOI = strikes.reduce((a, r) => a + r.callOI, 0);
  const totalPutOI = strikes.reduce((a, r) => a + r.putOI, 0);
  const callsWithOI = strikes.filter((r) => r.callOI > 0).length;
  const putsWithOI = strikes.filter((r) => r.putOI > 0).length;

  const oiStats: OIStats = {
    callsLoaded: strikes.length,
    putsLoaded: strikes.length,
    callsWithOI,
    putsWithOI,
    avgCallOI: callsWithOI ? totalCallOI / callsWithOI : 0,
    avgPutOI: putsWithOI ? totalPutOI / putsWithOI : 0,
    maxCallOI: strikes.reduce((m, r) => Math.max(m, r.callOI), 0),
    maxPutOI: strikes.reduce((m, r) => Math.max(m, r.putOI), 0),
    totalCallOI,
    totalPutOI,
    totalCallVol: strikes.reduce((a, r) => a + r.callVol, 0),
    totalPutVol: strikes.reduce((a, r) => a + r.putVol, 0),
  };

  const rawSample: RawOptionSample[] = strikes.slice(0, 5).map((r) => ({
    strike: r.strike,
    callOI: r.callOI || null,
    putOI: r.putOI || null,
    callVol: r.callVol || null,
    putVol: r.putVol || null,
    callIV: r.callIV || null,
    putIV: r.putIV || null,
  }));

  const uploadedAt = new Date().toISOString();
  const data: OptionsData = {
    ticker: "^SPX",
    price: spot,
    session: {
      state: "REGULAR",
      source: "Regular Session",
      regularPrice: spot,
      preMarketPrice: null,
      postMarketPrice: null,
      extendedChange: null,
      extendedChangePct: null,
      warning: null,
    },
    expiration: primaryExp,
    expirations: expirations.map((d) => ({
      date: d,
      unix: Math.floor(new Date(d + "T16:00:00-04:00").getTime() / 1000),
    })),
    strikes,
    callWall: best(above, (s) => s.callOI)?.strike ?? null,
    putWall: best(below, (s) => s.putOI)?.strike ?? null,
    oiMagnet: best(strikes, (s) => s.totalOI)?.strike ?? null,
    gammaWall: best(above, (s) => s.callGammaScore)?.strike ?? null,
    gammaMagnet: best(strikes, (s) => s.combinedGammaScore)?.strike ?? null,
    topSupports: below.slice().sort((a, b) => b.putOI - a.putOI).slice(0, 5)
      .map((s) => ({ strike: s.strike, oi: s.putOI })),
    topResistances: above.slice().sort((a, b) => b.callOI - a.callOI).slice(0, 5)
      .map((s) => ({ strike: s.strike, oi: s.callOI })),
    gammaAvailable: strikes.some((s) => s.callGamma > 0 || s.putGamma > 0),
    oiSource: "csv",
    oiStats,
    rawSample,
    cached: false,
    cachedAt: uploadedAt,
  };

  return {
    data,
    rowCount: rows.length,
    expirations,
    uploadedAt,
    fileName,
  };
}
