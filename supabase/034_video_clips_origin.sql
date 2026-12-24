-- TravelLab Approve · 034 · стокові відео-кадри під референс (Сет V1, 24.12.2026)
-- Запуск: Supabase → SQL Editor → Run (після 032). Повторний запуск безпечний (if not exists / перевірка constraint).
--
-- Воркер montage-test/clip_search.py (Pixabay Video) докладає в бібліотеку кадри, яких бракує під референс Іри.
--   origin = 'own'   — відео Іри з Drive (усе, що було до цього, default)
--   origin = 'stock' — Pixabay; НЕ йде в автоматичні рілси (video_agent.py) і у вкладку «Кадри», лише в «Відео як у референсі»
--   source_url / credit / license — звідки кліп, автор, ліцензія (Pixabay Content License)
-- video_refs.search — що шукали й що знайшли: {queries[], found[], none[]} (для рядка «N кадрів з фотобанку» і для Влада)

alter table public.video_clips add column if not exists origin     text not null default 'own';
alter table public.video_clips add column if not exists source_url text;
alter table public.video_clips add column if not exists credit     text;
alter table public.video_clips add column if not exists license    text;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'video_clips_origin_check') then
    alter table public.video_clips add constraint video_clips_origin_check check (origin in ('own', 'stock'));
  end if;
end $$;

create index if not exists video_clips_origin_idx on public.video_clips (origin);

alter table public.video_refs add column if not exists search jsonb;
