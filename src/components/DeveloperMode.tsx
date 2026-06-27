import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { Settings } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";

type Tool = {
  label: string;
  description: string;
  to: string;
};

const TOOLS: Tool[] = [
  { label: "Audit Panel", description: "Snapshot coverage audit across recent trading days.", to: "/snapshot-audit" },
  { label: "Snapshot Database", description: "Browse persisted chain snapshots and metadata.", to: "/snapshot-audit" },
  { label: "Chain Health", description: "Provider freshness, missing blocks, scheduler status.", to: "/dev" },
  { label: "Debug Information", description: "Runtime configuration, environment, feature flags.", to: "/dev" },
  { label: "Formula Verification", description: "Walk-through of GEX, gamma flip, and wall calculations.", to: "/diagnostics" },
  { label: "Calculation Reports", description: "Full institutional positioning calculation report.", to: "/diagnostics" },
  { label: "Raw JSON Inspection", description: "Inspect raw snapshot JSON and option chain payloads.", to: "/diagnostics" },
  { label: "Export Report", description: "Generate and copy a full app/system markdown report.", to: "/diagnostics" },
];

export function DeveloperMode() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.ctrlKey && e.shiftKey && (e.key === "D" || e.key === "d")) {
        e.preventDefault();
        setOpen((v) => !v);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="Developer Mode (Ctrl+Shift+D)"
        aria-label="Open Developer Mode"
        className="inline-flex h-6 w-6 items-center justify-center rounded text-muted-foreground/60 hover:bg-muted hover:text-foreground"
      >
        <Settings className="h-3.5 w-3.5" />
      </button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Developer Mode</DialogTitle>
            <DialogDescription>
              Diagnostic utilities. Hidden from the main dashboard. Toggle with Ctrl+Shift+D.
            </DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {TOOLS.map((t) => (
              <Link
                key={t.label}
                to={t.to}
                onClick={() => setOpen(false)}
                className="rounded border border-border bg-card/40 p-3 text-left transition hover:border-primary/40 hover:bg-card"
              >
                <div className="text-sm font-medium">{t.label}</div>
                <div className="mt-1 text-[11px] text-muted-foreground">{t.description}</div>
              </Link>
            ))}
          </div>
          <div className="mt-2 text-[10px] font-mono text-muted-foreground">
            Shortcut: Ctrl + Shift + D
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
