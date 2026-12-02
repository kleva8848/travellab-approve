-- TravelLab Approve · 028 · відео в каруселі (фото + короткі кліпи з текстом і знаком), Сет 1 проєктування 02.12.2026
-- Запуск: Supabase → SQL Editor → Run (після 004 + 011 + 021). Повторний запуск безпечний (if not exists / create or replace).
-- НЕ ЗАПУСКАТИ до фрази Влада. Без коду Сету 2 (воркер) і Сету 3 (апка) ця міграція нічого не ламає:
--   підбір фото (tl_pick_media_ranked) і так бере лише type = 'photo', нові функції ніхто не кличе.
--
-- Модель: відео-слайд = рядок media з type = 'video' (той самий MED-NNN), тож post_versions.media_ids, порядок слайдів,
-- «Інша фотка», «+ Свої», render_params.photo_spec[media_id] — працюють як для фото, без нової таблиці слайдів.
-- Два етапи на воркері (VPS, montage-test/carousel_worker.py — Сет 2):
--   1) prep   — сирий кліп (своє відео Іри з телефона або шот з video_shots) → нормалізований mp4
--               (H.264 8-біт SDR, 30 fps, ≤15 с, без звуку) + постер; media.proc_status queued → ready
--   2) render — текст + знак wm1 + біла рамка «випалюються» в кліп (FFmpeg overlay PNG з того ж overlay.ts, що фото)
--               → carousel_video_renders (ключ = хеш параметрів, як кеш готових фото); status queued → done
-- Апка (Сет 3) бачить стан кожного відео-слайда: «Готую відео…» / «Накладаю текст…» / готово / помилка.

-- ───────────── media: поля відео ─────────────
alter table public.media
  add column if not exists dur            numeric(6, 2),   -- тривалість готового кліпу, с (≤ carousel_video_max_sec)
  add column if not exists mime           text,            -- що завантажили: video/quicktime (iPhone .MOV, HEVC) / video/mp4
  add column if not exists size_bytes     bigint,          -- розмір сирого файлу
  add column if not exists src_path       text,            -- сирий файл у post-media: uploads/<plan_id>/<uuid>.mov (після prep видаляється)
  add column if not exists poster_path    text,            -- media/MED-NNN.jpg — кадр для прев'ю і для вибору зони тексту
  add column if not exists shot_id        uuid references public.video_shots (id) on delete set null, -- авто: шот з архіву (021)
  add column if not exists proc_status    text,            -- лише для відео: queued | processing | ready | error
  add column if not exists proc_error     text,            -- зрозуміло Ірі: «Відео довше 15 с» / «Файл не відкривається»
  add column if not exists proc_attempts  integer not null default 0,
  add column if not exists proc_locked_at timestamptz;
-- для відео storage_path = media/MED-NNN.mp4 (нормалізований кліп), з'являється лише коли proc_status = 'ready'

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'media_proc_status_check') then
    alter table public.media add constraint media_proc_status_check
      check (proc_status is null or proc_status in ('queued', 'processing', 'ready', 'error'));
  end if;
end $$;

-- Якщо колонку type колись обмежили лише 'photo' — розширити до photo | video (зараз 110 рядків, усі 'photo')
do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.media'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) ~* '\mtype\M' and pg_get_constraintdef(oid) !~* 'video'
  loop
    execute format('alter table public.media drop constraint %I', c.conname);
  end loop;
  if not exists (select 1 from pg_constraint where conname = 'media_type_photo_video_check') then
    alter table public.media add constraint media_type_photo_video_check
      check (type is null or type in ('photo', 'video'));
  end if;
end $$;

create index if not exists media_video_queue_idx on public.media (proc_status, created) where type = 'video';
create unique index if not exists media_shot_uniq on public.media (shot_id) where shot_id is not null;

