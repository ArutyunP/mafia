-- Встроенные боты (v0.6): признак бота в лобби и в составе партии.
ALTER TABLE player ADD COLUMN is_bot INTEGER NOT NULL DEFAULT 0;
ALTER TABLE game_player ADD COLUMN is_bot INTEGER NOT NULL DEFAULT 0;
