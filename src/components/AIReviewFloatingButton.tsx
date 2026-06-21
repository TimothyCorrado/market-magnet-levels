import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";

const STORAGE_KEY = "ai-review-floating-hidden";

export function AIReviewFloatingButton() {
  const [hidden, setHidden] = useState(false);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    try {
      setHidden(localStorage.getItem(STORAGE_KEY) === "1");
    } catch {}
  }, []);

  function hide() {
    setHidden(true);
    try {
      localStorage.setItem(STORAGE_KEY, "1");
    } catch {}
  }

  function show() {
    setHidden(false);
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {}
  }

  if (!mounted) return null;

  if (hidden) {
    return (
      <button
        onClick={show}
        className="fixed bottom-3 right-3 z-50 hidden rounded-full border border-border bg-card/80 px-2 py-1 text-[10px] text-muted-foreground shadow hover:text-foreground md:block"
        title="Show AI Review shortcut"
      >
        Show 🤖
      </button>
    );
  }

  return (
    <div className="fixed bottom-4 right-4 z-50 hidden items-center gap-1 md:flex">
      <Link
        to="/ai-review"
        className="flex h-12 w-12 items-center justify-center rounded-full border border-primary/40 bg-primary text-primary-foreground text-xl shadow-lg transition hover:scale-105"
        title="Open AI Review"
      >
        🤖
      </Link>
      <button
        onClick={hide}
        className="rounded-full border border-border bg-card/80 px-1.5 py-0.5 text-[10px] text-muted-foreground shadow hover:text-foreground"
        title="Hide shortcut"
      >
        ✕
      </button>
    </div>
  );
}
