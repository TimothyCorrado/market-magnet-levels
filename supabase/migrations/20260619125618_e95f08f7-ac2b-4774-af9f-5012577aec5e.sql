
CREATE TABLE public.setup_outcomes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trade_date date NOT NULL,
  ticker text NOT NULL,
  day_type text,
  gamma_regime text,
  wall_migration_score numeric,
  wall_migration_class text,
  gamma_migration_score numeric,
  gamma_migration_class text,
  call_grade text,
  put_grade text,
  call_score numeric,
  put_score numeric,
  institutional_gravity numeric,
  top_confluence_strike numeric,
  top_confluence_score numeric,
  open_price numeric NOT NULL,
  close_price numeric NOT NULL,
  high_price numeric,
  low_price numeric,
  call_success boolean,
  put_success boolean,
  favorable_excursion_pct numeric,
  adverse_excursion_pct numeric,
  move_pct numeric,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (ticker, trade_date)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.setup_outcomes TO anon, authenticated;
GRANT ALL ON public.setup_outcomes TO service_role;

ALTER TABLE public.setup_outcomes ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Public read setup_outcomes" ON public.setup_outcomes FOR SELECT USING (true);
CREATE POLICY "Public insert setup_outcomes" ON public.setup_outcomes FOR INSERT WITH CHECK (true);
CREATE POLICY "Public update setup_outcomes" ON public.setup_outcomes FOR UPDATE USING (true) WITH CHECK (true);
