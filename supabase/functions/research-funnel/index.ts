// research-funnel: signup on public report pages (/research/<slug>/).
//
//   POST {action:"event", event, slug, lang, tab_id, utm_*, error_code}
//        anonymous funnel step -> research_funnel_events.
//   POST {action:"consent", lang, slug} with the user's JWT
//        records the optional research-email consent ticked next to the email
//        field. The address is already verified by the sign-in code, so no
//        confirmation email is sent.
//
// Deploy with verify_jwt=false: events are anonymous; "consent" checks the JWT itself.

import { createClient } from "jsr:@supabase/supabase-js@2";
import { createHandler } from "./handler.mjs";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

Deno.serve(createHandler(db));
