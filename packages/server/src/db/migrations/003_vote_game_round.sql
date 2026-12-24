-- Голосование с телефонов во второй и следующих днях: тур внутри дня (1 — тур,
-- 2 — переголосование) сам по себе не уникален, поэтому к ключу добавляется
-- номер круга партии. Без этого повторный день падал на уникальном индексе.
ALTER TABLE vote ADD COLUMN game_round INTEGER NOT NULL DEFAULT 1;

DROP INDEX IF EXISTS ux_vote_once;
CREATE UNIQUE INDEX ux_vote_once ON vote (game_id, game_round, round_no, voter_id);
CREATE INDEX ix_vote_game_round ON vote (game_id, game_round, round_no);
