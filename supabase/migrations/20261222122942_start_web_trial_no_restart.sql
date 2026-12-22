-- Web trial is granted once by trg_profiles_autostart_trial. start_web_trial must
-- not move an existing window and must not set trial_started_at (that marks a
-- Telegram claim). Applied to production 2026-12-22.
create or replace function public.start_web_trial(
  p_user_id uuid, p_lang text default 'ru', p_source text default 'web_signup',
  p_privacy_consent_at timestamptz default null, p_terms_consent_at timestamptz default null,
  p_consent_ip text default null, p_consent_ua text default null, p_consent_locale text default null)
returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare
  v_days int;
  v_now timestamptz := now();
  v_end timestamptz;
  v_prof public.profiles%rowtype;
  v_lang text;
begin
  if p_user_id is null then
    return jsonb_build_object('ok', false, 'error', 'user_id_required');
  end if;
  v_lang := coalesce(nullif(p_lang, ''), 'ru');
  if v_lang not in ('ru','en') then v_lang := 'ru'; end if;

  select * into v_prof from public.profiles where id = p_user_id for update;
  if v_prof.id is null then
    return jsonb_build_object('ok', false, 'error', 'profile_not_found');
  end if;

  if v_prof.subscription_status in ('active','admin') then
    return jsonb_build_object('ok', true, 'user_id', v_prof.id, 'status', v_prof.subscription_status,
      'already_active', true, 'trial_end', v_prof.trial_end);
  end if;

  -- A trial window already exists: never move it. Only fill missing consent
  -- right after registration.
  if v_prof.trial_started_at is not null or v_prof.trial_end is not null
     or v_prof.subscription_status is distinct from 'trial' then
    if v_prof.created_at > v_now - interval '1 hour' then
      update public.profiles
      set privacy_consent_at = coalesce(privacy_consent_at, p_privacy_consent_at),
          terms_consent_at   = coalesce(terms_consent_at,   p_terms_consent_at),
          consent_ip         = coalesce(consent_ip,         p_consent_ip),
          consent_user_agent = coalesce(consent_user_agent, p_consent_ua),
          consent_locale     = coalesce(consent_locale,     p_consent_locale)
      where id = p_user_id;
    end if;
    return jsonb_build_object('ok', true, 'user_id', v_prof.id, 'status', v_prof.subscription_status,
      'trial_end', v_prof.trial_end, 'already_started', true);
  end if;

  v_days := coalesce((select value::int from public.config where key = 'trial_days'), 14);
  v_end := v_now + make_interval(days => v_days);
  update public.profiles
  set trial_start = v_now,
      trial_end = v_end,
      subscription_plan = coalesce(subscription_plan, 'trial'),
      subscription_expires_at = coalesce(subscription_expires_at, v_end),
      trial_source = coalesce(trial_source, p_source),
      lang = coalesce(lang, v_lang),
      privacy_consent_at = coalesce(privacy_consent_at, p_privacy_consent_at),
      terms_consent_at   = coalesce(terms_consent_at,   p_terms_consent_at),
      consent_ip         = coalesce(consent_ip,         p_consent_ip),
      consent_user_agent = coalesce(consent_user_agent, p_consent_ua),
      consent_locale     = coalesce(consent_locale,     p_consent_locale),
      updated_at = v_now
  where id = p_user_id;
  return jsonb_build_object('ok', true, 'user_id', p_user_id, 'status', 'trial',
    'trial_end', v_end, 'trial_days', v_days);
end;
$function$;
