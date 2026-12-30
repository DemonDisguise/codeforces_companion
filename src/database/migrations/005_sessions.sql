CREATE TABLE IF NOT EXISTS practice_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('active', 'paused', 'ended')),
  target_count INTEGER CHECK (target_count IS NULL OR target_count > 0),
  target_minutes INTEGER CHECK (target_minutes IS NULL OR target_minutes > 0),
  last_seen_at TEXT NOT NULL,
  current_problem_id INTEGER REFERENCES problems(id) ON DELETE SET NULL,
  needs_recovery_decision INTEGER NOT NULL DEFAULT 0 CHECK (needs_recovery_decision IN (0, 1))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_practice_sessions_single_unfinished
  ON practice_sessions ((1))
  WHERE status IN ('active', 'paused');

CREATE INDEX IF NOT EXISTS idx_practice_sessions_status
  ON practice_sessions(status);

CREATE INDEX IF NOT EXISTS idx_practice_sessions_started_at
  ON practice_sessions(started_at);

CREATE TABLE IF NOT EXISTS session_problems (
  session_id INTEGER NOT NULL REFERENCES practice_sessions(id) ON DELETE CASCADE,
  problem_id INTEGER NOT NULL REFERENCES problems(id) ON DELETE RESTRICT,
  position INTEGER NOT NULL CHECK (position >= 0),
  outcome TEXT NOT NULL DEFAULT 'pending' CHECK (
    outcome IN ('pending', 'solved', 'attempted', 'later', 'skipped')
  ),
  outcome_at TEXT,
  PRIMARY KEY (session_id, problem_id)
);

CREATE INDEX IF NOT EXISTS idx_session_problems_problem
  ON session_problems(problem_id);

CREATE INDEX IF NOT EXISTS idx_session_problems_outcome_at
  ON session_problems(outcome, outcome_at);

CREATE TABLE IF NOT EXISTS time_segments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER NOT NULL REFERENCES practice_sessions(id) ON DELETE CASCADE,
  problem_id INTEGER REFERENCES problems(id) ON DELETE SET NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  last_seen_at TEXT NOT NULL,
  edited INTEGER NOT NULL DEFAULT 0 CHECK (edited IN (0, 1))
);

CREATE INDEX IF NOT EXISTS idx_time_segments_session
  ON time_segments(session_id);

CREATE INDEX IF NOT EXISTS idx_time_segments_problem
  ON time_segments(problem_id);

CREATE INDEX IF NOT EXISTS idx_time_segments_open
  ON time_segments(session_id)
  WHERE ended_at IS NULL;
