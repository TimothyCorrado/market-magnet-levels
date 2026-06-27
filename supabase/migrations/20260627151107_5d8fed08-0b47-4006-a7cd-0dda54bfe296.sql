
ALTER TABLE public.chain_snapshots
  ADD COLUMN IF NOT EXISTS snap_type TEXT NOT NULL DEFAULT 'intraday';

ALTER TABLE public.chain_snapshots
  DROP CONSTRAINT IF EXISTS chain_snapshots_unique;

ALTER TABLE public.chain_snapshots
  ADD CONSTRAINT chain_snapshots_unique
  UNIQUE (symbol, expiration, snap_date, snap_type);

CREATE INDEX IF NOT EXISTS chain_snapshots_lookup_idx
  ON public.chain_snapshots (symbol, snap_date DESC, snap_type);
