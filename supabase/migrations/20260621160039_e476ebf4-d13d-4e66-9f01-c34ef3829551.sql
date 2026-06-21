
ALTER TABLE public.change_log
  ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'New Feature',
  ADD COLUMN IF NOT EXISTS version text,
  ADD COLUMN IF NOT EXISTS author text NOT NULL DEFAULT 'System';

CREATE INDEX IF NOT EXISTS change_log_feature_lower_idx
  ON public.change_log ((lower(feature)));
