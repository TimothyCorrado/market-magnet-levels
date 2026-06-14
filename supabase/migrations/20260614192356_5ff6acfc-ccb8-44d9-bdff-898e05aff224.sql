
ALTER TABLE public.snapshots
  ADD COLUMN IF NOT EXISTS expected_move numeric,
  ADD COLUMN IF NOT EXISTS supports jsonb,
  ADD COLUMN IF NOT EXISTS resistances jsonb,
  ADD COLUMN IF NOT EXISTS vwap numeric,
  ADD COLUMN IF NOT EXISTS bucket_ts timestamptz;

UPDATE public.snapshots
  SET bucket_ts = to_timestamp(floor(extract(epoch from created_at) / 300) * 300)
  WHERE bucket_ts IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS snapshots_ticker_exp_bucket_uniq
  ON public.snapshots (ticker, expiration, bucket_ts);
