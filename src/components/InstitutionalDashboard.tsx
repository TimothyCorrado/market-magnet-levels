// Institutional Dashboard — single primary view focused on the
// "where did institutional positioning change, and what does that imply for a
// 5–14 DTE SPY trade" workflow. Replaces the legacy multi-panel V2 layout.

import { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import type { OptionsData } from "@/lib/options.functions";
import {
  computeGEX,
  computeOIWalls,
  type GexStructure,
  type GexRow,
  type GammaFlipDebug,
} from "@/lib/gex-engine";
import {
  computeLevelSet,
  computeGammaFlipCurve,
  type LevelPick,
} from "@/lib/level-engine";
import { LevelAuditTable } from "@/components/LevelAuditTable";


import {
  saveChainSnapshot,
  getPositioningDiff,
  type SnapStrike,
} from "@/lib/positioning.functions";
import {
  buildPositioningChanges,
  summarisePositioning,
  buildWallMigration,
  type PositioningChange,
  type WallMigration,
} from "@/lib/positioning-diff";
import {
  analyzeInstitutional,
  analyzeDealer,
  fmtCompactSigned,
  perRowInterpretation,
} from "@/lib/institutional-analysis";
import { MarketCatalystsCard } from "@/components/MarketCatalysts";
import { MarketNewsCard } from "@/components/MarketNews";
import {
  computeMarketBias,
  scopeChanges,
  type ExpScope,
} from "@/lib/market-bias";
import { ComparisonTimestamps } from "@/components/DataAge";
import { fmtCTFull, fmtCTTime } from "@/lib/format-ct";
import { LevelDetailRow } from "@/components/LevelDetailRow";
import { LevelStructureMap, type MapMarker } from "@/components/LevelStructureMap";
import {
  buildLevelDetail,
  buildCrossConfirmation,
  type LevelDetail,
  type LevelType,
} from "@/lib/level-detail";


import type { SpxStatus } from "@/components/SpxStatusPanel";

type SpxConfirm = {
  ratio: number;
  spxPrice: number;
  spxChain: OptionsData;
  spyEq: {
    callWall: number | null;
    putWall: number | null;
    magnet: number | null;
    gammaWall: number | null;
  };
} | null;

type Props = {
  data: OptionsData;
  livePrice: number | null;
  spxConfirm: SpxConfirm;
  marketOpen: boolean;
  spxStatus?: SpxStatus;
};

type ExpFilter = "nearest" | "weekly" | "monthly";
type WallMode = "active" | "structural";
type ActiveWindowPct = 0.01 | 0.02 | 0.03 | 0.05;

function snapStrikesFromGex(gex: GexStructure, raw: OptionsData): SnapStrike[] {
  const byStrike = new Map<number, GexRow>();
  for (const r of gex.rows) byStrike.set(r.strike, r);
  const out: SnapStrike[] = [];
  for (const s of raw.strikes) {
    const g = byStrike.get(s.strike);
    out.push({
      k: s.strike,
      co: s.callOI ?? 0,
      po: s.putOI ?? 0,
      cv: s.callVol ?? 0,
      pv: s.putVol ?? 0,
      cg: s.callGamma ?? 0,
      pg: s.putGamma ?? 0,
      ci: s.callIV ?? 0,
      pi: s.putIV ?? 0,
      ng: g?.netGEX ?? 0,
    });
  }
  return out;
}

function classifyExpiration(exp: string): "0dte" | "weekly" | "monthly" {
  const [y, m, d] = exp.split("-").map(Number);
  if (!y || !m || !d) return "weekly";
  const expDate = new Date(Date.UTC(y, m - 1, d));
  const now = new Date();
  const dte = Math.round(
    (expDate.getTime() - Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())) /
      86_400_000,
  );
  if (dte <= 0) return "0dte";
  // Third Friday-ish heuristic for monthly OPEX.
  if (d >= 15 && d <= 21 && expDate.getUTCDay() === 5) return "monthly";
  return "weekly";
}

