DROP TABLE IF EXISTS entries;
--> statement-breakpoint
CREATE TABLE articles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  url_key TEXT NOT NULL UNIQUE,
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  lead TEXT NOT NULL DEFAULT '',
  body TEXT,
  body_status TEXT NOT NULL DEFAULT 'lead',
  image_blob_key TEXT,
  image_url TEXT,
  source TEXT NOT NULL,
  feed_id TEXT NOT NULL,
  feed_channel TEXT NOT NULL,
  lang TEXT NOT NULL DEFAULT 'ja',
  published_at INTEGER NOT NULL,
  fetched_at INTEGER NOT NULL,
  body_tried_at INTEGER,
  scope TEXT,
  category TEXT,
  classified INTEGER NOT NULL DEFAULT 0,
  cluster_key TEXT,
  is_google_news INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE INDEX idx_articles_published ON articles (published_at DESC);
--> statement-breakpoint
CREATE INDEX idx_articles_cluster ON articles (cluster_key);
--> statement-breakpoint
CREATE TABLE subpool (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tab TEXT NOT NULL,
  article_id INTEGER NOT NULL,
  position INTEGER NOT NULL,
  built_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX idx_subpool_tab ON subpool (tab, position);
--> statement-breakpoint
CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE skip_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  skipped_at INTEGER NOT NULL,
  interval_hours INTEGER NOT NULL,
  last_completed_at INTEGER NOT NULL,
  reason TEXT NOT NULL
);
