
CREATE TABLE public.options_cache (
  cache_key TEXT PRIMARY KEY,
  data JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
GRANT SELECT ON public.options_cache TO anon, authenticated;
GRANT ALL ON public.options_cache TO service_role;
ALTER TABLE public.options_cache ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Public read cache" ON public.options_cache FOR SELECT USING (true);
