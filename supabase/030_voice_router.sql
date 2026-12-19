-- TravelLab Approve · 030 · Сет L «голосовий роутер» (19.12.2026): одне голосове → кілька постів, тип і час з її слів
-- Запуск: Supabase → SQL Editor → Run. Повторний запуск безпечний (if not exists).
-- Дизайн: obsidian-vault/02_Project_TravelLab/Agents/01_Content_Agent/Voice_Router_Set_L_Design_2026-12-19.md
--
-- WF-055 (n8n/build_voice_answers.mjs): gpt-4.1 ділить розшифровку на пости (одна думка = один рядок story_queue з тим самим batch_id).
--   kind       story | hotel | collection — що зрозумів роутер (для аудиту помилок і щоб WF-018 не брав підбірки як історію)
--   when_said  now | tmr | week | date — що Іра сама сказала про час (null — не сказала, бот дає кнопки); when_date для date
--   choice     now | tmr | week | date | auto — що зрештою вибрано (голос або кнопка) і коли (choice_at); auto — для C2a (таймер 1 год)
--   collection {theme, items: [{name, hotel_id|null, words|null}]} — підбірка (сам пост робить C2b/K, тут лише запис)
--   ask        її побажання до формату/стилю (коли вона диктує або вставляє ТЗ: «карусель, обкладинка…»)
-- Сумісно з C1 (Collections_Story_Auto_Design §3): там ті самі choice/choice_at, далі додаються auto_due_at/auto_state.

alter table public.story_queue
  add column if not exists kind       text,
  add column if not exists title      text,
  add column if not exists when_said  text,
  add column if not exists when_date  date,
  add column if not exists choice     text,
  add column if not exists choice_at  timestamptz,
  add column if not exists batch_id   uuid,
  add column if not exists position   smallint,
  add column if not exists collection jsonb,
  add column if not exists ask        text;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'story_queue_kind_check') then
    alter table public.story_queue add constraint story_queue_kind_check check (kind is null or kind in ('story', 'hotel', 'collection'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'story_queue_when_said_check') then
    alter table public.story_queue add constraint story_queue_when_said_check check (when_said is null or when_said in ('now', 'tmr', 'week', 'date'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'story_queue_choice_check') then
    alter table public.story_queue add constraint story_queue_choice_check check (choice is null or choice in ('now', 'tmr', 'week', 'date', 'auto'));
  end if;
end $$;

create index if not exists story_queue_batch_idx on public.story_queue (batch_id) where batch_id is not null;

notify pgrst, 'reload schema';
