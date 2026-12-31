-- Профили ботов (v0.16, Б-45): характер бота в лобби и в партии.
ALTER TABLE player ADD COLUMN bot_profile TEXT NOT NULL DEFAULT 'analyst';
ALTER TABLE game_player ADD COLUMN bot_profile TEXT NOT NULL DEFAULT 'analyst';
