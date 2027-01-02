-- Voice notes to @BelfedDraftsBot, stage 1 (2026-12-02).
--
-- The owner records a daily voice note with market thoughts and sends it to
-- @BelfedDraftsBot. The edge function drafts-bot-webhook transcribes it and
-- replies in the same chat with three things: a draft post, a short recording
-- plan and a list of tickers and numbers to verify. Nothing is published: the
-- owner copies what he needs into the existing editor.
--
-- This migration adds:
--   1. public.draft_voice_notes: one row per voice note (dedupe by Telegram
--      update_id, transcript, drafts, models used, errors). Service role only.
--   2. app_secrets key drafts_bot_gate: random value that Telegram sends back
--      in X-Telegram-Bot-Api-Secret-Token. Generated here so that it never
--      appears in chat, logs or the repository.
--
-- Unchanged: tg_send_draft / tg_send_photo / tg_send_media_group /
-- tg_delete_msg and every job that calls them. A webhook does not affect
-- outgoing messages of the bot.
--
-- Rollback:
--   select net.http_post(
--     url := 'https://api.telegram.org/bot' || value || '/deleteWebhook',
--     body := '{}'::jsonb)
--   from public.app_secrets where key = 'telegram_drafts_bot_token';
--   -- then delete the edge function drafts-bot-webhook, and:
--   drop table if exists public.draft_voice_notes;
--   delete from public.app_secrets where key = 'drafts_bot_gate';

create table if not exists public.draft_voice_notes (
  id                bigint generated always as identity primary key,
  update_id         bigint unique,
  chat_id           bigint not null,
  message_id        bigint,
  msg_ts            timestamptz,
  file_id           text,
  duration_s        integer,
  mime_type         text,
  caption           text,
  is_test           boolean not null default false,
  status            text not null default 'received'
                    check (status in ('received', 'done', 'empty', 'error')),
  error             text,
  transcript        text,
  post_text         text,
  plan_text         text,
  check_text        text,
  result            jsonb,
  stt_model         text,
  llm_model         text,
  reply_message_ids bigint[],
  created_at        timestamptz not null default now(),
  processed_at      timestamptz
);

comment on table public.draft_voice_notes is
  'Owner voice notes sent to @BelfedDraftsBot: transcript and drafts (post, recording plan, check list). Written by edge function drafts-bot-webhook. Service role only.';

alter table public.draft_voice_notes enable row level security;
revoke all on table public.draft_voice_notes from anon, authenticated;

create index if not exists draft_voice_notes_created_idx
  on public.draft_voice_notes (created_at desc);

insert into public.app_secrets (key, value, description)
values (
  'drafts_bot_gate',
  encode(extensions.gen_random_bytes(32), 'hex'),
  'Webhook secret for @BelfedDraftsBot (X-Telegram-Bot-Api-Secret-Token), checked by edge function drafts-bot-webhook'
)
on conflict (key) do nothing;
