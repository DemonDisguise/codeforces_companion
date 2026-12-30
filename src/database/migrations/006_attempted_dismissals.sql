CREATE TABLE IF NOT EXISTS attempted_dismissals (
  problem_id INTEGER PRIMARY KEY REFERENCES problems(id) ON DELETE CASCADE,
  dismissed_at TEXT NOT NULL
);
