
ALTER TABLE public.change_log
  ADD COLUMN IF NOT EXISTS source_prompt text;

CREATE INDEX IF NOT EXISTS change_log_created_at_idx ON public.change_log (created_at DESC);
