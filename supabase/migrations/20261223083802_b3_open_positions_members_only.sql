-- B-3 (2026-12-23). Owner decision of 2026-12-22: open positions are material
-- for members only.
--
-- 1) get_open_position_links(): returns rows only to a signed-in caller who
--    currently has access (public.user_has_access: active subscription, trial
--    that has not ended, or admin). It is the same rule the row-level policy
--    "subscribers_read_open" on public.active_positions already uses.
--    The status list now matches that policy: the value 'partial' is removed,
--    the check constraint on active_positions.status never allowed it.
--    Anonymous execute is revoked. Before this change anyone holding the
--    public key could list all open positions (asset, direction, entry price,
--    opening date, Telegram message ids).
-- 2) public_trade_lifecycle: only fully closed positions. A partially closed
--    position is still open, so its entry, stop and events must not be public.
--    Column list, order and types are unchanged.
--
-- Rollback: see the commented block at the end of this file.

CREATE OR REPLACE FUNCTION public.get_open_position_links()
RETURNS TABLE (
  asset_class text,
  ticker text,
  direction text,
  entry_price numeric,
  opened_at timestamptz,
  message_id_en bigint,
  message_id_ru bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT
    ap.asset_class,
    upper(ap.ticker) AS ticker,
    ap.direction,
    ap.entry_price,
    ap.opened_at,
    opened.message_id_en,
    opened.message_id_ru
  FROM public.active_positions ap
  JOIN LATERAL (
    SELECT pe.message_id_en, pe.message_id_ru
    FROM public.position_events pe
    WHERE pe.position_id = ap.id
      AND pe.event_type = 'opened'
      AND (pe.message_id_en IS NOT NULL OR pe.message_id_ru IS NOT NULL)
    ORDER BY pe.triggered_at ASC, pe.id ASC
    LIMIT 1
  ) opened ON true
  WHERE ap.status IN ('open', 'partially_closed')
    AND ap.merged_into IS NULL
    AND (SELECT public.user_has_access((SELECT auth.uid())));
$function$;

REVOKE ALL ON FUNCTION public.get_open_position_links() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_open_position_links() FROM anon;
GRANT EXECUTE ON FUNCTION public.get_open_position_links() TO authenticated, service_role;

COMMENT ON FUNCTION public.get_open_position_links() IS
  'Member-only metadata for dashboards: open-position identity, opening date and RU/EN Telegram message IDs. Returns rows only when user_has_access(auth.uid()) is true; no anonymous execute (B-3, 2026-12-23).';

CREATE OR REPLACE VIEW public.public_trade_lifecycle AS
 SELECT ap.id AS position_id,
    ap.asset_class,
    upper(ap.ticker) AS ticker,
    ap.direction,
    ap.status,
    ap.entry_price,
    ap.stop_price,
    ap.exit_price,
    ap.result_rr,
    COALESCE(ap.risk_r, 1.00) AS risk_r,
    ap.opened_at,
    ap.closed_at,
    ap.tradingview_url,
    pe.id AS event_id,
    pe.event_type,
    pe.triggered_price,
    pe.triggered_at,
    pe.payload ->> 'new_stop'::text AS new_stop,
    pe.payload ->> 'old_stop'::text AS old_stop,
    pe.payload ->> 'comment_en'::text AS comment_en,
    pe.payload ->> 'comment_ru'::text AS comment_ru,
    pe.message_id_en IS NOT NULL OR pe.message_id_ru IS NOT NULL AS has_tg_message,
    pe.message_id_en,
    pe.message_id_ru,
    pe.chart_url
   FROM public.active_positions ap
     LEFT JOIN public.position_events pe ON pe.position_id = ap.id
  WHERE ap.status = 'closed'::text
    AND pe.event_type IS NOT NULL
    AND pe.event_type <> 'edited'::text;

COMMENT ON VIEW public.public_trade_lifecycle IS
  'Public lifecycle of fully closed positions only. Partially closed positions are still open and are excluded (B-3, 2026-12-23).';

-- Rollback. WARNING: a full rollback re-opens the data to anonymous callers.
-- Do not run it automatically; if the member dashboard misbehaves, fix forward.
-- Statements that restore the state captured right before this migration:
--
--   -- Full rollback re-opens the data to anonymous callers. Do not run it automatically; prefer fixing forward.
--   -- Function owner: postgres; ACL: {postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres}
--   -- View owner: postgres; ACL: {postgres=arwdDxtm/postgres,anon=arwdDxtm/postgres,authenticated=arwdDxtm/postgres,service_role=arwdDxtm/postgres}; reloptions: ''
--
--   CREATE OR REPLACE FUNCTION public.get_open_position_links()
--    RETURNS TABLE(asset_class text, ticker text, direction text, entry_price numeric, opened_at timestamp with time zone, message_id_en bigint, message_id_ru bigint)
--    LANGUAGE sql
--    STABLE SECURITY DEFINER
--    SET search_path TO ''
--   AS $function$
--     SELECT
--       ap.asset_class,
--       upper(ap.ticker) AS ticker,
--       ap.direction,
--       ap.entry_price,
--       ap.opened_at,
--       opened.message_id_en,
--       opened.message_id_ru
--     FROM public.active_positions ap
--     JOIN LATERAL (
--       SELECT pe.message_id_en, pe.message_id_ru
--       FROM public.position_events pe
--       WHERE pe.position_id = ap.id
--         AND pe.event_type = 'opened'
--         AND (pe.message_id_en IS NOT NULL OR pe.message_id_ru IS NOT NULL)
--       ORDER BY pe.triggered_at ASC, pe.id ASC
--       LIMIT 1
--     ) opened ON true
--     WHERE ap.status IN ('open', 'partial', 'partially_closed')
--       AND ap.merged_into IS NULL;
--   $function$;
--
--   REVOKE ALL ON FUNCTION public.get_open_position_links() FROM PUBLIC;
--   GRANT EXECUTE ON FUNCTION public.get_open_position_links() TO anon, authenticated, service_role;
--   COMMENT ON FUNCTION public.get_open_position_links() IS 'Whitelisted public metadata for member dashboards: open-position identity, opening date, and RU/EN Telegram message IDs only.';
--
--   CREATE OR REPLACE VIEW public.public_trade_lifecycle AS
--   SELECT ap.id AS position_id,
--       ap.asset_class,
--       upper(ap.ticker) AS ticker,
--       ap.direction,
--       ap.status,
--       ap.entry_price,
--       ap.stop_price,
--       ap.exit_price,
--       ap.result_rr,
--       COALESCE(ap.risk_r, 1.00) AS risk_r,
--       ap.opened_at,
--       ap.closed_at,
--       ap.tradingview_url,
--       pe.id AS event_id,
--       pe.event_type,
--       pe.triggered_price,
--       pe.triggered_at,
--       pe.payload ->> 'new_stop'::text AS new_stop,
--       pe.payload ->> 'old_stop'::text AS old_stop,
--       pe.payload ->> 'comment_en'::text AS comment_en,
--       pe.payload ->> 'comment_ru'::text AS comment_ru,
--       pe.message_id_en IS NOT NULL OR pe.message_id_ru IS NOT NULL AS has_tg_message,
--       pe.message_id_en,
--       pe.message_id_ru,
--       pe.chart_url
--      FROM active_positions ap
--        LEFT JOIN position_events pe ON pe.position_id = ap.id
--     WHERE (ap.status = ANY (ARRAY['closed'::text, 'partially_closed'::text])) AND pe.event_type IS NOT NULL AND pe.event_type <> 'edited'::text;
--   COMMENT ON VIEW public.public_trade_lifecycle IS NULL;
