CREATE TABLE IF NOT EXISTS catalogue (
  contest_id INTEGER NOT NULL,
  problem_index TEXT NOT NULL,
  name TEXT NOT NULL,
  rating INTEGER,
  tags TEXT NOT NULL,
  PRIMARY KEY (contest_id, problem_index)
);

CREATE INDEX IF NOT EXISTS idx_catalogue_rating ON catalogue(rating);

CREATE TABLE IF NOT EXISTS catalogue_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  fetched_at TEXT NOT NULL,
  count INTEGER NOT NULL
);
