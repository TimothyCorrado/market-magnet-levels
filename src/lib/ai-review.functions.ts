import { createServerFn } from "@tanstack/react-start";

export type ProjectMemory = {
  goal: string;
  trading_style: string;
  target_user: string;
  philosophy: string;
  lessons: string[];
  discoveries: string[];
  roadmap: {
    implemented: string[];
    in_progress: string[];
    planned: string[];
    future: string[];
    rejected: string[];
  };
};

export const CHANGE_CATEGORIES = [
  "New Feature",
  "Enhancement",
  "Calculation Change",
  "Bug Fix",
  "Data Source Change",
  "UI Improvement",
  "AI Review",
  "Infrastructure",
] as const;
export type ChangeCategory = (typeof CHANGE_CATEGORIES)[number];

export type ChangeLogEntry = {
  id: string;
  entry_date: string;
  created_at: string; // ISO timestamp — precise chronological ordering
  feature: string;
  description: string;
  status: string;
  category: ChangeCategory | string;
  version: string | null;
  author: string;
  source_prompt: string | null;
};

export type ReviewSessionInfo = {
  sessionId: number; // next review session number (1-indexed)
  lastReviewAt: string | null; // ISO; null = first review
};

const DEFAULT_MEMORY: ProjectMemory = {
  goal: "",
  trading_style: "",
  target_user: "",
  philosophy: "",
  lessons: [],
  discoveries: [],
  roadmap: { implemented: [], in_progress: [], planned: [], future: [], rejected: [] },
};

export const fetchProjectMemory = createServerFn({ method: "GET" }).handler(
  async (): Promise<ProjectMemory> => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data } = await supabaseAdmin
      .from("project_memory" as any)
      .select("key, value");
    const mem: ProjectMemory = { ...DEFAULT_MEMORY };
    for (const row of (data ?? []) as any[]) {
      const v = row.value ?? {};
      switch (row.key) {
        case "goal":
        case "trading_style":
        case "target_user":
        case "philosophy":
          (mem as any)[row.key] = v.text ?? "";
          break;
        case "lessons":
        case "discoveries":
          (mem as any)[row.key] = Array.isArray(v.items) ? v.items : [];
          break;
        case "roadmap":
          mem.roadmap = {
            implemented: v.implemented ?? [],
            in_progress: v.in_progress ?? [],
            planned: v.planned ?? [],
            future: v.future ?? [],
            rejected: v.rejected ?? [],
          };
          break;
      }
    }
    return mem;
  },
);

export const fetchChangeLog = createServerFn({ method: "GET" }).handler(
  async (): Promise<ChangeLogEntry[]> => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data } = await supabaseAdmin
      .from("change_log" as any)
      .select(
        "id, entry_date, created_at, feature, description, status, category, version, author, source_prompt",
      )
      .order("created_at", { ascending: false })
      .limit(200);
    return ((data ?? []) as any[]).map((r) => ({
      id: r.id,
      entry_date: r.entry_date,
      created_at: r.created_at,
      feature: r.feature,
      description: r.description,
      status: r.status,
      category: r.category ?? "New Feature",
      version: r.version ?? null,
      author: r.author ?? "System",
      source_prompt: r.source_prompt ?? null,
    }));
  },
);

export const updateProjectMemory = createServerFn({ method: "POST" })
  .inputValidator((d: { key: string; value: any }) => d)
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin
      .from("project_memory" as any)
      .upsert({ key: data.key, value: data.value, updated_at: new Date().toISOString() });
    if (error) throw new Error(error.message);
    return { ok: true };
  });

// Clamp any provided timestamp to <= now() UTC so future-dated entries can
// never enter the change log. Returns ISO string in UTC.
function clampToNowIso(iso?: string | null): string {
  const nowMs = Date.now();
  if (!iso) return new Date(nowMs).toISOString();
  const t = Date.parse(iso);
  if (!Number.isFinite(t) || t > nowMs) return new Date(nowMs).toISOString();
  return new Date(t).toISOString();
}

function clampEntryDate(d?: string | null): string {
  // YYYY-MM-DD in America/Chicago for "today"
  const todayCT = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Chicago",
    year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
  if (!d) return todayCT;
  return d > todayCT ? todayCT : d;
}

export const addChangeLogEntry = createServerFn({ method: "POST" })
  .inputValidator(
    (d: {
      feature: string;
      description: string;
      status?: string;
      category?: string;
      version?: string;
      author?: string;
      source_prompt?: string;
    }) => d,
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const nowIso = new Date().toISOString();
    const { error } = await supabaseAdmin
      .from("change_log" as any)
      .insert({
        feature: data.feature,
        description: data.description,
        status: data.status ?? "shipped",
        category: data.category ?? "New Feature",
        version: data.version ?? null,
        author: data.author ?? "User",
        source_prompt: data.source_prompt ?? null,
        created_at: nowIso,
        entry_date: clampEntryDate(),
      });
    if (error) throw new Error(error.message);
    return { ok: true };
  });

/**
 * Backfills change_log with any KNOWN_FEATURES rows that are missing.
 * Compared case-insensitively on `feature`. Provided `entry_at` is clamped to
 * `now()` UTC so future-dated entries never reach the database. `entry_date`
 * is clamped to today in America/Chicago.
 */
