// V2 Institutional Dashboard wrapper.
// Renders the new GEX-based layout:
//   1. Key Levels Panel
//   2. Confluence Zones
//   3. Gamma Pressure Map
//   4. Multi-Expiration Gamma Matrix
//   5. SPX Structure Panel
//   6. SPY Confirmation Panel
//   7. ES / VIX Confirmation
//
// All metrics are derived from the GEX engine. The full chain is always used
// for calculations; only display windows are configurable.

import { useMemo, useState } from "react";
import type { OptionsData } from "@/lib/options.functions";
import { computeGEX, type GexStructure } from "@/lib/gex-engine";
import { buildConfluence, type LabeledLevel } from "@/lib/confluence-engine";
import { KeyLevelsPanel } from "@/components/KeyLevelsPanel";
import { ConfluenceZones } from "@/components/ConfluenceZones";
import { GammaPressureMap as GammaPressureMapV2 } from "@/components/GammaPressureMapV2";
import { GammaMatrix } from "@/components/GammaMatrix";
import { SpxGammaMatrix } from "@/components/SpxGammaMatrix";
import { StructurePanel } from "@/components/StructurePanel";
import { ESVIXPanel } from "@/components/ESVIXPanel";
import { SpxStatusPanel, type SpxStatus } from "@/components/SpxStatusPanel";
import { TradeValidationPanel } from "@/components/TradeValidationPanel";

type Levels = {
  visible: { strike: number }[];
};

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
  levels: Levels;
  livePrice: number | null;
  spxConfirm: SpxConfirm;
  marketOpen: boolean;
  spxStatus?: SpxStatus;
  onSpxCsvParsed?: (data: OptionsData, meta: { fileName: string; rowCount: number; uploadedAt: string }) => void;
  onClearSpxCsv?: () => void;
  onRefetchCboe?: () => void;
};

export function V2Dashboard({
  data,
  livePrice,
  spxConfirm,
  marketOpen,
  spxStatus,
  onSpxCsvParsed,
  onClearSpxCsv,
  onRefetchCboe,
}: Props) {
  const spyGex: GexStructure | null = useMemo(
    () => (data.ticker === "SPY" || data.ticker === "XSP" ? computeGEX(data, livePrice) : null),
    [data, livePrice],
  );

  // SPX GEX on its native scale.
  const spxGex: GexStructure | null = useMemo(
    () => (spxConfirm?.spxChain ? computeGEX(spxConfirm.spxChain, spxConfirm.spxPrice) : null),
    [spxConfirm],
  );

  const ratio = spxConfirm?.ratio ?? null;

  // Project SPX structure onto SPY scale for the Key Levels strip.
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

  // Confluence: collect SPY-scale labelled levels from both sources.
  const confluence = useMemo(() => {
    const list: LabeledLevel[] = [];
    if (spyGex) {
      if (spyGex.gammaWall) list.push({ symbol: "SPY", label: "Gamma Wall", strike: spyGex.gammaWall });
      if (spyGex.callWall) list.push({ symbol: "SPY", label: "Call Wall", strike: spyGex.callWall });
      if (spyGex.putWall) list.push({ symbol: "SPY", label: "Put Wall", strike: spyGex.putWall });
      if (spyGex.gammaFlip) list.push({ symbol: "SPY", label: "Gamma Flip", strike: spyGex.gammaFlip });
    }
    if (spxOnSpy) {
      if (spxOnSpy.gammaWall) list.push({ symbol: "SPX", label: "Gamma Wall", strike: spxOnSpy.gammaWall });
      if (spxOnSpy.callWall) list.push({ symbol: "SPX", label: "Call Wall", strike: spxOnSpy.callWall });
      if (spxOnSpy.putWall) list.push({ symbol: "SPX", label: "Put Wall", strike: spxOnSpy.putWall });
      if (spxOnSpy.gammaFlip) list.push({ symbol: "SPX", label: "Gamma Flip", strike: spxOnSpy.gammaFlip });
    }
    return buildConfluence(list);
  }, [spyGex, spxOnSpy]);

  const top = confluence[0] ?? null;
  const confStrikes = confluence.map((z) => z.level);

  // ES confluence window on SPX scale (if any).
  const spxConfluenceRange = top && ratio
    ? { low: (top.level - 0.5) * ratio, high: (top.level + 0.5) * ratio }
    : null;

  return (
    <div className="space-y-3">
      <KeyLevelsPanel
        spxSpyEq={spxOnSpy}
        spy={spyGex}
        spot={livePrice ?? data.price}
        topConfluence={top}
      />

      {spxStatus && onSpxCsvParsed && (
        <SpxStatusPanel
          status={spxStatus}
          spySource={data.oiSource === "yahoo" ? "Yahoo Finance" : data.oiSource === "cboe" ? "CBOE Delayed" : data.oiSource === "csv" ? "CSV Upload" : "Yahoo (proxy OI)"}
          greeks={
            spyGex
              ? spyGex.quality.realPct > 0.8
                ? "Real"
                : spyGex.quality.realPct + spyGex.quality.calculatedPct > 0.5
                  ? "Calculated"
                  : "Missing"
              : "Missing"
          }
          greeksRealPct={spyGex?.quality.realPct}
          onCsvParsed={onSpxCsvParsed}
          onClearCsv={onClearSpxCsv}
          hasCsvOverride={spxStatus.source === "CSV Upload"}
          onRefetchCboe={onRefetchCboe}
        />
      )}

      <TradeValidationPanel
        spot={livePrice ?? data.price}
        spyGex={spyGex}
        spxOnSpy={spxOnSpy}
        marketOpen={marketOpen}
      />

      <ConfluenceZones zones={confluence} />

      <GammaPressureMapV2
        structure={spyGex ?? spxOnSpy}
        confluenceStrikes={confStrikes}
        window={35}
      />

      <GammaMatrixTabs
        spyData={data}
        livePrice={livePrice}
        spxConfirm={spxConfirm}
        spxStatus={spxStatus}
        spxOnSpy={spxOnSpy}
        spyGex={spyGex}
      />

      <div className="grid gap-3 lg:grid-cols-2">
        <StructurePanel
          title="SPX Structure (institutional)"
          symbol="SPX"
          structure={spxGex}
        />
        <StructurePanel
          title="SPY Confirmation"
          symbol="SPY"
          structure={spyGex}
        />
      </div>

      <ESVIXPanel
        marketOpen={marketOpen}
        spyGammaWall={spyGex?.gammaWall ?? null}
        spxGammaWall={spxGex?.gammaWall ?? null}
        spxConfluence={spxConfluenceRange}
      />
    </div>
  );
}

