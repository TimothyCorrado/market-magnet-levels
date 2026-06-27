
CREATE TABLE public.chain_snapshots (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  symbol TEXT NOT NULL,
  expiration TEXT NOT NULL,
  snap_date DATE NOT NULL,
  captured_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  spot NUMERIC,
  strikes JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT chain_snapshots_unique UNIQUE (symbol, expiration, snap_date)
);

CREATE INDEX chain_snapshots_symbol_date_idx
  ON public.chain_snapshots (symbol, snap_date DESC);

GRANT SELECT ON public.chain_snapshots TO anon, authenticated;
GRANT ALL ON public.chain_snapshots TO service_role;

ALTER TABLE public.chain_snapshots ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Chain snapshots are publicly readable"
  ON public.chain_snapshots
  FOR SELECT
  USING (true);
