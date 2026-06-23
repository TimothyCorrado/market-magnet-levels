
CREATE TABLE IF NOT EXISTS public.day_validations (
  id uuid primary key default gen_random_uuid(),
  ticker text not null,
  trade_date date not null,
  premarket jsonb,
  intraday_latest jsonb,
  close jsonb,
  open_price numeric,
  high_price numeric,
  low_price numeric,
  close_price numeric,
  day_type text,
  scorecard jsonb,
  migration jsonb,
  accuracy jsonb,
  lessons jsonb,
  finalized boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (ticker, trade_date)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.day_validations TO anon, authenticated;
GRANT ALL ON public.day_validations TO service_role;

ALTER TABLE public.day_validations ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Public read day_validations" ON public.day_validations FOR SELECT USING (true);
CREATE POLICY "Public insert day_validations" ON public.day_validations FOR INSERT WITH CHECK (true);
CREATE POLICY "Public update day_validations" ON public.day_validations FOR UPDATE USING (true) WITH CHECK (true);

CREATE INDEX IF NOT EXISTS day_validations_ticker_date_idx
  ON public.day_validations (ticker, trade_date DESC);