type TabsProps = {
  spyData: OptionsData;
  livePrice: number | null;
  spxConfirm: SpxConfirm;
  spxStatus?: SpxStatus;
  spxOnSpy: GexStructure | null;
  spyGex: GexStructure | null;
};

function GammaMatrixTabs({ spyData, livePrice, spxConfirm, spxStatus, spxOnSpy, spyGex }: TabsProps) {
  const [tab, setTab] = useState<"spy" | "spx" | "compare">("spy");
  const overlay = spxOnSpy
    ? {
        gammaWall: spxOnSpy.gammaWall,
        callWall: spxOnSpy.callWall,
        putWall: spxOnSpy.putWall,
        gammaFlip: spxOnSpy.gammaFlip,
      }
    : null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        <span className="text-muted-foreground">View:</span>
        {([
          { k: "spy", label: "SPY Gamma Matrix" },
          { k: "spx", label: "SPX Institutional Matrix" },
          { k: "compare", label: "Compare Side-by-Side" },
        ] as const).map((t) => (
          <button
            key={t.k}
            onClick={() => setTab(t.k)}
            className={`rounded-md border px-2 py-0.5 transition ${
              tab === t.k
                ? "border-primary bg-primary/15 text-primary"
                : "border-border bg-secondary text-muted-foreground hover:text-foreground"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "spy" && (
        <GammaMatrix data={spyData} livePrice={livePrice} spxOverlay={overlay} />
      )}
      {tab === "spx" && (
        <SpxGammaMatrix
          spxChain={spxConfirm?.spxChain ?? null}
          spxPrice={spxConfirm?.spxPrice ?? null}
          ratio={spxConfirm?.ratio ?? null}
          spxStatus={spxStatus}
          spyStructure={spyGex}
        />
      )}
      {tab === "compare" && (
        <div className="grid gap-3 xl:grid-cols-2">
          <GammaMatrix data={spyData} livePrice={livePrice} spxOverlay={overlay} />
          <SpxGammaMatrix
            spxChain={spxConfirm?.spxChain ?? null}
            spxPrice={spxConfirm?.spxPrice ?? null}
            ratio={spxConfirm?.ratio ?? null}
            spxStatus={spxStatus}
            spyStructure={spyGex}
          />
        </div>
      )}
    </div>
  );
}
