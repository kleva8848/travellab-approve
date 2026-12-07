-- TravelLab Approve · 029 · відео-референси: «зроби як це з моїх кадрів» (Сет 3 «Відео під текст», 07.12.2026)
-- Запуск: Supabase → SQL Editor → Run (після 018 + 021). Повторний запуск безпечний (if not exists).
--
-- Апка («Сьогодні» → «Відео як у референсі»): Іра вставляє посилання (Instagram / TikTok / YouTube Shorts / Pinterest)
--   або надсилає сам файл (Storage post-media uploads/ref/<uuid>.mp4|mov) → рядок status = queued.
-- Воркер montage-test/video_refs.py (VPS, цикл [refs]): скачує (yt-dlp) → склейки (ffmpeg + свій детектор) → Claude розбирає
--   структуру (плани, ритм, типи кадрів, текст на екрані) → підбирає кадри Іри (video_shots) → video_drafts (без дати)
--   або gap + need «чого бракує» простими словами. Чужий файл після розбору видаляється; тут лише текстовий розбір.

create table if not exists public.video_refs (
  id          uuid primary key default gen_random_uuid(),
  url         text,                                   -- посилання Іри; або src_path
  src_path    text,                                   -- файл Іри в bucket post-media (видаляється після розбору)
  note        text,                                   -- необов'язково: «про що» / яке місце хоче
  status      text not null default 'queued',         -- queued | working | ready | gap | error
  step        text,                                   -- download | analyze | build — що зараз робить воркер (для «Розбираю…»)
  analysis    jsonb,                                  -- {dur, transitions, summary, hook, pace, mood, talking, text_style, shots[], result{verdict, why, map[]}}
  need        text,                                   -- чого бракує (gap — замість відео; ready — що зробить відео ближчим)
  draft_id    uuid references public.video_drafts (id) on delete set null,
  error       text,                                   -- зрозуміло Ірі: «Instagram не віддав відео… надішли файл»
  attempts    integer not null default 0,
  hidden      boolean not null default false,         -- Іра прибрала картку зі списку
  created_by  bigint,                                 -- Telegram id того, хто надіслав (апка)
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint video_refs_src check (url is not null or src_path is not null)
);

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'video_refs_status_check') then
    alter table public.video_refs add constraint video_refs_status_check
      check (status in ('queued', 'working', 'ready', 'gap', 'error'));
  end if;
end $$;

create index if not exists video_refs_queue_idx on public.video_refs (status, created_at);

-- Лише сервер (service role): апка ходить через /api/video, воркер — REST з service role
alter table public.video_refs enable row level security;
