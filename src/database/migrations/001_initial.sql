CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS problems (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL UNIQUE,
  contest_id INTEGER,
  idx TEXT,
  name TEXT,
  group_rating INTEGER,
  catalogue_rating INTEGER,
  url TEXT,
  status TEXT NOT NULL CHECK (status IN ('unreviewed', 'todo', 'attempted', 'later', 'solved')),
  rel_path TEXT,
  first_attempted_at TEXT,
  last_attempted_at TEXT,
  solved_at TEXT,
  notes TEXT,
  metadata_synced_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_problems_status ON problems(status);
CREATE INDEX IF NOT EXISTS idx_problems_group_rating ON problems(group_rating);
CREATE INDEX IF NOT EXISTS idx_problems_catalogue_rating ON problems(catalogue_rating);
CREATE INDEX IF NOT EXISTS idx_problems_contest_idx ON problems(contest_id, idx);
CREATE INDEX IF NOT EXISTS idx_problems_rel_path ON problems(rel_path);

CREATE TABLE IF NOT EXISTS problem_tags (
  problem_id INTEGER NOT NULL REFERENCES problems(id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  PRIMARY KEY (problem_id, tag)
);

CREATE INDEX IF NOT EXISTS idx_problem_tags_tag ON problem_tags(tag);

CREATE TABLE IF NOT EXISTS problem_status_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  problem_id INTEGER NOT NULL REFERENCES problems(id) ON DELETE CASCADE,
  from_status TEXT CHECK (
    from_status IS NULL OR from_status IN ('unreviewed', 'todo', 'attempted', 'later', 'solved')
  ),
  to_status TEXT NOT NULL CHECK (to_status IN ('unreviewed', 'todo', 'attempted', 'later', 'solved')),
  at TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('user', 'import', 'reconcile', 'sync', 'correction')),
  session_id INTEGER
);

CREATE INDEX IF NOT EXISTS idx_problem_status_history_problem_at
  ON problem_status_history(problem_id, at);

CREATE TABLE IF NOT EXISTS operation_journal (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  source TEXT NOT NULL,
  destination TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'done', 'failed')),
  error TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_operation_journal_state ON operation_journal(state);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
