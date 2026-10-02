import { createFileRoute } from "@tanstack/react-router";
import { NetGexMonitor } from "@/components/NetGexMonitor";
import { useSpySession } from "@/lib/useSpySession";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Net GEX Monitor — Strike-Level SPY/SPX Gamma Exposure" },
      {
        name: "description",
        content: "Simple strike-level Net GEX table for SPY and SPX with ±threshold state-change alerts.",
      },
      { property: "og:title", content: "Net GEX Monitor — Strike-Level SPY/SPX Gamma Exposure" },
      {
        property: "og:description",
        content: "Strongest strike-level Net GEX concentrations with alerts when a strike enters or leaves an extreme state.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Home,
});

function Home() {
  const spy = useSpySession().data ?? null;
  return (
    <main className="mx-auto w-full max-w-xl space-y-3 px-3 py-4">
      <h1 className="text-[12px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
        Net GEX Monitor
      </h1>
      <NetGexMonitor spyAnchor={spy?.price ?? null} />
    </main>
  );
}
