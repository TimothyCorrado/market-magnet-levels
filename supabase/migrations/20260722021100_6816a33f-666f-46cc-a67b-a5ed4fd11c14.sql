
-- Lock down public write/read access on internal tables.
-- All server code uses supabaseAdmin (service_role) which bypasses RLS.
-- No client code reads or writes these tables directly.

DROP POLICY IF EXISTS "Public insert change_log" ON public.change_log;
DROP POLICY IF EXISTS "Public update change_log" ON public.change_log;
DROP POLICY IF EXISTS "Public read change_log" ON public.change_log;

DROP POLICY IF EXISTS "Public insert day_validations" ON public.day_validations;
DROP POLICY IF EXISTS "Public update day_validations" ON public.day_validations;
DROP POLICY IF EXISTS "Public read day_validations" ON public.day_validations;

DROP POLICY IF EXISTS "Public write project_memory" ON public.project_memory;
DROP POLICY IF EXISTS "Public update project_memory" ON public.project_memory;
DROP POLICY IF EXISTS "Public read project_memory" ON public.project_memory;

DROP POLICY IF EXISTS "Public insert setup_outcomes" ON public.setup_outcomes;
DROP POLICY IF EXISTS "Public update setup_outcomes" ON public.setup_outcomes;
DROP POLICY IF EXISTS "Public read setup_outcomes" ON public.setup_outcomes;

DROP POLICY IF EXISTS "Public insert snapshots" ON public.snapshots;
DROP POLICY IF EXISTS "Public read snapshots" ON public.snapshots;

DROP POLICY IF EXISTS "Public read cache" ON public.options_cache;

-- Revoke Data API access from anon/authenticated; keep service_role only.
REVOKE ALL ON public.change_log FROM anon, authenticated;
REVOKE ALL ON public.day_validations FROM anon, authenticated;
REVOKE ALL ON public.project_memory FROM anon, authenticated;
REVOKE ALL ON public.setup_outcomes FROM anon, authenticated;
REVOKE ALL ON public.snapshots FROM anon, authenticated;
REVOKE ALL ON public.options_cache FROM anon, authenticated;

GRANT ALL ON public.change_log TO service_role;
GRANT ALL ON public.day_validations TO service_role;
GRANT ALL ON public.project_memory TO service_role;
GRANT ALL ON public.setup_outcomes TO service_role;
GRANT ALL ON public.snapshots TO service_role;
GRANT ALL ON public.options_cache TO service_role;
