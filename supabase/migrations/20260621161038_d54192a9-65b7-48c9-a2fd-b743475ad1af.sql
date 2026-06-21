
ALTER TABLE public.setup_outcomes
  ADD COLUMN IF NOT EXISTS setup_fingerprint text,
  ADD COLUMN IF NOT EXISTS bias text,
  ADD COLUMN IF NOT EXISTS spx_confirm_strength text,
  ADD COLUMN IF NOT EXISTS position_vs_gamma text,
  ADD COLUMN IF NOT EXISTS position_vs_magnet text,
  ADD COLUMN IF NOT EXISTS wall_agreement_score numeric,
  ADD COLUMN IF NOT EXISTS trade_quality_score numeric,
  ADD COLUMN IF NOT EXISTS confidence_score numeric,
  ADD COLUMN IF NOT EXISTS target_hit_gamma_wall boolean,
  ADD COLUMN IF NOT EXISTS target_hit_magnet boolean,
  ADD COLUMN IF NOT EXISTS target_hit_call_wall boolean,
  ADD COLUMN IF NOT EXISTS target_hit_put_wall boolean,
  ADD COLUMN IF NOT EXISTS minutes_to_gamma_wall integer,
  ADD COLUMN IF NOT EXISTS minutes_to_magnet integer,
  ADD COLUMN IF NOT EXISTS minutes_to_call_wall integer,
  ADD COLUMN IF NOT EXISTS minutes_to_put_wall integer;

CREATE INDEX IF NOT EXISTS setup_outcomes_fingerprint_idx
  ON public.setup_outcomes (setup_fingerprint);

CREATE INDEX IF NOT EXISTS setup_outcomes_ticker_fingerprint_idx
  ON public.setup_outcomes (ticker, setup_fingerprint);