export function InstitutionalDashboard({
  data,
  livePrice,
  spxConfirm,
  marketOpen,
  spxStatus,
}: Props) {
  const spot = livePrice ?? data.price;

  // GEX structures
  const spyGex = useMemo(
    () => (data.ticker === "SPY" || data.ticker === "XSP" ? computeGEX(data, livePrice) : null),
    [data, livePrice],
  );
  const spxGex = useMemo(
    () => (spxConfirm?.spxChain ? computeGEX(spxConfirm.spxChain, spxConfirm.spxPrice) : null),
    [spxConfirm],
  );

  const ratio = spxConfirm?.ratio ?? null;
  const spxOnSpy: GexStructure | null = useMemo(() => {
    if (!spxGex || !ratio) return null;
    const scale = (n: number | null): number | null =>
      n == null ? null : +(n / ratio).toFixed(2);
    return {
      ...spxGex,
      gammaWall: scale(spxGex.gammaWall),
      callWall: scale(spxGex.callWall),
      putWall: scale(spxGex.putWall),
      gammaFlip: scale(spxGex.gammaFlip),
      topPosStrike: scale(spxGex.topPosStrike),
      topNegStrike: scale(spxGex.topNegStrike),
      spot: spxGex.spot / ratio,
    };
  }, [spxGex, ratio]);

  // Confluence: nearest strike where SPX-on-SPY and SPY both have a major level.
  const confluence = useMemo(() => {
    if (!spyGex || !spxOnSpy) return null;
    const candidates: { spy: number; spx: number; label: string; dist: number }[] = [];
    const pairs: [number | null, number | null, string][] = [
      [spyGex.gammaWall, spxOnSpy.gammaWall, "Gamma Wall"],
      [spyGex.callWall, spxOnSpy.callWall, "Call Wall"],
      [spyGex.putWall, spxOnSpy.putWall, "Put Wall"],
      [spyGex.gammaFlip, spxOnSpy.gammaFlip, "Gamma Flip"],
    ];
    for (const [a, b, label] of pairs) {
      if (a == null || b == null) continue;
      const dist = Math.abs(a - b);
      if (dist <= 0.75) candidates.push({ spy: a, spx: b, label, dist });
    }
    candidates.sort((a, b) => a.dist - b.dist);
    return candidates[0] ?? null;
  }, [spyGex, spxOnSpy]);

  // ------- Auto-snapshot today's chains -------
  // 'daily_close' is written when the regular session is finished (POST or
  // CLOSED) on a US weekday. Otherwise we save as 'intraday'.
  const sessionState = data.session?.state;
  const snapType: "intraday" | "daily_close" = (() => {
    if (sessionState !== "POST" && sessionState !== "CLOSED") return "intraday";
    // Avoid stamping a "daily close" on a weekend in US/Eastern.
    const et = new Date(
      new Date().toLocaleString("en-US", { timeZone: "America/New_York" }),
    );
    const dow = et.getDay(); // 0=Sun, 6=Sat
    if (dow === 0 || dow === 6) return "intraday";
    return "daily_close";
  })();

  const saveFn = useServerFn(saveChainSnapshot);
  const saveMut = useMutation({
    mutationFn: (input: {
      symbol: string;
      expiration: string;
      spot: number | null;
      strikes: SnapStrike[];
      snap_type: "intraday" | "daily_close";
    }) => saveFn({ data: input }),
  });

  useEffect(() => {
    if (!spyGex || !data.strikes?.length) return;
    saveMut.mutate({
      symbol: "SPY",
      expiration: data.expiration,
      spot,
      strikes: snapStrikesFromGex(spyGex, data),
      snap_type: snapType,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.ticker, data.expiration, data.cachedAt, snapType]);

  useEffect(() => {
    if (!spxGex || !spxConfirm?.spxChain?.strikes?.length) return;
    saveMut.mutate({
      symbol: "SPX",
      expiration: spxConfirm.spxChain.expiration,
      spot: spxConfirm.spxPrice,
      strikes: snapStrikesFromGex(spxGex, spxConfirm.spxChain),
      snap_type: snapType,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spxConfirm?.spxChain?.expiration, spxConfirm?.spxChain?.cachedAt, snapType]);

  // ------- Diff query -------
  const diffFn = useServerFn(getPositioningDiff);
  const spyDiff = useQuery({
    queryKey: ["positioning-diff", "SPY", saveMut.data?.snap_date ?? "init"],
    queryFn: () => diffFn({ data: { symbol: "SPY" } }),
    staleTime: 60_000,
  });
  const spxDiff = useQuery({
    queryKey: ["positioning-diff", "SPX", saveMut.data?.snap_date ?? "init"],
    queryFn: () => diffFn({ data: { symbol: "SPX" } }),
    staleTime: 60_000,
  });

  const allChanges = useMemo<PositioningChange[]>(() => {
    const a = spyDiff.data
      ? buildPositioningChanges(spyDiff.data.today, spyDiff.data.prior)
      : [];
    const b = spxDiff.data
      ? buildPositioningChanges(spxDiff.data.today, spxDiff.data.prior)
      : [];
    return [...a, ...b].sort((x, y) => y.absChange - x.absChange);
  }, [spyDiff.data, spxDiff.data]);

  const wallMigrations = useMemo<WallMigration[]>(() => {
    const out: WallMigration[] = [];
    if (spyDiff.data) out.push(buildWallMigration("SPY", spyDiff.data.today, spyDiff.data.prior));
    if (spxDiff.data) out.push(buildWallMigration("SPX", spxDiff.data.today, spxDiff.data.prior));
    return out;
  }, [spyDiff.data, spxDiff.data]);

  const summary = useMemo(() => summarisePositioning(allChanges, wallMigrations), [allChanges, wallMigrations]);


  const hasPrior =
    (spyDiff.data?.hasPrior ?? false) || (spxDiff.data?.hasPrior ?? false);
  const priorIsDailyClose =
    (spyDiff.data?.priorIsDailyClose ?? false) ||
    (spxDiff.data?.priorIsDailyClose ?? false);
  const latestDate = spyDiff.data?.latestDate ?? spxDiff.data?.latestDate ?? null;
  const priorDate = spyDiff.data?.priorDate ?? spxDiff.data?.priorDate ?? null;
  const latestCapturedAt = (() => {
    const a = spyDiff.data?.latestCapturedAt ?? null;
    const b = spxDiff.data?.latestCapturedAt ?? null;
    if (!a) return b;
    if (!b) return a;
    return a > b ? a : b;
  })();
  const priorCapturedAt = (() => {
    const a = spyDiff.data?.priorCapturedAt ?? null;
    const b = spxDiff.data?.priorCapturedAt ?? null;
    if (!a) return b;
    if (!b) return a;
    return a > b ? a : b;
  })();
  // Overall comparison mode across SPY + SPX. Prefer exact if either has it,
  // else prior-day-cross-exp, else latest-historical, else none.
  const modeRank = {
    exact: 4,
    "prior-day-cross-exp": 3,
    "latest-historical": 2,
    "same-day-intraday": 1,
    none: 0,
  } as const;
  const comparisonMode:
    | "exact"
    | "prior-day-cross-exp"
    | "latest-historical"
    | "same-day-intraday"
    | "none" = (() => {
    const a = spyDiff.data?.comparisonMode ?? "none";
    const b = spxDiff.data?.comparisonMode ?? "none";
    return (modeRank[a] >= modeRank[b] ? a : b) as typeof a;
  })();
  const comparisonLabel =
    comparisonMode === "exact"
      ? "Previous Snapshot (Same Expiration)"
      : comparisonMode === "prior-day-cross-exp"
        ? "Previous Completed Trading Day"
        : comparisonMode === "latest-historical"
          ? "Latest Historical Snapshot"
          : comparisonMode === "same-day-intraday"
            ? "Earlier Snapshot Today (intraday)"
            : "No historical snapshot available";

  // Filters — symbol is always Combined (SPX + SPY auto). Expiration buckets
  // mirror the user's three trading horizons.
  const [expFilter, setExpFilter] = useState<ExpFilter>("nearest");
  const [wallMode, setWallMode] = useState<WallMode>("active");
  const [activeWindow, setActiveWindow] = useState<ActiveWindowPct>(0.02);

  // The effective window pct: null for structural (full chain), else fraction.
  const windowPct: number | null = wallMode === "structural" ? null : activeWindow;

  // ── Canonical level engine ────────────────────────────────────────────────
  // Every institutional level is scored independently from the SAME canonical
  // strike-level GEX table produced by computeGEX(). SPX and SPY never mix.
  const spxLevelSet = useMemo(
    () =>
      spxGex
        ? computeLevelSet({
            rows: spxGex.rows,
            spot: spxGex.spot,
            windowPct,
            expirations: spxConfirm?.spxChain?.expiration ? [spxConfirm.spxChain.expiration] : [],
          })
        : null,
    [spxGex, windowPct, spxConfirm?.spxChain?.expiration],
  );
  const spyLevelSet = useMemo(
    () =>
      spyGex
        ? computeLevelSet({
            rows: spyGex.rows,
            spot: spyGex.spot,
            windowPct,
            expirations: data.expiration ? [data.expiration] : [],
          })
        : null,
    [spyGex, windowPct, data.expiration],
  );

  // Gamma Flip — true aggregate gamma curve zero crossing (not a strike rank).
  const spxFlip = useMemo(
    () =>
      spxConfirm?.spxChain && spxGex
        ? computeGammaFlipCurve({
            strikes: spxConfirm.spxChain.strikes,
            spot: spxGex.spot,
            expirationIso: spxConfirm.spxChain.expiration,
          })
        : null,
    [spxConfirm?.spxChain, spxGex],
  );
  const spyFlip = useMemo(
    () =>
      spyGex
        ? computeGammaFlipCurve({
            strikes: data.strikes,
            spot: spyGex.spot,
            expirationIso: data.expiration,
          })
        : null,
    [data, spyGex],
  );

  // Adapter kept for the existing audit strip / structure map consumers.
  const spxActiveOI = useMemo(
    () =>
      spxLevelSet
        ? {
            callWall: spxLevelSet.callWall.strike,
            putWall: spxLevelSet.putWall.strike,
            magnet: spxLevelSet.magnet.strike,
            rowsUsed: spxLevelSet.rowsInScope,
            rowsTotal: spxLevelSet.rowsTotal,
            minStrike: spxLevelSet.minStrike,
            maxStrike: spxLevelSet.maxStrike,
          }
        : null,
    [spxLevelSet],
  );
  const spyActiveOI = useMemo(
    () =>
      spyLevelSet
        ? {
            callWall: spyLevelSet.callWall.strike,
            putWall: spyLevelSet.putWall.strike,
            magnet: spyLevelSet.magnet.strike,
            rowsUsed: spyLevelSet.rowsInScope,
            rowsTotal: spyLevelSet.rowsTotal,
            minStrike: spyLevelSet.minStrike,
            maxStrike: spyLevelSet.maxStrike,
          }
        : null,
    [spyLevelSet],
  );


  // Delta scope mirrors wall mode by default; users can override.
  const [deltaScope, setDeltaScope] = useState<"active" | "full">("active");
  useEffect(() => {
    setDeltaScope(wallMode === "structural" ? "full" : "active");
  }, [wallMode]);

  const spxSpot = spxGex?.spot ?? null;
  const spySpot = spyGex?.spot ?? spot ?? null;

  // Active-window filter for positioning changes
  const inActiveWindow = (c: PositioningChange): boolean => {
    if (deltaScope === "full") return true;
    const s = c.symbol === "SPX" ? spxSpot : spySpot;
    if (s == null) return true;
    return Math.abs(c.strike - s) <= s * activeWindow;
  };

  // Largest structural change outside active window — surfaced as a small note.
  const outsideActiveTop = useMemo<PositioningChange | null>(() => {
    if (deltaScope === "full") return null;
    return allChanges.find((c) => !inActiveWindow(c)) ?? null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allChanges, deltaScope, activeWindow, spxSpot, spySpot]);

  const filtered = useMemo(() => {
    let base = allChanges;
    if (expFilter === "nearest") {
      const bySym = new Map<string, string>();
      for (const c of base) {
        const cur = bySym.get(c.symbol);
        if (!cur || c.expiration < cur) bySym.set(c.symbol, c.expiration);
      }
      base = base.filter((c) => bySym.get(c.symbol) === c.expiration);
    } else {
      base = base.filter((c) => classifyExpiration(c.expiration) === expFilter);
    }
    return base.filter(inActiveWindow);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allChanges, expFilter, deltaScope, activeWindow, spxSpot, spySpot]);

  // Institutional Activity (OI) + Dealer Impact (GEX) computed on the
  // active-window filtered set so they align with what's shown below.
  const institutional = useMemo(() => analyzeInstitutional(filtered), [filtered]);
  const dealer = useMemo(() => analyzeDealer(filtered), [filtered]);

  const shapeTone =
    institutional.shape === "Upside Call Build"
      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
      : institutional.shape === "Downside Hedge Build"
        ? "border-rose-500/40 bg-rose-500/10 text-rose-300"
        : institutional.shape === "Balanced / Strangle"
          ? "border-sky-500/40 bg-sky-500/10 text-sky-300"
          : institutional.shape === "Put Hedge Removal"
            ? "border-emerald-500/30 bg-emerald-500/5 text-emerald-200"
            : institutional.shape === "Call Exposure Reduced"
              ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
              : "border-border bg-secondary text-muted-foreground";
  const dealerTone =
    dealer.label === "Stabilizing"
      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
      : dealer.label === "Volatility-supportive"
        ? "border-rose-500/40 bg-rose-500/10 text-rose-300"
        : "border-border bg-secondary text-muted-foreground";


  const biasTone =
    summary.bias === "Upside Positioning Added"
      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
      : summary.bias === "Downside Protection Added"
        ? "border-rose-500/40 bg-rose-500/10 text-rose-300"
        : summary.bias === "Positioning Reduced"
          ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
          : "border-border bg-secondary text-muted-foreground";

  const dealerAll = useMemo(() => analyzeDealer(allChanges), [allChanges]);

  // ── Shared bias state: OWNED HERE so both MarketBiasCards and BiasFlipLevels
  // consume the exact same scope, rows, and computed bias at the live spot.
  const [deltaOpen, setDeltaOpen] = useState(false);
  const [biasScope, setBiasScope] = useState<ExpScope>("intraday");
  const scopedBiasChanges = useMemo(
    () => scopeChanges(allChanges, biasScope),
    [allChanges, biasScope],
  );
  const biasLive = useMemo(
    () =>
      computeMarketBias({
        changes: scopedBiasChanges,
        hasSpot: spot != null,
        isStale: !hasPrior,
      }),
    [scopedBiasChanges, spot, hasPrior],
  );

  // ── Level detail ("why this level exists") ────────────────────────────────
  // Uses the levels already computed above — no recalculation of the walls.
  const spxPriorMap = useMemo(
    () => buildPriorMap(spxDiff.data?.prior, spxConfirm?.spxChain?.expiration),
    [spxDiff.data, spxConfirm?.spxChain?.expiration],
  );
  const spyPriorMap = useMemo(
    () => buildPriorMap(spyDiff.data?.prior, data.expiration),
    [spyDiff.data, data.expiration],
  );

  const spxLevels = {
    callWall: spxLevelSet?.callWall.strike ?? null,
    putWall: spxLevelSet?.putWall.strike ?? null,
    magnet: spxLevelSet?.magnet.strike ?? null,
    gammaWall: spxLevelSet?.gammaWall.strike ?? null,
    gammaFlip: spxFlip?.strike ?? null,
  };
  const spyLevels = {
    callWall: spyLevelSet?.callWall.strike ?? null,
    putWall: spyLevelSet?.putWall.strike ?? null,
    magnet: spyLevelSet?.magnet.strike ?? null,
    gammaWall: spyLevelSet?.gammaWall.strike ?? null,
    gammaFlip: spyFlip?.strike ?? null,
  };


  const spxDetails = useMemo(() => {
    const chain = spxConfirm?.spxChain;
    if (!chain || !spxGex) return {} as Record<LevelType, LevelDetail | null>;
    const out = {} as Record<LevelType, LevelDetail | null>;
    (Object.keys(spxLevels) as LevelType[]).forEach((k) => {
      out[k] = buildLevelDetail({
        symbol: "SPX",
        type: k,
        strike: spxLevels[k],
        chain,
        gex: spxGex,
        spot: spxGex.spot,
        windowPct: k === "gammaFlip" ? null : windowPct,
        prior: spxPriorMap,
        confirmation: buildCrossConfirmation({
          symbol: "SPX",
          strike: spxLevels[k],
          counterpartSymbol: "SPY",
          counterpartStrike: spyLevels[k],
          ratio,
        }),
      });
    });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spxConfirm?.spxChain, spxGex, spxActiveOI, spyActiveOI, spyGex, windowPct, spxPriorMap, ratio]);

  const spyDetails = useMemo(() => {
    if (!spyGex) return {} as Record<LevelType, LevelDetail | null>;
    const out = {} as Record<LevelType, LevelDetail | null>;
    (Object.keys(spyLevels) as LevelType[]).forEach((k) => {
      out[k] = buildLevelDetail({
        symbol: "SPY",
        type: k,
        strike: spyLevels[k],
        chain: data,
        gex: spyGex,
        spot: spyGex.spot,
        windowPct: k === "gammaFlip" ? null : windowPct,
        prior: spyPriorMap,
        confirmation: buildCrossConfirmation({
          symbol: "SPY",
          strike: spyLevels[k],
          counterpartSymbol: "SPX",
          counterpartStrike: spxLevels[k],
          ratio,
        }),
      });
    });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, spyGex, spyActiveOI, spxActiveOI, spxGex, windowPct, spyPriorMap, ratio]);

  // Dev-only validation logging for the level math (never rendered in prod UI).
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const audit = (
      sym: string,
      gex: GexStructure | null,
      levels: Record<string, number | null>,
      details: Record<string, LevelDetail | null>,
    ) => {
      if (!gex) return;
      const rows = windowPct == null
        ? gex.rows
        : gex.rows.filter((r) => Math.abs(r.strike - gex.spot) <= gex.spot * windowPct);
      const maxCall = rows.reduce((b, r) => (!b || r.callOI > b.callOI ? r : b), rows[0]);
      const maxPut = rows.reduce((b, r) => (!b || r.putOI > b.putOI ? r : b), rows[0]);
      const maxTotal = rows.reduce(
        (b, r) => (!b || r.callOI + r.putOI > b.callOI + b.putOI ? r : b),
        rows[0],
      );
      // eslint-disable-next-line no-console
      console.debug(`[levels:${sym}]`, {
        windowPct,
        rowsInScope: rows.length,
        spot: gex.spot,
        levels,
        callWallMatchesMaxCallOI: levels.callWall === maxCall?.strike,
        putWallMatchesMaxPutOI: levels.putWall === maxPut?.strike,
        magnetMatchesMaxTotalOI: levels.magnet === maxTotal?.strike,
        gammaFlipReason: gex.gammaFlipDebug?.reason,
        netGexSignAtFlip: gex.gammaFlip,
        oiChangeSource: "chain_snapshots (open interest only — never intraday volume)",
        details: Object.fromEntries(
          Object.entries(details).map(([k, d]) => [
            k,
            d ? { strike: d.strike, strength: d.strength, change: d.changeStatus } : null,
          ]),
        ),
      });
    };
    audit("SPX", spxGex, spxLevels, spxDetails);
    audit("SPY", spyGex, spyLevels, spyDetails);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spxDetails, spyDetails, windowPct]);

  const spxMarkers: MapMarker[] = [
    { label: "SPX Call Wall", short: "CW", strike: spxLevels.callWall, tone: "text-emerald-300" },
    { label: "SPX Put Wall", short: "PW", strike: spxLevels.putWall, tone: "text-rose-300" },
    { label: "SPX Magnet", short: "MAG", strike: spxLevels.magnet, tone: "text-sky-300" },
    { label: "SPX Gamma Wall", short: "GW", strike: spxLevels.gammaWall, tone: "text-magnet" },
    { label: "SPX Gamma Flip", short: "FLIP", strike: spxLevels.gammaFlip, tone: "text-amber-300" },
  ];
  const spyMarkers: MapMarker[] = [
    { label: "SPY Call Wall", short: "CW", strike: spyLevels.callWall, tone: "text-emerald-300" },
    { label: "SPY Put Wall", short: "PW", strike: spyLevels.putWall, tone: "text-rose-300" },
    { label: "SPY Magnet", short: "MAG", strike: spyLevels.magnet, tone: "text-sky-300" },
    { label: "SPY Gamma Wall", short: "GW", strike: spyLevels.gammaWall, tone: "text-magnet" },
    { label: "SPY Gamma Flip", short: "FLIP", strike: spyLevels.gammaFlip, tone: "text-amber-300" },
  ];

  const mapRows = (gex: GexStructure | null): GexRow[] => {
    if (!gex) return [];
    if (windowPct == null) return gex.rows;
    const w = gex.spot * Math.max(windowPct, 0.015);
    return gex.rows.filter((r) => Math.abs(r.strike - gex.spot) <= w);
  };


  return (
    <div className="space-y-2">


      {!hasPrior ? (
        /* ====== Compact merged Summary + Delta when no history at all ====== */
        <section className="rounded-lg border border-border bg-card px-3 py-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold">Institutional Positioning</h3>
              <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${biasTone}`}>
                {summary.bias}
              </span>
            </div>
            <p className="text-[11px] text-muted-foreground">
              No historical snapshot available. Positioning changes will appear after today&apos;s snapshot is saved.
            </p>
          </div>
        </section>
      ) : (
        <>
          {/* ============== Institutional Positioning Summary ============== */}
          <section className="rounded-lg border border-border bg-card px-3 py-2 space-y-1.5">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 space-y-1">
                <h3 className="text-sm font-semibold leading-tight">Institutional Positioning Summary</h3>
                <ComparisonTimestamps priorIso={priorCapturedAt ?? priorDate} latestIso={latestCapturedAt ?? latestDate} />
                <p className="text-[10px] text-muted-foreground/90">
                  SPY + SPX ·{" "}
                  <span className={
                    comparisonMode === "exact" ? "text-emerald-300"
                    : comparisonMode === "prior-day-cross-exp" ? "text-sky-300"
                    : "text-amber-300"
                  }>{comparisonLabel}</span>
                  {priorIsDailyClose && comparisonMode === "exact" ? (
                    <span className="text-emerald-300"> · Official Daily Close</span>
                  ) : null}
                </p>
              </div>
              <div className={`rounded border px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap ${biasTone}`}>
                {summary.bias}
              </div>
            </div>
            {/* ---- Row 1: Institutional Activity (OI is the primary signal) ---- */}
            <div className="rounded border border-border/60 bg-secondary/20 px-2 py-1.5 space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-primary">
                    Institutional Activity
                  </span>
                  <span className="text-[10px] text-muted-foreground">Open Interest Δ · primary signal</span>
                </div>
                <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold whitespace-nowrap ${shapeTone}`}>
                  {institutional.shape}
                </span>
              </div>
              <div className="grid gap-x-3 gap-y-0.5 text-[11px] font-mono sm:grid-cols-2 lg:grid-cols-4">
                <ActivityCell label="Calls Added" tone="up" c={institutional.callsAdded} field="deltaCallOI" />
                <ActivityCell label="Puts Added" tone="down" c={institutional.putsAdded} field="deltaPutOI" />
                <ActivityCell label="Calls Removed" tone="amber" c={institutional.callsRemoved} field="deltaCallOI" />
                <ActivityCell label="Puts Removed" tone="up" c={institutional.putsRemoved} field="deltaPutOI" />
              </div>
            </div>

            {/* ---- Row 2: Dealer Impact (GEX is confirmation/context only) ---- */}
            <div className="rounded border border-border/60 bg-secondary/20 px-2 py-1.5 space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-magnet">
                    Dealer Impact
                  </span>
                  <span className="text-[10px] text-muted-foreground">Net GEX Δ · confirmation only</span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="rounded border border-border bg-secondary px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Tilt: <span className={
                      dealer.tilt === "Positive" ? "text-emerald-300" :
                      dealer.tilt === "Negative" ? "text-rose-300" : "text-foreground"
                    }>{dealer.tilt}</span>
                  </span>
                  <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold whitespace-nowrap ${dealerTone}`}>
                    {dealer.label === "Stabilizing"
                      ? "May be stabilizing"
                      : dealer.label === "Volatility-supportive"
                        ? "May support higher vol"
                        : dealer.label}
                  </span>
                </div>
              </div>
              <div className="grid gap-x-3 gap-y-0.5 text-[11px] font-mono sm:grid-cols-2">
                <GexCell label="Largest +Δ Net GEX" c={dealer.largestPosGex} tone="up" />
                <GexCell label="Largest −Δ Net GEX" c={dealer.largestNegGex} tone="down" />
              </div>
            </div>

            {wallMigrations.length > 0 && (
              <div className="grid gap-1.5 sm:grid-cols-2">
                {wallMigrations.map((w) => (
                  <WallMigrationCard key={w.symbol} m={w} />
                ))}
              </div>
            )}
            {outsideActiveTop && (
              <div className="rounded border border-amber-500/40 bg-amber-500/5 px-2 py-1 text-[10px] text-amber-300">
                <span className="font-semibold">Large structural change outside active window:</span>{" "}
                <span className="font-mono">
                  {outsideActiveTop.symbol} {outsideActiveTop.strike}{" "}
                  {Math.abs(outsideActiveTop.deltaPutOI) > Math.abs(outsideActiveTop.deltaCallOI) ? "Put" : "Call"}{" "}
                  {fmtSigned(
                    Math.abs(outsideActiveTop.deltaPutOI) > Math.abs(outsideActiveTop.deltaCallOI)
                      ? outsideActiveTop.deltaPutOI
                      : outsideActiveTop.deltaCallOI,
                  )}
                </span>
              </div>
            )}
          </section>


        </>
      )}

      {/* ============== Key Institutional Levels (compact 2-col rows) ============== */}
      <section className="rounded-lg border border-border bg-card px-3 py-2 space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold leading-tight">Key Institutional Levels</h3>
            <span className={`rounded border px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide ${
              wallMode === "active"
                ? "border-primary/50 bg-primary/15 text-primary"
                : "border-magnet/50 bg-magnet/15 text-magnet"
            }`}>
              {wallMode === "active" ? `Active ±${(activeWindow * 100).toFixed(0)}%` : "Structural Full Chain"}
            </span>
          </div>
          <div className="flex items-center gap-1.5 text-[10px]">
            <div className="flex overflow-hidden rounded-md border border-border">
              {(["active", "structural"] as const).map((m) => (
                <button
                  key={m}
                  onClick={() => setWallMode(m)}
                  className={`px-1.5 py-0.5 transition ${
                    wallMode === m
                      ? "bg-primary text-primary-foreground"
                      : "bg-secondary text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {m === "active" ? "Active" : "Structural"}
                </button>
              ))}
            </div>
            {wallMode === "active" && (
              <select
                value={activeWindow}
                onChange={(e) => setActiveWindow(Number(e.target.value) as ActiveWindowPct)}
                className="rounded border border-border bg-secondary px-1 py-0.5 text-[10px] text-foreground focus:outline-none"
                title="Active window (±% from spot)"
              >
                <option value={0.01}>±1%</option>
                <option value={0.02}>±2%</option>
                <option value={0.03}>±3%</option>
                <option value={0.05}>±5%</option>
              </select>
            )}
            <span className="text-muted-foreground">
              SPX {spxGex?.spot != null ? spxGex.spot.toFixed(2) : "—"} · SPY{" "}
              {spot != null ? spot.toFixed(2) : "—"}
            </span>
          </div>
        </div>
        <p className="text-[10px] text-muted-foreground">
          Click any level to see why it exists, the positioning behind it, whether it is
          strengthening, and the estimated dealer hedging behaviour.
        </p>
        <div className="grid gap-2 sm:grid-cols-2">
          <LevelList title={`SPX Institutional — ${wallMode === "active" ? "Active" : "Structural"} OI`} tone="primary">
            <LevelDetailRow label="SPX Call Wall" detail={spxDetails.callWall ?? null} value={spxLevels.callWall} spot={spxGex?.spot ?? null} method="OI" mode={wallMode} pick={spxLevelSet?.callWall ?? null} />
            <LevelDetailRow label="SPX Put Wall" detail={spxDetails.putWall ?? null} value={spxLevels.putWall} spot={spxGex?.spot ?? null} method="OI" mode={wallMode} pick={spxLevelSet?.putWall ?? null} />
            <LevelDetailRow label="SPX Magnet" detail={spxDetails.magnet ?? null} value={spxLevels.magnet} spot={spxGex?.spot ?? null} method="OI" mode={wallMode} pick={spxLevelSet?.magnet ?? null} />
            <LevelDetailRow label="SPX Gamma Wall" detail={spxDetails.gammaWall ?? null} value={spxLevels.gammaWall} spot={spxGex?.spot ?? null} method="GEX" pick={spxLevelSet?.gammaWall ?? null} />
            <LevelDetailRow label="SPX Gamma Flip" detail={spxDetails.gammaFlip ?? null} value={spxLevels.gammaFlip} spot={spxGex?.spot ?? null} method="GEX" flip={spxFlip} unreliableNote={spxFlip && spxFlip.strike == null ? (spxFlip.note ?? "No reliable gamma flip nearby") : null} />
          </LevelList>
          <LevelList title={`SPY Confirmation — ${wallMode === "active" ? "Active" : "Structural"} OI`}>
            <LevelDetailRow label="SPY Call Wall" detail={spyDetails.callWall ?? null} value={spyLevels.callWall} spot={spot} method="OI" mode={wallMode} pick={spyLevelSet?.callWall ?? null} />
            <LevelDetailRow label="SPY Put Wall" detail={spyDetails.putWall ?? null} value={spyLevels.putWall} spot={spot} method="OI" mode={wallMode} pick={spyLevelSet?.putWall ?? null} />
            <LevelDetailRow label="SPY Magnet" detail={spyDetails.magnet ?? null} value={spyLevels.magnet} spot={spot} method="OI" mode={wallMode} pick={spyLevelSet?.magnet ?? null} />
            <LevelDetailRow label="SPY Gamma Wall" detail={spyDetails.gammaWall ?? null} value={spyLevels.gammaWall} spot={spot} method="GEX" pick={spyLevelSet?.gammaWall ?? null} />
            <LevelDetailRow label="SPY Gamma Flip" detail={spyDetails.gammaFlip ?? null} value={spyLevels.gammaFlip} spot={spot} method="GEX" flip={spyFlip} unreliableNote={spyFlip && spyFlip.strike == null ? (spyFlip.note ?? "No reliable gamma flip nearby") : null} />

          </LevelList>
        </div>
        {/* Compact structure map — why these strikes matter */}
        <div className="grid gap-2 sm:grid-cols-2">
          {spxGex && (
            <LevelStructureMap symbol="SPX" rows={mapRows(spxGex)} spot={spxGex.spot} markers={spxMarkers} />
          )}
          {spyGex && (
            <LevelStructureMap symbol="SPY" rows={mapRows(spyGex)} spot={spyGex.spot} markers={spyMarkers} />
          )}
        </div>

        {/* Audit line — which expiration & strikes were actually used */}
        {spxConfirm?.spxChain && spxActiveOI && (() => {
          const ch = spxConfirm.spxChain;
          const expCount = ch.expirations?.length ?? 0;
          const modeLabel = wallMode === "active"
            ? `Active ±${(activeWindow * 100).toFixed(0)}%`
            : "Structural Full Chain";
          return (
            <div className="rounded border border-border/60 bg-secondary/20 px-2 py-1 text-[10px] font-mono text-muted-foreground leading-tight">
              <div>
                <span className="text-foreground">SPX audit:</span> exp{" "}
                <span className="text-foreground">{ch.expiration}</span> · mode{" "}
                <span className="text-foreground">{modeLabel}</span> · rows{" "}
                <span className="text-foreground">{spxActiveOI.rowsUsed} / {spxActiveOI.rowsTotal}</span> · range{" "}
                <span className="text-foreground">
                  {spxActiveOI.minStrike != null && spxActiveOI.maxStrike != null
                    ? `${spxActiveOI.minStrike}–${spxActiveOI.maxStrike}`
                    : "—"}
                </span>
                {expCount > 1 && (
                  <span className="text-magnet"> · chain has {expCount} exps (only selected used)</span>
                )}
              </div>
              <div>
                Call Wall = call-side score (call OI + call GEX + proximity) · Put Wall = put-side score (put OI + |put GEX| + proximity) ·
                Magnet = independent composite (total OI + positive net GEX + distance penalty + neighbour cluster) ·
                Gamma Wall = max |net GEX| · Gamma Flip = aggregate gamma zero crossing.{" "}
                {wallMode === "active" ? "Active window applies to walls and magnet only." : "Full chain in scope."}
              </div>
            </div>
          );
        })()}

        <LevelAuditTable spx={spxLevelSet} spy={spyLevelSet} spxFlip={spxFlip} spyFlip={spyFlip} />

        <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-border/60 bg-secondary/30 px-2 py-1 text-[11px]">
          <span className="text-muted-foreground">
            <span className="font-semibold text-foreground">Top Confluence:</span>{" "}
            {confluence && ratio ? (
              <span className="font-mono">
                {confluence.label} @ SPY {confluence.spy.toFixed(2)} ↔ SPX{" "}
                {(confluence.spx * ratio).toFixed(2)}{" "}
                <span className="text-muted-foreground">(Δ {confluence.dist.toFixed(2)} SPY)</span>
              </span>
            ) : (
              "None within 0.75 SPY points"
            )}
          </span>
        </div>

        <div className="flex flex-wrap gap-1.5">
          <GammaFlipDrillDown
            symbol="SPY"
            debug={spyGex?.gammaFlipDebug ?? null}
            spot={spot}
          />
          {spxGex && (
            <GammaFlipDrillDown
              symbol="SPX"
              debug={spxGex.gammaFlipDebug ?? null}
              spot={spxGex.spot}
              ratio={ratio}
            />
          )}
        </div>
      </section>

      {hasPrior && (
          <section className="rounded-lg border border-border bg-card px-3 py-2 space-y-1.5">

            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 space-y-1">
                <button
                  type="button"
                  onClick={() => setDeltaOpen((o) => !o)}
                  aria-expanded={deltaOpen}
                  className="flex items-center gap-1.5 text-sm font-semibold leading-tight text-foreground hover:text-primary"
                >
                  <span className="text-[10px] text-muted-foreground">{deltaOpen ? "▼" : "▶"}</span>
                  Institutional Positioning Delta
                </button>
                <ComparisonTimestamps priorIso={priorCapturedAt ?? priorDate} latestIso={latestCapturedAt ?? latestDate} />
                <p className="text-[10px] text-muted-foreground">
                  Comparison:{" "}
                  <span className={
                    comparisonMode === "exact" ? "text-emerald-300"
                    : comparisonMode === "prior-day-cross-exp" ? "text-sky-300"
                    : "text-amber-300"
                  }>{comparisonLabel}</span>
                  {" · "}Ranked by largest absolute OI change ·{" "}
                  {deltaScope === "active" ? `Active ±${(activeWindow * 100).toFixed(0)}%` : "Full Chain"}
                </p>
              </div>
              {deltaOpen && (
              <div className="flex items-center gap-2">
                <FilterGroup
                  label="Scope"
                  value={deltaScope}
                  onChange={(v) => setDeltaScope(v as "active" | "full")}
                  options={[
                    { v: "active", l: "Active" },
                    { v: "full", l: "Full" },
                  ]}
                />
                <FilterGroup
                  label="Exp"
                  value={expFilter}
                  onChange={(v) => setExpFilter(v as ExpFilter)}
                  options={[
                    { v: "nearest", l: "Nearest" },
                    { v: "weekly", l: "Weekly" },
                    { v: "monthly", l: "Monthly" },
                  ]}
                />
              </div>
              )}
            </div>

            {deltaOpen && (filtered.length === 0 ? (
              <div className="text-[11px] text-muted-foreground">No changes match the current filters.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-[11px]">
                  <thead className="text-left text-[10px] uppercase tracking-wide text-muted-foreground">
                    <tr>
                      <th className="px-1.5 py-0.5">Sym</th>
                      <th className="px-1.5 py-0.5">Strike</th>
                      <th className="px-1.5 py-0.5">Exp</th>
                      <th className="px-1.5 py-0.5 text-right">Call Prev</th>
                      <th className="px-1.5 py-0.5 text-right">Call Curr</th>
                      <th className="px-1.5 py-0.5 text-right">Δ Call</th>
                      <th className="px-1.5 py-0.5 text-right">Put Prev</th>
                      <th className="px-1.5 py-0.5 text-right">Put Curr</th>
                      <th className="px-1.5 py-0.5 text-right">Δ Put</th>
                      <th className="px-1.5 py-0.5 text-right">Δ Net GEX</th>
                      <th className="px-1.5 py-0.5 text-right">Dist</th>
                      <th className="px-1.5 py-0.5">Institutional</th>
                      <th className="px-1.5 py-0.5">Dealer Impact</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.slice(0, 50).map((c, i) => {
                      const interp = perRowInterpretation(c);
                      const instTone = interp.institutional.startsWith("Upside")
                        ? "text-emerald-300"
                        : interp.institutional.startsWith("Downside") || interp.institutional.startsWith("Put build")
                          ? "text-rose-300"
                          : interp.institutional.includes("removal") || interp.institutional.includes("reduced") || interp.institutional.includes("cut")
                            ? "text-amber-300"
                            : interp.institutional === "Strangle build"
                              ? "text-sky-300"
                              : "text-muted-foreground";
                      const dealerTone =
                        c.deltaNetGEX > 0 ? "text-emerald-300" :
                        c.deltaNetGEX < 0 ? "text-rose-300" : "text-muted-foreground";
                      const highlight =
                        i === 0
                          ? "bg-primary/5 border-l-2 border-primary"
                          : i < 3
                            ? "bg-secondary/30"
                            : "";
                      return (
                        <tr
                          key={`${c.symbol}-${c.expiration}-${c.strike}`}
                          className={`border-t border-border/40 font-mono ${highlight}`}
                        >
                          <td className="px-1.5 py-0.5 font-semibold">{c.symbol}</td>
                          <td className="px-1.5 py-0.5">{c.strike}</td>
                          <td
                            className="px-1.5 py-0.5 text-muted-foreground whitespace-nowrap"
                            title={[
                              `Expiration: ${c.expiration}`,
                              `Previous snapshot: ${fmtCTFull(c.previousSnapshotAt)}`,
                              `Current snapshot: ${fmtCTFull(c.currentSnapshotAt)}`,
                            ].join("\n")}
                          >
                            {c.expiration}
                            {c.currentSnapshotAt && (
                              <span className="ml-1 text-[9px] text-foreground/70">
                                🕒 {fmtCTTime(c.currentSnapshotAt)}
                              </span>
                            )}
                          </td>

                          <td className="px-1.5 py-0.5 text-right text-muted-foreground">
                            {fmtInt(c.callOIYesterday)}
                          </td>
                          <td className="px-1.5 py-0.5 text-right">{fmtInt(c.callOIToday)}</td>
                          <td
                            className={`px-1.5 py-0.5 text-right ${c.deltaCallOI > 0 ? "text-emerald-300" : c.deltaCallOI < 0 ? "text-rose-300" : ""}`}
                          >
                            {fmtSigned(c.deltaCallOI)}
                          </td>
                          <td className="px-1.5 py-0.5 text-right text-muted-foreground">
                            {fmtInt(c.putOIYesterday)}
                          </td>
                          <td className="px-1.5 py-0.5 text-right">{fmtInt(c.putOIToday)}</td>
                          <td
                            className={`px-1.5 py-0.5 text-right ${c.deltaPutOI > 0 ? "text-rose-300" : c.deltaPutOI < 0 ? "text-emerald-300" : ""}`}
                          >
                            {fmtSigned(c.deltaPutOI)}
                          </td>
                          <td
                            className={`px-1.5 py-0.5 text-right ${dealerTone}`}
                          >
                            {fmtCompactSigned(c.deltaNetGEX)}
                          </td>
                          <td className="px-1.5 py-0.5 text-right text-muted-foreground">
                            {c.distanceFromSpot != null
                              ? `${c.distanceFromSpot >= 0 ? "+" : ""}${c.distanceFromSpot.toFixed(2)}`
                              : "—"}
                          </td>
                          <td className={`px-1.5 py-0.5 ${instTone}`}>{interp.institutional}</td>
                          <td className={`px-1.5 py-0.5 ${dealerTone}`}>{interp.dealer}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {filtered.length > 50 && (
                  <div className="mt-1 text-[10px] text-muted-foreground">
                    Showing top 50 of {filtered.length} changes
                  </div>
                )}
                {import.meta.env.DEV && filtered[0] && (
                  <details className="mt-1 text-[10px] text-muted-foreground">
                    <summary className="cursor-pointer">Dev: raw snapshot timestamps (top row)</summary>
                    <pre className="mt-1 whitespace-pre-wrap font-mono text-[10px]">
{JSON.stringify({
  expirationDate: filtered[0].expiration,
  rawPreviousSnapshotAt: filtered[0].previousSnapshotAt,
  rawCurrentSnapshotAt: filtered[0].currentSnapshotAt,
  formattedPreviousSnapshotAt: fmtCTFull(filtered[0].previousSnapshotAt),
  formattedCurrentSnapshotAt: fmtCTFull(filtered[0].currentSnapshotAt),
}, null, 2)}
                    </pre>
                  </details>
                )}

              </div>
            ))}
          </section>
      )}

      <MarketCatalystsCard />
      <MarketNewsCard />

      {/* ============== FOOTER: Compact Data Verification Strip ============== */}
      <VerificationStrip
        marketOpen={marketOpen}
        spx={{
          source: spxStatus?.source ?? (spxConfirm ? "CBOE" : "Unavailable"),
          providerTimestamp: spxStatus?.timestamp ?? spxConfirm?.spxChain?.providerTimestamp ?? null,
          localFetchTimestamp: spxConfirm?.spxChain?.localFetchTimestamp ?? spxConfirm?.spxChain?.cachedAt ?? null,
          strikes: spxConfirm?.spxChain?.strikes?.length ?? 0,
          expirations: spxConfirm?.spxChain?.expirations?.length ?? 0,
          totalOI:
            (spxConfirm?.spxChain?.oiStats?.totalCallOI ?? 0) +
            (spxConfirm?.spxChain?.oiStats?.totalPutOI ?? 0),
          endpoint:
            "https://cdn.cboe.com/api/global/delayed_quotes/options/_SPX.json",
          error: spxStatus?.error ?? null,
        }}
        spy={{
          source:
            data.oiSource === "yahoo"
              ? "Yahoo Finance"
              : data.oiSource === "cboe"
                ? "CBOE Delayed"
                : data.oiSource === "csv"
                  ? "CSV Upload"
                  : "Yahoo (proxy OI)",
          providerTimestamp: data.providerTimestamp ?? null,
          localFetchTimestamp: data.localFetchTimestamp ?? data.cachedAt ?? null,
          strikes: data.strikes?.length ?? 0,
          expirations: data.expirations?.length ?? 0,
          totalOI:
            (data.oiStats?.totalCallOI ?? 0) + (data.oiStats?.totalPutOI ?? 0),
          totalVolume:
            (data.oiStats?.totalCallVol ?? 0) + (data.oiStats?.totalPutVol ?? 0),
          endpoint: `query1.finance.yahoo.com/v7/finance/options/${data.ticker}`,
          error: null,
        }}
        greeks={
          spyGex
            ? spyGex.quality.realPct > 0.8
              ? { kind: "Real", pct: spyGex.quality.realPct }
              : spyGex.quality.realPct + spyGex.quality.calculatedPct > 0.5
                ? {
                    kind: "Calculated",
                    pct: spyGex.quality.realPct + spyGex.quality.calculatedPct,
                  }
                : { kind: "Missing", pct: 0 }
            : { kind: "Missing", pct: 0 }
        }
        snapshot={{
          status: saveMut.isError
            ? "Failed"
            : saveMut.isSuccess
              ? "Saved"
              : saveMut.isPending
                ? "Pending"
                : hasPrior
                  ? "Saved"
                  : "Pending",
          at: (saveMut.data as { snap_date?: string } | undefined)?.snap_date ?? null,
          snapType,
          latestDate,
          priorDate,
          priorIsDailyClose,
          comparisonMode,
          comparisonLabel,
          spyMatchDetails: spyDiff.data?.matchDetails ?? [],
          spxMatchDetails: spxDiff.data?.matchDetails ?? [],
          error: saveMut.error instanceof Error ? saveMut.error.message : null,
        }}
        debug={{
          marketOpen,
          snapType,
          latestDate,
          priorDate,
          priorIsDailyClose,
          comparisonMode,
          comparisonLabel,
          spxStrikes: spxGex?.rows?.length ?? 0,
          spxPrice: spxConfirm?.spxPrice ?? null,
          ratio,
          spxStatus,
        }}
      />
    </div>
  );
}

// -------- small bits --------

/**
 * Index the previous stored snapshot's strikes for a symbol so level details
 * can show OI/GEX change. Prefers the same expiration; falls back to the most
 * recent prior row when the expiration rolled.
 */
function buildPriorMap(
  rows: Array<{ expiration: string; strikes: SnapStrike[] }> | undefined,
  expiration: string | undefined,
): Map<number, SnapStrike> | null {
  if (!rows?.length) return null;
  const row = (expiration && rows.find((r) => r.expiration === expiration)) || rows[0];
  if (!row?.strikes?.length) return null;
  const m = new Map<number, SnapStrike>();
  for (const s of row.strikes) m.set(s.k, s);
  return m;
}

function fmtInt(n: number | null | undefined): string {

  if (n == null || !isFinite(n)) return "—";
  return Math.round(n).toLocaleString();
}
function fmtSigned(n: number): string {
  if (!isFinite(n)) return "—";
  const v = Math.round(n);
  return v > 0 ? `+${v.toLocaleString()}` : v.toLocaleString();
}

function ActivityCell({
  label,
  c,
  field,
  tone,
}: {
  label: string;
  c: PositioningChange | null;
  field: "deltaCallOI" | "deltaPutOI";
  tone: "up" | "down" | "amber";
}) {
  const valTone =
    tone === "up" ? "text-emerald-300" : tone === "down" ? "text-rose-300" : "text-amber-300";
  return (
    <div className="flex items-center justify-between gap-2 border-b border-border/30 px-1 py-0.5 last:border-b-0">
      <span className="text-muted-foreground">{label}</span>
      {c ? (
        <span className="whitespace-nowrap">
          <span className="text-foreground">{c.symbol} {c.strike}</span>{" "}
          <span className={valTone}>{fmtSigned(c[field])}</span>
        </span>
      ) : (
        <span className="text-muted-foreground">—</span>
      )}
    </div>
  );
}

function GexCell({
  label,
  c,
  tone,
}: {
  label: string;
  c: PositioningChange | null;
  tone: "up" | "down";
}) {
  const valTone = tone === "up" ? "text-emerald-300" : "text-rose-300";
  return (
    <div className="flex items-center justify-between gap-2 border-b border-border/30 px-1 py-0.5 last:border-b-0">
      <span className="text-muted-foreground">{label}</span>
      {c ? (
        <span className="whitespace-nowrap">
          <span className="text-foreground">{c.symbol} {c.strike}</span>{" "}
          <span className={valTone}>{fmtCompactSigned(c.deltaNetGEX)}</span>
        </span>
      ) : (
        <span className="text-muted-foreground">—</span>
      )}
    </div>
  );
}
function relTime(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  if (!isFinite(ms) || ms < 0) return "fresh";
  const m = Math.floor(ms / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  return `${h}h ago`;
}

function FilterGroup<T extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: { v: T; l: string }[];
}) {
  return (
    <div className="flex items-center gap-1">
      <span className="text-muted-foreground">{label}:</span>
      {options.map((o) => (
        <button
          key={o.v}
          onClick={() => onChange(o.v)}
          className={`rounded-md border px-1.5 py-0.5 transition ${
            value === o.v
              ? "border-primary bg-primary/15 text-primary"
              : "border-border bg-secondary text-muted-foreground hover:text-foreground"
          }`}
        >
          {o.l}
        </button>
      ))}
    </div>
  );
}

function LevelRow({
  label,
  value,
  spot,
  method,
  mode,
}: {
  label: string;
  value: number | null;
  spot: number | null;
  method?: "OI" | "GEX";
  mode?: "active" | "structural";
}) {
  const dist = value != null && spot != null ? value - spot : null;
  return (
    <div className="flex items-center justify-between gap-2 border-b border-border/30 px-1 py-0.5 font-mono text-[11px] last:border-b-0">
      <span className="flex items-center gap-1 truncate text-muted-foreground">
        <span className="truncate">{label}</span>
        {mode && method === "OI" && (
          <span
            className={`rounded px-1 py-[1px] text-[9px] font-semibold uppercase ${
              mode === "active"
                ? "bg-primary/15 text-primary"
                : "bg-magnet/15 text-magnet"
            }`}
          >
            {mode === "active" ? "ACT" : "STR"}
          </span>
        )}
        {method && (
          <span
            className={`rounded px-1 py-[1px] text-[9px] font-semibold uppercase ${
              method === "OI"
                ? "bg-primary/15 text-primary"
                : "bg-magnet/15 text-magnet"
            }`}
          >
            {method}
          </span>
        )}
      </span>
      <span className="flex items-center gap-2 whitespace-nowrap">
        <span className="font-semibold text-foreground">
          {value != null ? value.toFixed(2) : "—"}
        </span>
        {dist != null ? (
          <span className={`text-[10px] ${dist >= 0 ? "text-emerald-300" : "text-rose-300"}`}>
            {dist >= 0 ? "+" : ""}
            {dist.toFixed(2)}
          </span>
        ) : (
          <span className="text-[10px] text-muted-foreground">—</span>
        )}
      </span>
    </div>
  );
}


function LevelList({
  title,
  tone,
  children,
}: {
  title: string;
  tone?: "primary";
  children: React.ReactNode;
}) {
  const border = tone === "primary" ? "border-primary/40" : "border-border";
  return (
    <div className={`rounded-md border ${border} bg-secondary/20 px-2 py-1.5`}>
      <div className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
        {title}
      </div>
      <div>{children}</div>
    </div>
  );
}

type SourceInfo = {
  source: string;
  providerTimestamp?: string | null;
  localFetchTimestamp?: string | null;
  strikes: number;
  expirations: number;
  totalOI: number;
  totalVolume?: number;
  endpoint: string;
  error: string | null;
};

type VerifyState = "ok" | "warn" | "fail";

function displayTimestamp(s: SourceInfo): string | null {
  return s.providerTimestamp ?? s.localFetchTimestamp ?? null;
}

function timestampSource(s: SourceInfo): "providerTimestamp" | "localFetchTimestamp" | "missing" {
  if (s.providerTimestamp) return "providerTimestamp";
  if (s.localFetchTimestamp) return "localFetchTimestamp";
  return "missing";
}

function isYahooFinanceSource(s: SourceInfo): boolean {
  return s.source === "Yahoo Finance";
}

function verifySource(s: SourceInfo, marketOpen: boolean): { state: VerifyState; notes: string[] } {
  const notes: string[] = [];
  if (s.source === "Unavailable" || s.error) {
    notes.push(s.error ?? "Source unavailable");
    return { state: "fail", notes };
  }
  if (!s.strikes) {
    notes.push("No strikes loaded");
    return { state: "fail", notes };
  }
  if (!s.totalOI) {
    notes.push("No open interest loaded");
    return { state: "fail", notes };
  }
  if (isYahooFinanceSource(s) && !s.totalVolume) {
    notes.push("No volume loaded");
    return { state: "fail", notes };
  }
  if (!s.expirations) {
    notes.push("No expirations loaded");
    return { state: "fail", notes };
  }
  const ts = displayTimestamp(s);
  if (!ts) {
    notes.push("Missing local fetch timestamp");
    return { state: "warn", notes };
  }
  const ageMs = Date.now() - new Date(ts).getTime();
  if (marketOpen && ageMs > 20 * 60_000) {
    notes.push(`Data ${Math.round(ageMs / 60_000)}m old during market hours`);
    return { state: "warn", notes };
  }
  if (s.strikes < 20) {
    notes.push(`Chain coverage low (${s.strikes} strikes)`);
    return { state: "warn", notes };
  }
  return { state: "ok", notes };
}

function fmtCT(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Chicago",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
    }).format(new Date(iso)) + " CT";
  } catch {
    return "—";
  }
}

