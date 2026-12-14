-- PDF attachments for analytics reports and analysis posts.
-- RU/EN get separate files, same pattern as localized covers.
-- Migration is idempotent: safe to re-run.

-- Analytics reports ("Аналитика" block): link to the PDF in public storage.
alter table analytics_reports
  add column if not exists pdf_url_ru text,
  add column if not exists pdf_url_en text;

comment on column analytics_reports.pdf_url_ru is 'Public storage URL of the RU PDF version, optional';
comment on column analytics_reports.pdf_url_en is 'Public storage URL of the EN PDF version, optional';

-- Analysis posts ("Анализ активов" block): link + ids of the Telegram document
-- messages sent as replies to the main post (needed for delete).
alter table analysis_posts
  add column if not exists pdf_url_ru text,
  add column if not exists pdf_url_en text,
  add column if not exists pdf_message_id_ru bigint,
  add column if not exists pdf_message_id_en bigint;

-- Atomic lease shared by publish and attachment retries, not a delivery receipt.
alter table public.analysis_posts
  add column if not exists tg_delivery_claimed_at timestamptz;

comment on column analysis_posts.pdf_url_ru is 'Public storage URL of the RU PDF version, optional';
comment on column analysis_posts.pdf_url_en is 'Public storage URL of the EN PDF version, optional';
comment on column analysis_posts.pdf_message_id_ru is 'Telegram message id of the RU PDF document reply, optional';
comment on column analysis_posts.pdf_message_id_en is 'Telegram message id of the EN PDF document reply, optional';

-- The analysis-images bucket also hosts charts (images). PDFs live under the
-- pdf/ path in the same bucket. If the bucket has a restrictive mime list,
-- extend it with application/pdf; if mime types are unrestricted (null), the
-- bucket already accepts PDFs and we leave it alone.
update storage.buckets
  set allowed_mime_types = array_append(allowed_mime_types, 'application/pdf')
  where id = 'analysis-images'
    and allowed_mime_types is not null
    and not ('application/pdf' = any(allowed_mime_types));
