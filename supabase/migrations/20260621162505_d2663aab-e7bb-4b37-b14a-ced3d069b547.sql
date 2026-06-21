ALTER TABLE public.setup_outcomes
  ADD COLUMN IF NOT EXISTS futures_overnight_pct numeric NULL,
  ADD COLUMN IF NOT EXISTS futures_score integer NULL,
  ADD COLUMN IF NOT EXISTS futures_state text NULL;

CREATE INDEX IF NOT EXISTS idx_setup_outcomes_futures_state
  ON public.setup_outcomes (ticker, futures_state)
  WHERE futures_state IS NOT NULL;