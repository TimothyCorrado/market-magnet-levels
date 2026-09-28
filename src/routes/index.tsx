import { createFileRoute } from "@tanstack/react-router";
import { IndexGapBar, useIndexGap } from "@/components/IndexGapBar";
import { InstitutionalWalls } from "@/components/InstitutionalWalls";
import { SpreadStructures } from "@/components/SpreadStructures";
import { useSpySession } from "@/lib/useSpySession";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Market Magnet Levels — SPY ↔ XSP/SPX Converter & Options Walls" },
      {
        name: "description",
        content:
          "Compact trading utility: convert live SPY into estimated XSP/SPX levels and back, and read SPY/SPX institutional options walls, gamma levels and net GEX.",
      },
      { property: "og:title", content: "Market Magnet Levels — SPY ↔ XSP/SPX Converter & Options Walls" },
      {
        property: "og:description",
        content:
          "Live SPY anchored XSP/SPX conversion plus accurate SPY and SPX call walls, put walls, gamma walls, magnets and net GEX.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Home,
});

function Home() {
  const spySession = useSpySession();
  const gap = useIndexGap();
  const spy = spySession.data ?? null;
  const spyAnchor = spy?.price ?? gap.data?.spy?.price ?? null;
  const spxRatio = gap.data?.spx?.ratio ?? null;

  return (
    <main className="mx-auto w-full max-w-3xl space-y-3 px-3 py-4">
      <h1 className="text-[12px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
        Market Magnet Levels
      </h1>

      <IndexGapBar liveSpy={spyAnchor} spy={spy} gap={gap} />

      <InstitutionalWalls spyAnchor={spyAnchor} spxRatio={spxRatio} />

      <SpreadStructures spyAnchor={spyAnchor} />
    </main>
  );
}
