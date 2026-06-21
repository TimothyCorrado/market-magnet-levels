
CREATE TABLE public.project_memory (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.project_memory TO anon, authenticated;
GRANT ALL ON public.project_memory TO service_role;
ALTER TABLE public.project_memory ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Public read project_memory" ON public.project_memory FOR SELECT USING (true);
CREATE POLICY "Public write project_memory" ON public.project_memory FOR INSERT WITH CHECK (true);
CREATE POLICY "Public update project_memory" ON public.project_memory FOR UPDATE USING (true) WITH CHECK (true);

CREATE TABLE public.change_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  entry_date DATE NOT NULL DEFAULT CURRENT_DATE,
  feature TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'shipped',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.change_log TO anon, authenticated;
GRANT ALL ON public.change_log TO service_role;
ALTER TABLE public.change_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Public read change_log" ON public.change_log FOR SELECT USING (true);
CREATE POLICY "Public insert change_log" ON public.change_log FOR INSERT WITH CHECK (true);
CREATE POLICY "Public update change_log" ON public.change_log FOR UPDATE USING (true) WITH CHECK (true);

INSERT INTO public.project_memory (key, value) VALUES
('goal', '{"text":"Build an institutional-grade options-flow dashboard that surfaces high-probability SPY/SPX setups via wall/gamma analysis and historical outcomes."}'::jsonb),
('trading_style', '{"text":"Intraday / 0DTE-friendly directional and mean-reversion plays using SPX options structure for confirmation."}'::jsonb),
('target_user', '{"text":"Active retail options trader who wants institutional-style positioning data without a Bloomberg terminal."}'::jsonb),
('philosophy', '{"text":"Data integrity over user controls. Historical outcomes beat theoretical probabilities. SPX confirmation strengthens SPY levels."}'::jsonb),
('lessons', '{"items":["Snapshot collection must be backend-driven, not browser-driven","Yahoo does not publish SPX OI — premium-depth proxy is required","Multiple walls converging on one strike is signal, not a bug","Auto Snapshot toggle was removed to prevent accidental disablement"]}'::jsonb),
('discoveries', '{"items":["Gamma Wall is often more important than Magnet intraday","Trend days can ignore Magnet","SPY/SPX confluence improves confidence","Wall migration appears highly predictive","Institutional clustering strengthens support/resistance","Historical outcomes are more valuable than theoretical probabilities"]}'::jsonb),
('roadmap', '{"implemented":["Market Walls","Strike Map","Historical Intelligence","Auto Snapshot System","SPX Institutional Confirmation","SPX Contract Optimizer","Snapshot Audit","Setup Outcome Tracker","Diagnostics Report","AI Review Package"],"in_progress":["Trade Planner refinements","Confluence weighting calibration"],"planned":["ES Futures Confirmation","Wall Agreement Score","Trade Planner 2.0","Historical Win Rates per setup"],"future":["VIX Confirmation","Intraday Regime Detection","Probability Engine v2","Email Alerts","Paper Trading","Position Sizing Assistant","Historical Pattern Recognition","Auto Take Profit Suggestions"],"rejected":["User-toggleable Auto Snapshot (data integrity risk)"]}'::jsonb);

INSERT INTO public.change_log (entry_date, feature, description, status) VALUES
(CURRENT_DATE, 'AI Review Package', 'Added /ai-review page that generates a one-click Markdown report for AI review.', 'shipped'),
(CURRENT_DATE, 'Project Memory', 'Persistent project_memory and change_log tables seeded with goals, lessons, and discoveries.', 'shipped');
