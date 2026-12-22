-- research_funnel_events: steps of the email-code signup on /research/<slug>/.
-- No email, account id or IP address is stored. Written by the research-funnel
-- edge function (service role) only.
create table if not exists public.research_funnel_events (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  event text not null check (event in ('card_view','email_submitted','code_sent','code_verified','report_opened','error')),
  page_slug text not null check (char_length(page_slug) <= 141),
  locale text not null check (locale in ('ru','en')),
  utm_source text check (char_length(utm_source) <= 64),
  utm_medium text check (char_length(utm_medium) <= 64),
  utm_campaign text check (char_length(utm_campaign) <= 64),
  tab_id uuid not null,
  error_code text check (char_length(error_code) <= 40)
);
create index if not exists research_funnel_events_created_idx on public.research_funnel_events (created_at desc);
create index if not exists research_funnel_events_tab_idx on public.research_funnel_events (tab_id, created_at desc);
alter table public.research_funnel_events enable row level security;
revoke all on public.research_funnel_events from anon, authenticated;
comment on table public.research_funnel_events is 'Anonymous funnel events of the report-page signup (research-funnel edge function).';
