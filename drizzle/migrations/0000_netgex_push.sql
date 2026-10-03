CREATE TABLE public.push_subscriptions (
  endpoint text PRIMARY KEY,
  p256dh text NOT NULL,
  auth text NOT NULL,
  inst text NOT NULL DEFAULT 'SPY',
  threshold_m numeric NOT NULL DEFAULT 100,
  states jsonb,
  last_sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
GRANT ALL ON public.push_subscriptions TO service_role;
ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;
CREATE EXTENSION IF NOT EXISTS pg_net;
INSERT INTO public.project_memory (key, value)
VALUES ('netgex_cron_token', jsonb_build_object('token', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')))
ON CONFLICT (key) DO NOTHING;