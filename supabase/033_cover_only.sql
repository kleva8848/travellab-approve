-- TravelLab Approve · 033 · обкладинка для СВОГО рілса (варіант А, 21.12.2026)
-- Запуск: Supabase → SQL Editor → Run (після 018–031; 032 — окремий сет «відео-референси», від нього не залежить).
-- Повторний запуск безпечний (if not exists / drop constraint if exists).
--
-- Іра кидає в бот своє відео або фото зі словом «обкладинка» → бот (WF-055) кладе сюди чернетку «лише обкладинка»
-- з заявкою intake (state queued) → воркер VPS (montage-test/cover_intake.py) качає файл з Telegram, робить кадри-кандидати
-- (cover_cands), заголовок (cover_spec) і шле Ірі прев'ю з кнопкою «Відкрити обкладинку» (startapp=cover_<id>) →
-- той самий редактор «Обкладинка» в апці → «Надіслати обкладинку в чат».
--
-- Що змінюється для наявних рядків: нічого. Усі чернетки отримують kind = 'video' (як і були).
-- Чернетки kind = 'cover' не показуються на «Сьогодні», не рахуються в нагадуваннях, не затверджуються й не публікуються.

alter table public.video_drafts
  -- 'video' — звичайне відео з апки (як було); 'cover' — лише обкладинка для рілса, який Іра змонтувала сама
  add column if not exists kind text not null default 'video',
  -- заявка з бота: {type: 'video'|'photo', file_id, file_size, mime, chat_id, by, msg_id, text, state: queued|running|done|error, at, error}
  add column if not exists intake jsonb;

alter table public.video_drafts drop constraint if exists video_drafts_kind_check;
alter table public.video_drafts add constraint video_drafts_kind_check check (kind in ('video', 'cover'));

-- черга воркера: лише заявки, що чекають (маленький частковий індекс)
create index if not exists video_drafts_intake_queued_idx on public.video_drafts ((intake->>'state'))
  where kind = 'cover' and intake is not null;

notify pgrst, 'reload schema';
