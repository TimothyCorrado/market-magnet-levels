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
  feature: string;
  description: string;
  status: string;
  category: ChangeCategory | string;
  version: string | null;
  author: string;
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
      .select("id, entry_date, feature, description, status, category, version, author")
      .order("entry_date", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(100);
    return ((data ?? []) as any[]).map((r) => ({
      id: r.id,
      entry_date: r.entry_date,
      feature: r.feature,
      description: r.description,
      status: r.status,
      category: r.category ?? "New Feature",
      version: r.version ?? null,
      author: r.author ?? "System",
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

export const addChangeLogEntry = createServerFn({ method: "POST" })
  .inputValidator(
    (d: {
      feature: string;
      description: string;
      status?: string;
      category?: string;
      version?: string;
      author?: string;
    }) => d,
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin
      .from("change_log" as any)
      .insert({
        feature: data.feature,
        description: data.description,
        status: data.status ?? "shipped",
        category: data.category ?? "New Feature",
        version: data.version ?? null,
        author: data.author ?? "User",
      });
    if (error) throw new Error(error.message);
    return { ok: true };
  });

/**
 * Backfills change_log with any KNOWN_FEATURES rows that are missing.
 * Compared case-insensitively on `feature`. Returns the inserted rows.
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
      ...(f.entry_date ? { entry_date: f.entry_date } : {}),
    }));
    const { error } = await supabaseAdmin.from("change_log" as any).insert(rows);
    if (error) throw new Error(error.message);
    return { inserted: rows.length, features: rows.map((r) => r.feature) };
  });