export const backfillChangeLog = createServerFn({ method: "POST" })
  .inputValidator(
    (d: {
      features: Array<{
        feature: string;
        description: string;
        category: string;
        version?: string;
        entry_date?: string;
        entry_at?: string; // ISO; persisted as created_at
        status?: string;
      }>;
    }) => d,
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: existing } = await supabaseAdmin
      .from("change_log" as any)
      .select("feature");
    const have = new Set(
      ((existing ?? []) as any[]).map((r) => String(r.feature).trim().toLowerCase()),
    );
    const missing = data.features.filter(
      (f) => !have.has(f.feature.trim().toLowerCase()),
    );
    if (!missing.length) return { inserted: 0, features: [] as string[] };
    const rows = missing.map((f) => ({
      feature: f.feature,
      description: f.description,
      category: f.category,
      version: f.version ?? null,
      status: f.status ?? "shipped",
      author: "System",
      entry_date: clampEntryDate(f.entry_date),
      created_at: clampToNowIso(f.entry_at),
    }));
    const { error } = await supabaseAdmin.from("change_log" as any).insert(rows);
    if (error) throw new Error(error.message);
    return { inserted: rows.length, features: rows.map((r) => r.feature) };
  });

/**
 * Read the current review session state from project_memory.
 * The "next" session id is `count + 1` so the UI can preview it before recording.
 */
export const fetchReviewSession = createServerFn({ method: "GET" }).handler(
  async (): Promise<ReviewSessionInfo> => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data } = await supabaseAdmin
      .from("project_memory" as any)
      .select("value")
      .eq("key", "review_sessions")
      .maybeSingle();
    const v = (data as any)?.value ?? {};
    const count = typeof v.count === "number" ? v.count : 0;
    return {
      sessionId: count + 1,
      lastReviewAt: v.last_review_at ?? null,
    };
  },
);

/**
 * Increment the review-session counter and stamp last_review_at. Called when the
 * user generates a fresh AI Review Package so future reviews can scope to
 * "features added since last review".
 */
export const recordReviewSession = createServerFn({ method: "POST" }).handler(
  async (): Promise<ReviewSessionInfo> => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: existing } = await supabaseAdmin
      .from("project_memory" as any)
      .select("value")
      .eq("key", "review_sessions")
      .maybeSingle();
    const prev = (existing as any)?.value ?? {};
    const prevCount = typeof prev.count === "number" ? prev.count : 0;
    const nextCount = prevCount + 1;
    const now = new Date().toISOString();
    const value = { count: nextCount, last_review_at: now };
    const { error } = await supabaseAdmin
      .from("project_memory" as any)
      .upsert({ key: "review_sessions", value, updated_at: now });
    if (error) throw new Error(error.message);
    return { sessionId: nextCount, lastReviewAt: now };
  },
);

/**
 * Auto-sync the roadmap: any feature names listed in `implementedFeatures`
 * that still appear under "planned" or "in_progress" are removed from those
 * buckets and merged into "implemented". Prevents stale roadmap entries from
 * contradicting the actual feature inventory.
 */
export const syncRoadmap = createServerFn({ method: "POST" })
  .inputValidator((d: { implementedFeatures: string[] }) => d)
  .handler(
    async ({
      data,
    }): Promise<{
      moved: { from: "planned" | "in_progress"; feature: string }[];
      planned: string[];
      in_progress: string[];
      implemented: string[];
    }> => {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data: row } = await supabaseAdmin
        .from("project_memory" as any)
        .select("value")
        .eq("key", "roadmap")
        .maybeSingle();
      const v = ((row as any)?.value ?? {}) as {
        implemented?: string[];
        in_progress?: string[];
        planned?: string[];
        future?: string[];
        rejected?: string[];
      };
      const implemented = Array.isArray(v.implemented) ? [...v.implemented] : [];
      const in_progress = Array.isArray(v.in_progress) ? [...v.in_progress] : [];
      const planned = Array.isArray(v.planned) ? [...v.planned] : [];
      const future = Array.isArray(v.future) ? v.future : [];
      const rejected = Array.isArray(v.rejected) ? v.rejected : [];

      const implementedLower = new Set(
        data.implementedFeatures.map((f) => f.trim().toLowerCase()),
      );
      // Match if the roadmap item CONTAINS (or is contained in) any known feature name.
      const matches = (item: string) => {
        const lo = item.trim().toLowerCase();
        for (const f of implementedLower) {
          if (!f) continue;
          if (lo === f || lo.includes(f) || f.includes(lo)) return true;
        }
        return false;
      };

      const moved: { from: "planned" | "in_progress"; feature: string }[] = [];
      const nextPlanned = planned.filter((p) => {
        if (matches(p)) {
          moved.push({ from: "planned", feature: p });
          return false;
        }
        return true;
      });
      const nextInProgress = in_progress.filter((p) => {
        if (matches(p)) {
          moved.push({ from: "in_progress", feature: p });
          return false;
        }
        return true;
      });
      const implSet = new Set(implemented.map((s) => s.trim().toLowerCase()));
      const nextImplemented = [...implemented];
      for (const m of moved) {
        if (!implSet.has(m.feature.trim().toLowerCase())) {
          nextImplemented.push(m.feature);
          implSet.add(m.feature.trim().toLowerCase());
        }
      }

      if (moved.length) {
        const value = {
          implemented: nextImplemented,
          in_progress: nextInProgress,
          planned: nextPlanned,
          future,
          rejected,
        };
        const { error } = await supabaseAdmin
          .from("project_memory" as any)
          .upsert({ key: "roadmap", value, updated_at: new Date().toISOString() });
        if (error) throw new Error(error.message);
      }

      return {
        moved,
        planned: nextPlanned,
        in_progress: nextInProgress,
        implemented: nextImplemented,
      };
    },
  );

