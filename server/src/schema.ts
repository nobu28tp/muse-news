// Muse News schema: article pool, per-tab subpools, key/value meta
// (progress record, settings, stats), and scheduled-run skip history.

import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const articles = sqliteTable("articles", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  // Normalized URL: dedupe key.
  urlKey: text("url_key").notNull().unique(),
  url: text("url").notNull(),
  title: text("title").notNull(),
  lead: text("lead").notNull().default(""),
  // JSON: { paragraphs: string[], images: { blobKey: string|null, src: string, credit: string }[] }
  body: text("body"),
  bodyStatus: text("body_status", { enum: ["full", "partial", "lead"] })
    .notNull()
    .default("lead"),
  imageBlobKey: text("image_blob_key"),
  imageUrl: text("image_url"),
  source: text("source").notNull(),
  feedId: text("feed_id").notNull(),
  feedChannel: text("feed_channel").notNull(),
  lang: text("lang", { enum: ["ja", "en"] }).notNull().default("ja"),
  publishedAt: integer("published_at").notNull(), // epoch ms
  fetchedAt: integer("fetched_at").notNull(), // epoch ms, first registration
  bodyTriedAt: integer("body_tried_at"), // epoch ms
  scope: text("scope", { enum: ["domestic", "global"] }),
  category: text("category"),
  classified: integer("classified", { mode: "boolean" })
    .notNull()
    .default(false),
  clusterKey: text("cluster_key"),
  isGoogleNews: integer("is_google_news", { mode: "boolean" })
    .notNull()
    .default(false),
});

export const subpool = sqliteTable("subpool", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  tab: text("tab").notNull(),
  articleId: integer("article_id").notNull(),
  position: integer("position").notNull(),
  builtAt: integer("built_at").notNull(),
});

export const meta = sqliteTable("meta", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

// User-added RSS/Atom feeds, collected together with the built-in FEEDS.
export const customFeeds = sqliteTable("custom_feeds", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  // The feed URL exactly as resolved at registration time (after site-URL
  // discovery); urlKey is the normalized dedupe key.
  url: text("url").notNull(),
  urlKey: text("url_key").notNull().unique(),
  channel: text("channel").notNull().default("it"),
  lang: text("lang", { enum: ["ja", "en"] }).notNull().default("ja"),
  createdAt: integer("created_at").notNull(), // epoch ms
});

export const skipHistory = sqliteTable("skip_history", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  skippedAt: integer("skipped_at").notNull(),
  intervalHours: integer("interval_hours").notNull(),
  lastCompletedAt: integer("last_completed_at").notNull(),
  reason: text("reason").notNull(),
});