-- ───────────── готові відео-слайди (текст + знак уже в кліпі) ─────────────
-- key = sha1(media_id | platform | текст/spec/edit/wm/шрифтова пара | REV) — рахує апка (server/render.ts), той самий
-- принцип, що кеш готових фото: змінила текст → новий ключ → новий рендер; старий лишається для «Попередня версія».
create table if not exists public.carousel_video_renders (
  key           text primary key,
  plan_id       uuid not null references public.content_plan (id) on delete cascade,
  media_id      text not null references public.media (media_id) on delete cascade,
  platform      text not null check (platform in ('instagram', 'telegram')),
  params        jsonb not null,                        -- усе для шару: {first, text, spec, edit, wm, look, size:{w,h}}
  status        text not null default 'queued' check (status in ('queued', 'rendering', 'done', 'error')),
  out_path      text,                                  -- post-media: renders/<key>.mp4 — це й іде в TG-канал / Ірі в чат
  poster_path   text,                                  -- renders/<key>.jpg — перший кадр з текстом (прев'ю в апці)
  dur           numeric(6, 2),
  bytes         bigint,
  error         text,
  attempts      integer not null default 0,
  locked_at     timestamptz,
  last_seen_at  timestamptz not null default now(),    -- апка/публікація питала цей ключ; >14 дн. і не потрібен → воркер прибирає файли
  created_at    timestamptz not null default now(),
  done_at       timestamptz
);
create index if not exists carousel_video_renders_queue_idx on public.carousel_video_renders (status, created_at);
create index if not exists carousel_video_renders_plan_idx on public.carousel_video_renders (plan_id);
alter table public.carousel_video_renders enable row level security;

-- ───────────── налаштування ─────────────
insert into public.settings (key, value, note) values
  ('carousel_auto_video',    '"on"'::jsonb, 'авто: система сама додає 1 відео другим слайдом IG/TG-каруселі, якщо в готелю є кліпи: on | off'),
  ('carousel_video_max_sec', '15'::jsonb,   'максимальна довжина відео-слайда, с (апка не приймає довше)'),
  ('carousel_video_min_sec', '3'::jsonb,    'мінімальна довжина відео-слайда, с (Instagram: від 3 с)'),
  ('carousel_video_max_mb',  '50'::jsonb,   'максимальний розмір сирого файлу з телефона, МБ (межа Supabase Free)'),
  ('carousel_video_audio',   '"off"'::jsonb, 'звук у відео-слайдах: off — без звуку (як у пості знайомства) | on — оригінальний')
on conflict (key) do nothing;

-- ───────────── наступний MED-NNN (той самий лічильник, що бот /upload і insertOwnMedia) ─────────────
create or replace function public.tl_next_media_id()
returns text
language sql
stable
set search_path = public
as $$
  select 'MED-' || lpad((coalesce(max(substring(media_id from '(\d+)$')::int), 0) + 1)::text, 3, '0')
  from media where media_id like 'MED-%'
$$;

-- ───────────── підбір відео для каруселі ─────────────
-- Кандидати — ЛИШЕ цього готелю (кураторство Іри: чужий курорт під постом про Avani = неправда):
--   а) готові відео-слайди з media (своє відео Іри, яке вона вже колись додавала до поста цього готелю);
--   б) шоти з архіву video_shots, чий кліп video_clips прив'язаний до готелю (hotel_id), придатні й ≥ min_sec.
-- Порядок: не стоїть в іншому активному пості → своє Іри → оцінка шоту → менше використане → давніше → навмання.
-- Повертає (media_id, shot_id): media_id заповнений для а), shot_id — для б) (рядок media створить tl_video_media_for_shot).
create or replace function public.tl_pick_video(p_plan_id uuid, p_exclude_media text[] default '{}', p_exclude_shots uuid[] default '{}')
returns table (media_id text, shot_id uuid)
language sql
stable
set search_path = public
as $$
  with plan as (select hotel_id from content_plan where id = p_plan_id),
  lim as (select coalesce((select (value #>> '{}')::numeric from settings where key = 'carousel_video_min_sec'), 3) as min_sec,
                 coalesce((select (value #>> '{}')::numeric from settings where key = 'carousel_video_max_sec'), 15) as max_sec),
  busy as (
    select distinct unnest(v.media_ids) as media_id
    from content_plan c
    join post_versions v on v.id = c.current_version_id
    where c.id <> p_plan_id
      and c.review_status in ('ready_for_review', 'changes_requested', 'regenerating', 'needs_data', 'approved')
  ),
  cand as (
    select m.media_id, m.shot_id,
           (m.media_id in (select media_id from busy)) as is_busy,
           coalesce(m.source = 'ira_personal', false) as own, 5 as score, m.usage_count, m.last_used_at
    from media m, plan
    where m.type = 'video' and m.proc_status = 'ready' and m.hotel_id = plan.hotel_id
      and not (m.media_id = any(coalesce(p_exclude_media, '{}')))
      and (m.shot_id is null or not (m.shot_id = any(coalesce(p_exclude_shots, '{}'))))
    union all
    select null, s.id, false, false, s.score, s.usage_count, s.last_used_at
    from video_shots s
    join video_clips c on c.id = s.clip_id, plan, lim
    where c.hotel_id = plan.hotel_id
      and c.usability <> 'reject' and c.process_error is null
      and s.usable
      and s.t_end - s.t_start >= lim.min_sec
      and not (s.id = any(coalesce(p_exclude_shots, '{}')))
      and not exists (select 1 from media m where m.shot_id = s.id)   -- шот уже став media → він у гілці а)
  )
  select media_id, shot_id from cand
  order by is_busy, own desc, score desc, coalesce(usage_count, 0), last_used_at nulls first, random()
  limit 1
$$;

-- Шот з архіву → рядок media (type video, proc_status queued: воркер виріже t_start..t_end з файлу на VPS і нормалізує)
create or replace function public.tl_video_media_for_shot(p_shot_id uuid)
returns text
language plpgsql
set search_path = public
as $$
declare
  mid  text;
  s    record;
  i    integer;
begin
  select media_id into mid from media where shot_id = p_shot_id;
  if found then return mid; end if;
  select sh.label, sh.tags, sh.t_start, sh.t_end, c.hotel_id, c.place
    into s
    from video_shots sh join video_clips c on c.id = sh.clip_id
   where sh.id = p_shot_id;
  if not found then return null; end if;
  for i in 1 .. 4 loop
    begin
      mid := tl_next_media_id();
      insert into media (media_id, hotel_id, destination, type, source, description, tags, usage_count, shot_id, dur, proc_status)
      values (mid, s.hotel_id, nullif(s.place, ''), 'video', 'video_archive', s.label, s.tags, 0, p_shot_id,
              round((s.t_end - s.t_start)::numeric, 2), 'queued');
      return mid;
    exception when unique_violation then
      select media_id into mid from media where shot_id = p_shot_id;   -- паралельний виклик уже створив
      if found then return mid; end if;                                 -- інакше зайнятий MED-NNN → наступна спроба
    end;
  end loop;
  raise exception 'tl_video_media_for_shot: не вдалося видати MED-NNN';
end $$;

-- ───────────── підставити / замінити відео-слайд → нова версія (текст той самий) ─────────────
-- p_slide = null — авто (апка кличе після авто-фото, як tl_attach_photos): 1 відео другим слайдом, якщо
--   carousel_auto_video = on, пост — карусель, у пості ще нема відео і в ЖОДНІЙ попередній версії його не було
--   (Іра прибрала авто-відео → більше не підсовуємо).
-- p_slide = N — «Інше відео» на N-му слайді (0-based): інший кліп цього готелю замість поточного.
-- Повертає нову версію або null (нема кліпів готелю / не карусель / уже є відео / Іра прибирала).
create or replace function public.tl_attach_video(p_plan_id uuid, p_expected_version_no integer, p_slide integer default null)
returns public.post_versions
language plpgsql
set search_path = public
as $$
declare
  cp     content_plan;
  cur    post_versions;
  ids    text[];
  vids   text[];
  shots  uuid[];
  pick   record;
  mid    text;
begin
  select * into cp from content_plan where id = p_plan_id;
  if not found then raise exception 'content_plan % not found', p_plan_id; end if;
  if cp.hotel_id is null or coalesce(cp.slot_type, '') not like '%carousel%' then return null; end if;
  if cp.published_at is not null then return null; end if;
  select * into cur from post_versions where id = cp.current_version_id;
  ids := coalesce(cur.media_ids, '{}');

  -- усі відео, що будь-коли були в цьому пості, і їхні шоти — щоб не повертати те, що Іра прибрала/замінила
  select coalesce(array_agg(distinct m.media_id), '{}'), coalesce(array_agg(distinct m.shot_id) filter (where m.shot_id is not null), '{}')
    into vids, shots
    from post_versions v, unnest(v.media_ids) x(m_id) join media m on m.media_id = x.m_id
   where v.content_plan_id = p_plan_id and m.type = 'video';

  if p_slide is null then
    if coalesce((select value #>> '{}' from settings where key = 'carousel_auto_video'), 'on') <> 'on' then return null; end if;
    if cardinality(vids) > 0 or cardinality(ids) = 0 or cardinality(ids) >= 10 then return null; end if;
  else
    if p_slide < 0 or p_slide + 1 > cardinality(ids) then return null; end if;
    if not exists (select 1 from media where media_id = ids[p_slide + 1] and type = 'video') then return null; end if;
  end if;

  select * into pick from tl_pick_video(p_plan_id, vids || ids, shots);
  if not found then return null; end if;
  mid := coalesce(pick.media_id, tl_video_media_for_shot(pick.shot_id));
  if mid is null then return null; end if;

  if p_slide is null then
    ids := ids[1:1] || mid || ids[2:];          -- другим слайдом: обкладинка лишається фото з текстом агента
  else
    ids[p_slide + 1] := mid;
  end if;

  return tl_add_version(
    p_content_plan_id     => p_plan_id,
    p_text                => null,
    p_trigger             => 'photo_edit',
    p_expected_version_no => p_expected_version_no,
    p_media_ids           => ids,
    p_prompt_version      => case when p_slide is null then 'auto-video' else 'swap-video' end,
    p_review_status       => cp.review_status
  );
end $$;

-- ───────────── прибрати слайд (фото чи відео) → нова версія ─────────────
-- Працює і на затвердженому (статус лишається), не працює на опублікованому / поки агент переробляє.
-- Останній слайд прибрати не можна (null) — пост без жодного медіа Іра робить через «Замінити».
create or replace function public.tl_remove_slide(p_plan_id uuid, p_expected_version_no integer, p_slide integer)
returns public.post_versions
language plpgsql
set search_path = public
as $$
declare
  cp  content_plan;
  cur post_versions;
  ids text[];
begin
  select * into cp from content_plan where id = p_plan_id;
  if not found then raise exception 'content_plan % not found', p_plan_id; end if;
  if cp.published_at is not null or cp.review_status = 'regenerating' then
    raise exception 'version_conflict: post is published or regenerating' using errcode = 'P0409';
  end if;
  select * into cur from post_versions where id = cp.current_version_id;
  ids := coalesce(cur.media_ids, '{}');
  if p_slide is null or p_slide < 0 or p_slide + 1 > cardinality(ids) or cardinality(ids) <= 1 then return null; end if;
  ids := ids[1:p_slide] || ids[p_slide + 2:];

  return tl_add_version(
    p_content_plan_id     => p_plan_id,
    p_text                => null,
    p_trigger             => 'photo_edit',
    p_expected_version_no => p_expected_version_no,
    p_media_ids           => ids,
    p_prompt_version      => 'remove-slide',
    p_review_status       => cp.review_status
  );
end $$;

-- ───────────── черга воркера: одна задача за виклик ─────────────
-- Спершу prep (без нього render не має з чого рендерити), потім render лише для готових media.
-- «Завислі» (processing/rendering > 15 хв — воркер упав) повертаються в чергу; після 3 спроб — error.
-- Повертає jsonb {kind:'prep', media:{…}, shot:{…}|null} | {kind:'render', job:{…}, media:{…}} | null (черга порожня).
create or replace function public.tl_claim_carousel_job()
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  m    media;
  j    carousel_video_renders;
  sh   jsonb;
begin
  update media set proc_status = 'error', proc_error = coalesce(proc_error, 'Воркер не зміг обробити відео після 3 спроб')
   where type = 'video' and proc_status = 'processing' and proc_locked_at < now() - interval '15 minutes' and proc_attempts >= 3;
  update carousel_video_renders set status = 'error', error = coalesce(error, 'Рендер не вдався після 3 спроб')
   where status = 'rendering' and locked_at < now() - interval '15 minutes' and attempts >= 3;

  select * into m from media
   where type = 'video' and proc_attempts < 3
     and (proc_status = 'queued' or (proc_status = 'processing' and proc_locked_at < now() - interval '15 minutes'))
   order by created
   limit 1
   for update skip locked;
  if found then
    update media set proc_status = 'processing', proc_attempts = proc_attempts + 1, proc_locked_at = now(), proc_error = null
     where media_id = m.media_id returning * into m;
    select to_jsonb(x) into sh from (
      select s.id, s.t_start, s.t_end, s.crop_x, c.local_file, c.drive_file_id, c.hdr, c.dur as clip_dur
        from video_shots s join video_clips c on c.id = s.clip_id where s.id = m.shot_id) x;
    return jsonb_build_object('kind', 'prep', 'media', to_jsonb(m), 'shot', sh);
  end if;

  select r.* into j from carousel_video_renders r
    join media md on md.media_id = r.media_id and md.proc_status = 'ready'
   where r.attempts < 3
     and (r.status = 'queued' or (r.status = 'rendering' and r.locked_at < now() - interval '15 minutes'))
   order by r.created_at
   limit 1
   for update of r skip locked;
  if found then
    update carousel_video_renders set status = 'rendering', attempts = attempts + 1, locked_at = now(), error = null
     where key = j.key returning * into j;
    select * into m from media where media_id = j.media_id;
    return jsonb_build_object('kind', 'render', 'job', to_jsonb(j), 'media', to_jsonb(m));
  end if;

  return null;
end $$;

-- ───────────── затверджений пост: фото й відео позначаємо використаними (+ шоти архіву) ─────────────
create or replace function public.tl_mark_media_used(p_plan_id uuid)
returns void
language sql
set search_path = public
as $$
  update media m
     set usage_count = coalesce(m.usage_count, 0) + 1, last_used_at = now()
    from content_plan cp
    join post_versions v on v.id = cp.current_version_id
   where cp.id = p_plan_id and m.media_id = any(v.media_ids);
  update video_shots s
     set usage_count = s.usage_count + 1, last_used_at = now()
    from media m, content_plan cp
    join post_versions v on v.id = cp.current_version_id
   where cp.id = p_plan_id and m.media_id = any(v.media_ids) and m.shot_id = s.id;
$$;

revoke all on function public.tl_next_media_id from public, anon, authenticated;
revoke all on function public.tl_pick_video from public, anon, authenticated;
revoke all on function public.tl_video_media_for_shot from public, anon, authenticated;
revoke all on function public.tl_attach_video from public, anon, authenticated;
revoke all on function public.tl_remove_slide from public, anon, authenticated;
revoke all on function public.tl_claim_carousel_job from public, anon, authenticated;
revoke all on function public.tl_mark_media_used from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.tl_next_media_id to service_role;
    grant execute on function public.tl_pick_video to service_role;
    grant execute on function public.tl_video_media_for_shot to service_role;
    grant execute on function public.tl_attach_video to service_role;
    grant execute on function public.tl_remove_slide to service_role;
    grant execute on function public.tl_claim_carousel_job to service_role;
    grant execute on function public.tl_mark_media_used to service_role;
  end if;
end $$;

notify pgrst, 'reload schema';
