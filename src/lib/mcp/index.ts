import { auth, defineMcp } from "@lovable.dev/mcp-js";
import getSpxPositioning from "./tools/get-spx-positioning";
import getSpyPositioning from "./tools/get-spy-positioning";
import getPositioningDelta from "./tools/get-positioning-delta";

// Direct Supabase host is required for OAuth discovery (RFC 8414).
const projectRef = import.meta.env.VITE_SUPABASE_PROJECT_ID ?? "project-ref-unset";

export default defineMcp({
  name: "institutional-positioning-mcp",
  title: "Institutional Positioning",
  version: "0.1.0",
  instructions:
    "Read-only tools that surface SPX (CBOE) and SPY (Yahoo) options-market institutional positioning: Call/Put/Magnet walls (OI-based), Gamma Wall and Gamma Flip (GEX-based), and day-over-day positioning deltas. All data is public and 15-minute delayed. Use get_spx_positioning or get_spy_positioning for current levels; use get_positioning_delta to see how institutional OI/GEX has shifted since the previous trading day.",
  auth: auth.oauth.issuer({
    issuer: `https://${projectRef}.supabase.co/auth/v1`,
    acceptedAudiences: "authenticated",
  }),
  tools: [getSpxPositioning, getSpyPositioning, getPositioningDelta],
});
