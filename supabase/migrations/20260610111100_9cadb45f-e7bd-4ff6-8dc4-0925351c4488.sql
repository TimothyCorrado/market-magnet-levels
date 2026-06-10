
CREATE TABLE public.snapshots (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  ticker TEXT NOT NULL,
  expiration TEXT NOT NULL,
  current_price NUMERIC NOT NULL,
  call_wall NUMERIC,
  put_wall NUMERIC,
  oi_magnet NUMERIC,
  gamma_wall NUMERIC,
  gamma_magnet NUMERIC,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);
CREATE INDEX idx_snapshots_ticker_exp ON public.snapshots(ticker, expiration, created_at DESC);
GRANT SELECT, INSERT ON public.snapshots TO anon;
GRANT SELECT, INSERT ON public.snapshots TO authenticated;
GRANT ALL ON public.snapshots TO service_role;
ALTER TABLE public.snapshots ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Public read snapshots" ON public.snapshots FOR SELECT USING (true);
CREATE POLICY "Public insert snapshots" ON public.snapshots FOR INSERT WITH CHECK (true);
