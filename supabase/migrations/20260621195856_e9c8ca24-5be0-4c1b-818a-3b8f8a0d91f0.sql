
-- Clamp future created_at and entry_date values in change_log to now()
UPDATE public.change_log
SET created_at = now()
WHERE created_at > now();

UPDATE public.change_log
SET entry_date = (now() AT TIME ZONE 'America/Chicago')::date
WHERE entry_date > (now() AT TIME ZONE 'America/Chicago')::date;

-- Trigger to prevent future timestamps from ever being inserted again
CREATE OR REPLACE FUNCTION public.clamp_change_log_timestamps()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.created_at IS NULL OR NEW.created_at > now() THEN
    NEW.created_at = now();
  END IF;
  IF NEW.entry_date IS NULL OR NEW.entry_date > (now() AT TIME ZONE 'America/Chicago')::date THEN
    NEW.entry_date = (now() AT TIME ZONE 'America/Chicago')::date;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS change_log_clamp_timestamps ON public.change_log;
CREATE TRIGGER change_log_clamp_timestamps
BEFORE INSERT OR UPDATE ON public.change_log
FOR EACH ROW EXECUTE FUNCTION public.clamp_change_log_timestamps();