function StateIcon({ s }: { s: VerifyState }) {
  if (s === "ok") return <span className="text-emerald-400">✓</span>;
  if (s === "warn") return <span className="text-amber-400">⚠</span>;
  return <span className="text-rose-400">✕</span>;
}

function VerifyItem({
  label,
  value,
  state,
  details,
}: {
  label: string;
  value: string;
  state: VerifyState;
  details: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const tone =
    state === "ok"
      ? "hover:bg-emerald-500/5"
      : state === "warn"
        ? "hover:bg-amber-500/5"
        : "hover:bg-rose-500/5";
  return (
    <div className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        className={`flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10.5px] transition ${tone}`}
      >
        <span className="text-muted-foreground">{label}:</span>
        <span className="text-foreground">{value}</span>
        <StateIcon s={state} />
      </button>
      {open && (
        <div className="absolute bottom-full left-0 z-50 mb-1 w-72 rounded-md border border-border bg-popover p-2 text-[10.5px] shadow-lg">
          {details}
        </div>
      )}
    </div>
  );
}

function VerificationStrip({
  marketOpen,
  spx,
  spy,
  greeks,
  snapshot,
  debug,
}: {
  marketOpen: boolean;
  spx: SourceInfo;
  spy: SourceInfo;
  greeks: { kind: "Real" | "Calculated" | "Missing"; pct: number };
  snapshot: {
    status: "Saved" | "Pending" | "Failed";
    at: string | null;
    snapType: string;
    latestDate: string | null;
    priorDate: string | null;
    priorIsDailyClose: boolean;
    comparisonMode:
      | "exact"
      | "prior-day-cross-exp"
      | "latest-historical"
      | "same-day-intraday"
      | "none";

    comparisonLabel: string;
    spyMatchDetails: Array<{ expiration: string; matchKind: string; priorExpiration: string | null; priorDate: string | null; priorIsDailyClose: boolean }>;
    spxMatchDetails: Array<{ expiration: string; matchKind: string; priorExpiration: string | null; priorDate: string | null; priorIsDailyClose: boolean }>;
    error: string | null;
  };
  debug: Record<string, unknown>;
}) {
  const [debugOpen, setDebugOpen] = useState(false);
  const spxV = verifySource(spx, marketOpen);
  const spyV = verifySource(spy, marketOpen);
  const spyDisplayTimestamp = displayTimestamp(spy);
  const spyTimestampSource = timestampSource(spy);
  const spxDisplayTimestamp = displayTimestamp(spx);
  const greeksV: VerifyState =
    greeks.kind === "Real" ? "ok" : greeks.kind === "Calculated" ? (greeks.pct > 0.5 ? "ok" : "warn") : "fail";
  const snapV: VerifyState =
    snapshot.status === "Saved" ? "ok" : snapshot.status === "Pending" ? "warn" : "fail";

  const chainTotal = spx.strikes + spy.strikes;
  const chainV: VerifyState = chainTotal > 0 ? (chainTotal < 40 ? "warn" : "ok") : "fail";

  return (
    <footer className="rounded-md border border-border bg-card/60 px-2.5 py-1.5 text-[10.5px]">
      <div className="flex flex-wrap items-center gap-x-1 gap-y-1">
        <VerifyItem
          label="SPX"
          value={`${spx.source} ${fmtCT(spxDisplayTimestamp)}`}
          state={spxV.state}
          details={
            <div className="space-y-0.5 font-mono">
              <div className="font-semibold text-foreground">SPX — {spx.source}</div>
              <div className="text-muted-foreground break-all">{spx.endpoint}</div>
              <div>Strikes: <span className="text-foreground">{spx.strikes.toLocaleString()}</span></div>
              <div>Expirations: <span className="text-foreground">{spx.expirations}</span></div>
              <div>Total OI: <span className="text-foreground">{spx.totalOI.toLocaleString()}</span></div>
              <div>Last fetch: <span className="text-foreground">{fmtCT(spxDisplayTimestamp)}</span></div>
              {spxV.notes.map((n, i) => (
                <div key={i} className="text-amber-300">⚠ {n}</div>
              ))}
            </div>
          }
        />
        <Sep />
        <VerifyItem
          label="SPY"
          value={`${spy.source} ${fmtCT(spyDisplayTimestamp)}`}
          state={spyV.state}
          details={
            <div className="space-y-0.5 font-mono">
              <div className="font-semibold text-foreground">SPY — {spy.source}</div>
              <div className="text-muted-foreground break-all">{spy.endpoint}</div>
              <div>Strikes: <span className="text-foreground">{spy.strikes.toLocaleString()}</span></div>
              <div>Expirations: <span className="text-foreground">{spy.expirations}</span></div>
              <div>Total OI: <span className="text-foreground">{spy.totalOI.toLocaleString()}</span></div>
              <div>Total Volume: <span className="text-foreground">{(spy.totalVolume ?? 0).toLocaleString()}</span></div>
              <div>providerTimestamp: <span className="text-foreground">{spy.providerTimestamp ? fmtCT(spy.providerTimestamp) : "missing"}</span></div>
              <div>localFetchTimestamp: <span className="text-foreground">{fmtCT(spy.localFetchTimestamp ?? null)}</span></div>
              <div>timestampSource: <span className="text-foreground">{spyTimestampSource}</span></div>
              {spyTimestampSource === "localFetchTimestamp" && spyV.state === "ok" && (
                <div className="text-muted-foreground">
                  Yahoo Finance does not expose a native options-chain timestamp. Local successful fetch time is used.
                </div>
              )}
              {spyV.notes.map((n, i) => (
                <div key={i} className="text-amber-300">⚠ {n}</div>
              ))}
            </div>
          }
        />
        <Sep />
        <VerifyItem
          label="Greeks"
          value={greeks.kind}
          state={greeksV}
          details={
            <div className="space-y-0.5 font-mono">
              <div className="font-semibold text-foreground">Greeks: {greeks.kind}</div>
              <div>Coverage: <span className="text-foreground">{Math.round(greeks.pct * 100)}%</span></div>
              <div className="text-muted-foreground">
                Real = exchange-supplied γ. Calculated = Black-Scholes from IV. Missing = no usable γ.
              </div>
            </div>
          }
        />
        <Sep />
        <VerifyItem
          label="Chain"
          value={`${chainTotal} strikes`}
          state={chainV}
          details={
            <div className="space-y-0.5 font-mono">
              <div className="font-semibold text-foreground">Chain coverage</div>
              <div>SPX: <span className="text-foreground">{spx.strikes} strikes · {spx.expirations} exps</span></div>
              <div>SPY: <span className="text-foreground">{spy.strikes} strikes · {spy.expirations} exps</span></div>
            </div>
          }
        />
        <Sep />
        <VerifyItem
          label="Snapshot"
          value={`${snapshot.status}${snapshot.at ? ` ${fmtCT(snapshot.at)}` : ""}`}
          state={snapV}
          details={
            <div className="space-y-0.5 font-mono">
              <div className="font-semibold text-foreground">Snapshot {snapshot.status}</div>
              <div>Type: <span className="text-foreground">{snapshot.snapType}</span></div>
              <div>Latest: <span className="text-foreground">{snapshot.latestDate ?? "—"}</span></div>
              <div>Prior: <span className="text-foreground">{snapshot.priorDate ?? "—"}</span></div>
              <div>Prior is daily close: <span className="text-foreground">{String(snapshot.priorIsDailyClose)}</span></div>
              <div className="pt-1 mt-1 border-t border-border/40">
                <div className="font-semibold text-foreground">Snapshot Search</div>
                <div>
                  {snapshot.comparisonMode === "exact" ? (
                    <span className="text-emerald-300">✓ Exact Expiration Found</span>
                  ) : snapshot.comparisonMode === "none" ? (
                    <span className="text-rose-300">✕ No Historical Snapshot</span>
                  ) : (
                    <span className="text-amber-300">⚠ Exact Expiration Missing</span>
                  )}
                </div>
                <div>Comparison Mode: <span className="text-foreground">{snapshot.comparisonLabel}</span></div>
                {snapshot.comparisonMode !== "exact" && snapshot.comparisonMode !== "none" && (
                  <div>Fallback Used: <span className="text-foreground">{snapshot.comparisonLabel}</span></div>
                )}
              </div>
              {(snapshot.spyMatchDetails.length > 0 || snapshot.spxMatchDetails.length > 0) && (
                <div className="pt-1 mt-1 border-t border-border/40 space-y-0.5">
                  <div className="font-semibold text-foreground">Per-Expiration Match</div>
                  {snapshot.spyMatchDetails.map((m, i) => (
                    <div key={`spy-${i}`} className="text-[9px]">
                      SPY {m.expiration} → {m.matchKind}
                      {m.priorDate ? ` (${m.priorDate}${m.priorExpiration && m.priorExpiration !== m.expiration ? ` · ${m.priorExpiration}` : ""})` : ""}
                    </div>
                  ))}
                  {snapshot.spxMatchDetails.map((m, i) => (
                    <div key={`spx-${i}`} className="text-[9px]">
                      SPX {m.expiration} → {m.matchKind}
                      {m.priorDate ? ` (${m.priorDate}${m.priorExpiration && m.priorExpiration !== m.expiration ? ` · ${m.priorExpiration}` : ""})` : ""}
                    </div>
                  ))}
                </div>
              )}
              {snapshot.error && <div className="text-rose-300">✕ {snapshot.error}</div>}
            </div>
          }
        />
        <button
          onClick={() => setDebugOpen((o) => !o)}
          className="ml-auto rounded border border-border bg-secondary px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-muted-foreground hover:text-foreground"
        >
          {debugOpen ? "Hide" : "Debug"}
        </button>
      </div>
      {debugOpen && (
        <pre className="mt-2 max-h-80 overflow-auto rounded border border-border bg-background/70 p-2 text-[10px] leading-tight text-muted-foreground">
{JSON.stringify(
  {
    ...debug,
    spyVerification: {
      providerTimestamp: spy.providerTimestamp ?? "missing",
      localFetchTimestamp: spy.localFetchTimestamp ?? null,
      timestampSource: spyTimestampSource,
      status: spyV.state === "ok" ? "verified" : spyV.state,
      notes: spyV.notes,
    },
  },
  null,
  2,
)}
        </pre>
      )}
    </footer>
  );
}

function Sep() {
  return <span className="text-border">|</span>;
}

function GammaFlipDrillDown({
  symbol,
  debug,
  spot,
  ratio,
}: {
  symbol: string;
  debug: GammaFlipDebug | null;
  spot: number | null;
  ratio?: number | null;
}) {
  const [open, setOpen] = useState(false);
  if (!debug) return null;

  // For SPX, also show the SPY-equivalent strike when a ratio is provided.
  const toSpyEq = (s: number) => (ratio ? +(s / ratio).toFixed(2) : null);

  return (
    <div className={open ? "w-full rounded-md border border-border bg-secondary/30" : "inline-block"}>
      <button
        onClick={() => setOpen((o) => !o)}
        className="rounded border border-border bg-secondary px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-muted-foreground hover:text-foreground"
      >
        Audit · {symbol} Gamma Flip {open ? "−" : "+"}
      </button>
      {open && (
        <div className="space-y-2 border-t border-border px-2 py-2 text-[11px]">
          <div className="text-[11px] font-semibold">
            {symbol} Gamma Flip · Calculation Drill-Down{" "}
            <span className="ml-1 font-normal text-muted-foreground">
              {debug.chosen
                ? `chosen ${debug.chosen.strike}${
                    ratio && debug.chosen ? ` (SPY-eq ${toSpyEq(debug.chosen.strike)})` : ""
                  }`
                : "No Gamma Flip Found"}
            </span>
          </div>
          <div className="text-muted-foreground">{debug.reason}</div>


          <div className="font-mono text-[10.5px]">
            <div className="mb-1 text-[10px] uppercase tracking-wide text-muted-foreground">
              Sign Changes Detected ({debug.crossings.length})
            </div>
            {debug.crossings.length === 0 ? (
              <div className="text-muted-foreground">None — cumulative net GEX stays one-sided.</div>
            ) : (
              <table className="w-full">
                <thead className="text-[10px] uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="text-left">Crossing Strike</th>
                    <th className="text-left">Direction</th>
                    <th className="text-right">Prev Strike</th>
                    <th className="text-right">Prev Cum GEX</th>
                    <th className="text-right">Cum GEX</th>
                    <th className="text-right">|Strike − Spot|</th>
                    <th className="text-left">Chosen</th>
                  </tr>
                </thead>
                <tbody>
                  {debug.crossings.map((c, i) => {
                    const dist = spot != null ? Math.abs(c.strike - spot) : null;
                    const isChosen = debug.chosen && debug.chosen.strike === c.strike;
                    return (
                      <tr key={i} className="border-t border-border/40">
                        <td>{c.strike}</td>
                        <td className={c.direction === "neg→pos" ? "text-emerald-300" : "text-rose-300"}>
                          {c.direction}
                        </td>
                        <td className="text-right text-muted-foreground">{c.prevStrike}</td>
                        <td className="text-right text-muted-foreground">
                          {c.prevCum.toExponential(2)}
                        </td>
                        <td className="text-right text-muted-foreground">
                          {c.cum.toExponential(2)}
                        </td>
                        <td className="text-right">{dist != null ? dist.toFixed(2) : "—"}</td>
                        <td>{isChosen ? <span className="text-primary">✓</span> : ""}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          <details className="text-[10.5px]">
            <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
              Show full cumulative net-GEX trace ({debug.cumulative.length} strikes)
            </summary>
            <div className="mt-1 max-h-64 overflow-y-auto rounded border border-border bg-background/50 p-1 font-mono">
              <table className="w-full">
                <thead className="sticky top-0 bg-background text-[10px] uppercase tracking-wide text-muted-foreground">
                  <tr>
                    <th className="text-left">Strike</th>
                    <th className="text-right">Net GEX</th>
                    <th className="text-right">Cumulative</th>
                  </tr>
                </thead>
                <tbody>
                  {debug.cumulative.map((r) => (
                    <tr key={r.strike} className="border-t border-border/30">
                      <td>{r.strike}</td>
                      <td
                        className={`text-right ${r.netGEX > 0 ? "text-emerald-300/80" : r.netGEX < 0 ? "text-rose-300/80" : "text-muted-foreground"}`}
                      >
                        {r.netGEX.toExponential(2)}
                      </td>
                      <td
                        className={`text-right ${r.cum > 0 ? "text-emerald-300" : r.cum < 0 ? "text-rose-300" : "text-muted-foreground"}`}
                      >
                        {r.cum.toExponential(2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>

          <div className="text-[10px] text-muted-foreground">
            Formula: walk strikes low→high, accumulate net GEX = Σ (γ_call·OI_call − γ_put·OI_put)·100·S.
            Record every sign change; chosen flip = crossing whose linearly-interpolated zero strike is
            closest to current spot. If no sign change exists, returns "No Gamma Flip Found".
          </div>
        </div>
      )}
    </div>
  );
}

function WallMigrationCard({ m }: { m: WallMigration }) {
  const row = (label: string, prev: number | null, curr: number | null) => {
    const delta = prev != null && curr != null ? curr - prev : null;
    const tone =
      delta == null || delta === 0
        ? "text-muted-foreground"
        : delta > 0
          ? "text-emerald-300"
          : "text-rose-300";
    return (
      <div className="flex items-center justify-between gap-2 py-0.5 font-mono text-[10.5px]">
        <span className="text-muted-foreground">{label}</span>
        <span>
          {prev != null ? prev.toFixed(2) : "—"}{" → "}
          <span className="font-semibold">{curr != null ? curr.toFixed(2) : "—"}</span>
          {delta != null && (
            <span className={`ml-1 ${tone}`}>
              ({delta > 0 ? "+" : ""}
              {delta.toFixed(2)})
            </span>
          )}
        </span>
      </div>
    );
  };
  return (
    <div className="rounded-md border border-border bg-secondary/40 p-2">
      <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
        {m.symbol} Wall Migration
      </div>
      {row("Call Wall", m.callWallPrev, m.callWallNow)}
      {row("Put Wall", m.putWallPrev, m.putWallNow)}
      {row("Gamma Wall", m.gammaWallPrev, m.gammaWallNow)}
    </div>
  );
}
