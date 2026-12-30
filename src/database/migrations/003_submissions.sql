CREATE TABLE IF NOT EXISTS submissions (
  submission_id INTEGER PRIMARY KEY,
  contest_id INTEGER NOT NULL,
  problem_index TEXT NOT NULL,
  verdict TEXT,
  creation_time INTEGER NOT NULL,
  language TEXT,
  passed_test_count INTEGER,
  time_ms INTEGER,
  memory_bytes INTEGER
);

CREATE INDEX IF NOT EXISTS idx_submissions_problem
  ON submissions (contest_id, problem_index);

CREATE TABLE IF NOT EXISTS sync_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  handle TEXT NOT NULL,
  last_synced_at TEXT,
  newest_submission_id INTEGER
);

CREATE TABLE IF NOT EXISTS rating_history (
  contest_id INTEGER PRIMARY KEY,
  contest_name TEXT NOT NULL,
  rank INTEGER NOT NULL,
  old_rating INTEGER NOT NULL,
  new_rating INTEGER NOT NULL,
  rating_update_time INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_suggestion_ignores (
  problem_key TEXT PRIMARY KEY,
  ignored_at_submission_id INTEGER NOT NULL,
  ignored_at TEXT NOT NULL
);
