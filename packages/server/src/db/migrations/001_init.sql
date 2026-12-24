-- 001_init.sql — схема шага 2 (§4.3). Таблицы ночи/голосования/статистики
-- создаются сразу, заполняются на шагах 3–8.

CREATE TABLE room (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  host_token_hash TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'closed')),
  settings TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  closed_at INTEGER
);

CREATE UNIQUE INDEX ux_room_code ON room (code);

CREATE TABLE player (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES room (id) ON DELETE CASCADE,
  nick TEXT NOT NULL,
  seat INTEGER NOT NULL,
  token_hash TEXT NOT NULL,
  is_host INTEGER NOT NULL DEFAULT 0,
  joined_at INTEGER NOT NULL,
  left_at INTEGER
);

CREATE INDEX ix_player_room ON player (room_id, seat);
CREATE UNIQUE INDEX ux_player_token ON player (token_hash);

CREATE TABLE game (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES room (id) ON DELETE CASCADE,
  number INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('running', 'finished', 'aborted')),
  composition TEXT NOT NULL,
  settings TEXT NOT NULL,
  doctor_last_target_id TEXT,
  doctor_last_round INTEGER,
  winner TEXT CHECK (winner IN ('city', 'mafia', 'aborted')),
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  duration_sec INTEGER
);

CREATE INDEX ix_game_room ON game (room_id, number);

CREATE TABLE game_player (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES game (id) ON DELETE CASCADE,
  player_id TEXT REFERENCES player (id) ON DELETE SET NULL,
  nick_snapshot TEXT NOT NULL,
  seat INTEGER NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('civilian', 'mafia', 'don', 'sheriff', 'doctor')),
  alive INTEGER NOT NULL DEFAULT 1,
  eliminated_at_round INTEGER,
  eliminated_cause TEXT CHECK (eliminated_cause IN ('night', 'vote')),
  win INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX ix_gp_game ON game_player (game_id);
CREATE UNIQUE INDEX ux_gp_seat ON game_player (game_id, seat);

CREATE TABLE phase (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES game (id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  round_no INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  deadline_at INTEGER,
  ended_at INTEGER,
  status TEXT NOT NULL CHECK (status IN ('active', 'closed', 'skipped'))
);

CREATE INDEX ix_phase_game ON phase (game_id, started_at);

CREATE TABLE action (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES game (id) ON DELETE CASCADE,
  phase_id TEXT NOT NULL REFERENCES phase (id) ON DELETE CASCADE,
  actor_id TEXT NOT NULL REFERENCES game_player (id) ON DELETE CASCADE,
  target_id TEXT REFERENCES game_player (id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('mafia_shot', 'don_check', 'sheriff_check', 'doctor_heal', 'host_override')),
  result TEXT,
  status TEXT NOT NULL CHECK (status IN ('accepted', 'rejected', 'skipped')),
  round_no INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX ix_action_phase ON action (phase_id);
CREATE INDEX ix_action_game ON action (game_id);
CREATE INDEX ix_action_doctor ON action (game_id, kind, round_no);

CREATE TABLE vote (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES game (id) ON DELETE CASCADE,
  round_no INTEGER NOT NULL,
  voter_id TEXT REFERENCES game_player (id) ON DELETE SET NULL,
  target_id TEXT REFERENCES game_player (id) ON DELETE SET NULL,
  abstain INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL CHECK (source IN ('host', 'app')),
  created_at INTEGER NOT NULL
);

CREATE INDEX ix_vote_game ON vote (game_id, round_no);
CREATE UNIQUE INDEX ux_vote_once ON vote (game_id, round_no, voter_id);

CREATE TABLE event (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES game (id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  type TEXT NOT NULL,
  payload TEXT NOT NULL,
  for_host_only INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX ux_event_seq ON event (game_id, seq);
CREATE INDEX ix_event_game ON event (game_id, created_at);

CREATE TABLE card_view (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES game (id) ON DELETE CASCADE,
  player_id TEXT NOT NULL REFERENCES player (id) ON DELETE CASCADE,
  viewed_at INTEGER NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('first', 'repeat')),
  ip_hash TEXT
);

CREATE INDEX ix_card_view_game ON card_view (game_id);

CREATE TABLE nick_stat (
  nick_norm TEXT PRIMARY KEY,
  games INTEGER NOT NULL DEFAULT 0,
  wins INTEGER NOT NULL DEFAULT 0,
  as_mafia INTEGER NOT NULL DEFAULT 0,
  as_city INTEGER NOT NULL DEFAULT 0,
  last_seen_at INTEGER NOT NULL
);
