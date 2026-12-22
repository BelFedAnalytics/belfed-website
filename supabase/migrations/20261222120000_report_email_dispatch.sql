-- Report email: the dispatcher used to stamp email_sent_at BEFORE calling analytics-email-send,
-- which then answered "already sent" and delivered nothing. Now the dispatcher only claims the
-- report; email_sent_at is written by the function after a real send.
-- Apply before deploying analytics-email-send v15. Existing email_sent_at values are not touched.
ALTER TABLE public.analytics_reports
  ADD COLUMN IF NOT EXISTS email_dispatch_claimed_at timestamptz,
  ADD COLUMN IF NOT EXISTS email_dispatch_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS email_dispatch_error text;

COMMENT ON COLUMN public.analytics_reports.email_dispatch_claimed_at IS 'Lease of a running email send (cron or manual), 15 minutes';
COMMENT ON COLUMN public.analytics_reports.email_dispatch_attempts IS 'Automatic attempts: 1-3 send, the 4th only reports the failure to the owner';
COMMENT ON COLUMN public.analytics_reports.email_dispatch_error IS 'Last email failure code, no addresses';

CREATE OR REPLACE FUNCTION public.email_dispatch_pending_reports()
 RETURNS TABLE(report_id uuid, request_id bigint)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
DECLARE
  v_bot_secret text;
  v_supabase_url text := 'https://obujqvqqmyfcfflhqvud.supabase.co';
  r RECORD;
  v_request_id bigint;
BEGIN
  SELECT decrypted_secret INTO v_bot_secret
    FROM vault.decrypted_secrets WHERE name = 'belfed_cron_secret' LIMIT 1;

  IF v_bot_secret IS NULL THEN
    RAISE WARNING 'email_dispatch: belfed_cron_secret not found in vault';
    RETURN;
  END IF;

  FOR r IN
    UPDATE public.analytics_reports a
    SET email_dispatch_claimed_at = now(),
        email_dispatch_attempts = a.email_dispatch_attempts + 1
    WHERE a.id IN (
      SELECT p.id FROM public.analytics_reports p
      WHERE p.status = 'published'
        AND p.email_sent_at IS NULL
        AND (p.email_send_to_premium = true OR p.email_send_to_leads = true)
        AND COALESCE(p.email_send_at, p.published_at + interval '30 minutes') <= now()
        AND p.email_dispatch_attempts < 4
        AND (p.email_dispatch_claimed_at IS NULL
             OR p.email_dispatch_claimed_at < now() - interval '15 minutes')
      ORDER BY p.published_at
      LIMIT 5
      FOR UPDATE SKIP LOCKED
    )
    RETURNING a.id, a.email_dispatch_attempts AS attempt
  LOOP
    SELECT net.http_post(
      url := v_supabase_url || '/functions/v1/analytics-email-send',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'x-bot-secret', v_bot_secret
      ),
      body := jsonb_build_object('report_id', r.id, 'source', 'cron', 'attempt', r.attempt),
      timeout_milliseconds := 90000
    ) INTO v_request_id;

    report_id := r.id;
    request_id := v_request_id;
    RETURN NEXT;
  END LOOP;
  RETURN;
END;
$function$;
