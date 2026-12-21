-- TravelLab Approve · 031 · фото не повторюються (Сет T2, 21.12.2026)
-- Запуск: Supabase → SQL Editor → Run (повторний запуск безпечний). Лише додає колонки / індекс / view — нічого не видаляє і не змінює.
-- Після запуску: один раз бекфіл відбитків — POST /api/publish {action:'photo_hash', limit:150} з X-TL-Secret (2–3 рази, поки left = 0).
--
-- phash  — dHash 256 біт (64 hex) зі server/phash.ts; той самий кадр під різними media_id дає відстань ≤ 56.
-- dup_of — канонічне фото групи однакових кадрів (найстаріше; свої MED Іри раніше за FND агента). У канону null.
-- photo_key = coalesce(dup_of, media_id) — «те саме фото» для WF-069 / WF-071 / рендеру підбірки.

alter table public.media
  add column if not exists phash  text,
  add column if not exists dup_of text;

create index if not exists media_dup_of_idx on public.media (dup_of) where dup_of is not null;

-- Де яке фото стоїть: звичайні пости (post_versions.media_ids) + підбірки (обкладинка й усі фото пунктів render_params.collection).
-- Для аудиту й ручних перевірок; n8n рахує те саме сам (не залежить від view).
create or replace view public.tl_photo_usage as
with cur as (
  select cp.id as plan_id, cp.platform, cp.slot_type, cp.pillar, cp.review_status, cp.scheduled_for, cp.published_at, v.media_ids, v.render_params
  from content_plan cp
  join post_versions v on v.id = cp.current_version_id
),
used as (
  select plan_id, platform, review_status, scheduled_for, published_at, unnest(coalesce(media_ids, '{}')) as media_id, 'post'::text as place from cur
  union all
  select plan_id, platform, review_status, scheduled_for, published_at, render_params #>> '{collection,cover,media_id}', 'cover' from cur
  where render_params #>> '{collection,cover,media_id}' is not null
  union all
  select c.plan_id, c.platform, c.review_status, c.scheduled_for, c.published_at, jsonb_array_elements_text(s.value -> 'media_ids'), 'item: ' || (s.value ->> 'name')
  from cur c, jsonb_array_elements(coalesce(c.render_params #> '{collection,slides}', '[]'::jsonb)) s
)
select distinct u.plan_id, u.platform, u.review_status, u.scheduled_for, u.published_at, u.media_id, coalesce(m.dup_of, u.media_id) as photo_key, u.place
from used u
left join media m on m.media_id = u.media_id
where u.media_id is not null;

comment on view public.tl_photo_usage is 'Сет T2: яке фото (photo_key = dup_of ?? media_id) в якому пості стоїть — аудит повторів';
