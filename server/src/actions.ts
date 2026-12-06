// Muse News actions. Contract fixed by specs/02:
// refreshNews / getBriefing / getStory / fetchStoryBody / getYou /
// getRefreshStatus / setRefreshInterval / resetNews.

import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import * as schema from "./schema";
import {
EXPIRE_MS,
FEEDS,
FRESH_INGEST_MS,
HOUR_MS,
TABS,
classifyArticle,
cleanLead,
discoverFeedUrls,
extractBody,
fetchBytes,
fetchText,
findContinuationUrls,
fmtFull,
fmtHMS,
gramSimilarity,
hasLifeImpact,
htmlToParagraphs,
isPrItem,
normalizeUrlKey,
parseFeed,
parseFeedTitle,
titleGrams,
type FeedDef,
type RawItem,
type TabId,
} from "./news";

type DB = ReturnType<Ctx["db"]>;
type ArticleRow = typeof schema.articles.$inferSelect;

type Progress = {
  running: boolean;
  runId: number;
  startedAt: number | null;
  updatedAt: number;
  finalState: "success" | "failure" | null;
  finishedAt: number | null;
  stats: Record<string, number> | null;
  log: { t: number; msg: string }[];
};

type Stats = {
  adsExcludedTotal: number;
  lastRun: Record<string, number> | null;
};

const VALID_INTERVALS = [1, 2, 3, 4, 6, 8, 12, 24];

// Body-extractor version (see extractBody in news.ts). v2 (2026-12-06)
// scores <article>/<main>/named body containers instead of trusting the
// first <article> fragment, which returned 0 paragraphs for sites like
// Lifehacker Japan. When the stored version is older, one refresh pass
// re-queues every lead-only article the old extractor already gave up
// on, so the fixed extractor gets its chance at them.
// v3 (2026-12-06): bare-text segment extraction for containers whose
// prose is not wrapped in <p> elements (Modelpress stored only its
// lead paragraph as the "full" body), plus ad/promo container
// stripping (Mediagene Amazon affiliate embeds, GIGAZINE donation
// appeals) and a link-ratio drop for link-list blocks. Articles the
// old extractor already stored as full/partial are handled by the
// one-time body cleanup below (meta body_cleanup_version), because
// the lead-only re-queue never sees them.
// v4 (2026-12-06): Mediagene "Premium" promo cards (Lifehacker /
// Gizmodo あわせて読みたい blocks whose link-wrapped titles and
// 240x180 thumbnails leaked into stored bodies), araklet / Logly ad
// containers, small-thumbnail image exclusion, and multi-page article
// merging (WordPress nextpage posts — ガジェット通信 splits long
// articles across /2../9 and only page 1 was ever fetched, so those
// bodies ended mid-article).
const EXTRACTOR_VERSION = 4;

// A stored body the pre-v4 extractor produced that should be fetched
// again once: lead-only bodies stored as "full" (Modelpress pages
// yielded exactly one paragraph — the lead — because their prose is
// bare text, not <p> elements), implausibly thin bodies, bodies with
// promotional blocks baked in (affiliate price rankings, donation
// appeals, related-article link lists that survived as paragraphs,
// Mediagene Premium card titles ending in " | <brand>"), and every
// ガジェット通信 body (multi-page articles were stored page-1-only
// before v4; a re-fetch under v4 merges the continuation pages).
function bodyNeedsCleanup(r: ArticleRow): boolean {
  if (!r.body) return false;
  if (r.feedId === "getnews") return true;
  try {
    const parsed = JSON.parse(r.body) as { paragraphs?: string[] };
    const ps = parsed.paragraphs ?? [];
    const chars = ps.reduce((a, p) => a + p.length, 0);
    if (chars < 200 || (ps.length <= 1 && chars < 400)) return true;
    return ps.some(
      (p) =>
        p.includes("ご寄付") ||
        p.includes("サーバー代として") ||
        p.startsWith("・関連記事") ||
        /^\d+\s*[.．]\s*¥/.test(p) ||
        / \| [^|]{2,30}$/.test(p),
    );
  } catch {
    return false;
  }
}

// ---------- meta helpers ----------

async function getMeta(db: DB, key: string): Promise<string | null> {
  const rows = await db.select().from(schema.meta).where(eq(schema.meta.key, key)).limit(1);
  return rows[0]?.value ?? null;
}

async function setMeta(db: DB, key: string, value: string): Promise<void> {
  await db
    .insert(schema.meta)
    .values({ key, value })
    .onConflictDoUpdate({ target: schema.meta.key, set: { value } });
}

async function getProgress(db: DB): Promise<Progress> {
  const raw = await getMeta(db, "progress");
  if (raw) {
    try {
      return JSON.parse(raw) as Progress;
    } catch {
      /* fall through */
    }
  }
  return { running: false, runId: 0, startedAt: null, updatedAt: 0, finalState: null, finishedAt: null, stats: null, log: [] };
}

async function saveProgress(db: DB, p: Progress): Promise<void> {
  await setMeta(db, "progress", JSON.stringify(p));
}

async function getStats(db: DB): Promise<Stats> {
  const raw = await getMeta(db, "stats");
  if (raw) {
    try {
      return JSON.parse(raw) as Stats;
    } catch {
      /* fall through */
    }
  }
  return { adsExcludedTotal: 0, lastRun: null };
}

async function getIntervalHours(db: DB): Promise<number> {
  const raw = await getMeta(db, "refresh_interval_hours");
  const n = raw ? parseInt(raw, 10) : NaN;
  return VALID_INTERVALS.includes(n) ? n : 1;
}

async function getEpoch(db: DB): Promise<number> {
  const raw = await getMeta(db, "reset_epoch");
  return raw ? parseInt(raw, 10) || 0 : 0;
}

// ---------- feeds (built-in + user-added) ----------

// Channels a user-added feed can declare. The values feed the same
// rule-based classification fallback as the built-in feeds' channels.
export const CUSTOM_FEED_CHANNELS = ["major", "it", "econ", "science", "ent", "sport", "global"] as const;
export type CustomFeedChannel = (typeof CUSTOM_FEED_CHANNELS)[number];

async function loadAllFeeds(db: DB): Promise<FeedDef[]> {
  const removed = await getRemovedSources(db);
  const rows = await db.select().from(schema.customFeeds).orderBy(schema.customFeeds.id);
  const custom: FeedDef[] = rows
    // Google News is excluded as a source (user decision, 2026-12-06),
    // including via user-added feeds: a news.google.com feed registered
    // before the removal is simply never collected again.
    .filter((r) => {
      try {
        return new URL(r.url).hostname !== "news.google.com";
      } catch {
        return true;
      }
    })
    .map((r) => ({
      id: `custom-${r.id}`,
      name: r.name,
      url: r.url,
      channel: r.channel,
      lang: r.lang,
    }));
  return [...FEEDS.filter((f) => !removed.feedIds.has(f.id)), ...custom];
}

// ---------- user-removed sources ----------

// Sources the user deleted individually from the settings source list
// (2026-12-06). Stored as meta JSON { feedIds, names }: feedIds are
// built-in FEEDS ids (collection stops for them), names are the outlets'
// display names so already-collected articles — including Google News
// rows whose <source> names the outlet — stop showing immediately and
// age out under the 24h rule. This is configuration, like custom feeds
// and the interval: resetNews preserves it.
type RemovedSources = { feedIds: Set<string>; names: Set<string> };

async function getRemovedSources(db: DB): Promise<RemovedSources> {
  const raw = await getMeta(db, "removed_sources");
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as { feedIds?: unknown; names?: unknown };
      const strings = (v: unknown): string[] =>
        Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
      return { feedIds: new Set(strings(parsed.feedIds)), names: new Set(strings(parsed.names)) };
    } catch {
      /* fall through */
    }
  }
  return { feedIds: new Set(), names: new Set() };
}

async function saveRemovedSources(db: DB, removed: RemovedSources): Promise<void> {
  await setMeta(
    db,
    "removed_sources",
    JSON.stringify({ feedIds: [...removed.feedIds], names: [...removed.names] }),
  );
}

// ---------- image storage ----------

async function storeImage(ctx: Ctx, url: string): Promise<string | null> {
  const got = await fetchBytes(url, 6000);
  if (!got) return null;
  if (!got.contentType.startsWith("image/")) return null;
  const key = `img/${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  try {
    await ctx.blobs.put(key, got.bytes, { contentType: got.contentType });
    return key;
  } catch {
    return null;
  }
}

async function imageUrlFor(ctx: Ctx, row: ArticleRow): Promise<string | null> {
  if (row.imageBlobKey) {
    try {
      return await ctx.blobs.getUrl(row.imageBlobKey);
    } catch {
      return null;
    }
  }
  return null;
}

// ---------- body fetch ----------

type BodyResult = { fetched: boolean; status: "full" | "partial" | "lead" };

async function fetchAndStoreBody(ctx: Ctx, db: DB, row: ArticleRow): Promise<BodyResult> {
  const now = Date.now();
  await db.update(schema.articles).set({ bodyTriedAt: now }).where(eq(schema.articles.id, row.id));
  if (row.isGoogleNews) return { fetched: false, status: row.bodyStatus };
  try {
    const html = await fetchText(row.url, 12000);
    let ex = extractBody(html, row.url);
    // Multi-page articles (WordPress nextpage posts, e.g. ガジェット
    // 通信): page 1 alone ends mid-article, so fetch the numbered
    // continuation pages and merge their paragraphs/images in order.
    // A failed continuation page is tolerated — the merged body is
    // still longer than page 1 alone.
    if (ex.paragraphs.length > 0) {
      const continuations = findContinuationUrls(html, row.url);
      if (continuations.length > 0) {
        const pages = await Promise.allSettled(continuations.map((u) => fetchText(u, 10000)));
        const seenP = new Set(ex.paragraphs);
        const seenI = new Set(ex.imageUrls);
        const paragraphs = [...ex.paragraphs];
        const imageUrls = [...ex.imageUrls];
        let paywall = ex.paywall;
        for (const [i, page] of pages.entries()) {
          if (page.status !== "fulfilled") continue;
          const exPage = extractBody(page.value, continuations[i] ?? row.url);
          for (const p of exPage.paragraphs) {
            if (seenP.has(p)) continue;
            seenP.add(p);
            paragraphs.push(p);
          }
          for (const u of exPage.imageUrls) {
            if (seenI.has(u)) continue;
            seenI.add(u);
            if (imageUrls.length < 8) imageUrls.push(u);
          }
          paywall = paywall || exPage.paywall;
        }
        // Page 1 of a multi-page post carries a "続きはNページ目以降"
        // notice paragraph that is meaningless once the rest is merged.
        ex = {
          ...ex,
          paragraphs: paragraphs.filter((p) => !p.includes("ページ目以降")).slice(0, 120),
          imageUrls,
          paywall,
        };
      }
    }
    const totalChars = ex.paragraphs.reduce((a, p) => a + p.length, 0);
    if (ex.paragraphs.length === 0) {
      // No body extracted: at least fill the lead from og:description.
      if (!row.lead && ex.ogDescription) {
        await db.update(schema.articles).set({ lead: ex.ogDescription.slice(0, 600) }).where(eq(schema.articles.id, row.id));
      }
      if (!row.imageBlobKey && ex.ogImage) {
        const key = await storeImage(ctx, ex.ogImage);
        if (key) await db.update(schema.articles).set({ imageBlobKey: key, imageUrl: ex.ogImage }).where(eq(schema.articles.id, row.id));
      }
      return { fetched: false, status: row.bodyStatus };
    }
    const status: "full" | "partial" = ex.paywall && totalChars < 1500 ? "partial" : "full";
    // The hero image (og:image) is shown separately, so body images skip it.
    const heroSrc = ex.ogImage ?? ex.imageUrls[0] ?? null;
    const images: { blobKey: string | null; src: string; credit: string }[] = [];
    for (const src of ex.imageUrls.filter((u) => u !== heroSrc).slice(0, 2)) {
      const key = await storeImage(ctx, src);
      if (key) images.push({ blobKey: key, src, credit: row.source });
    }
    const patch: Partial<ArticleRow> = {
      body: JSON.stringify({ paragraphs: ex.paragraphs, images }),
      bodyStatus: status,
    };
    if (cleanLead(row.lead).length < 20) {
      patch.lead = cleanLead(ex.ogDescription ?? ex.paragraphs[0] ?? row.lead).slice(0, 600);
    }
    if (!row.imageBlobKey) {
      if (heroSrc) {
        const key = await storeImage(ctx, heroSrc);
        if (key) {
          patch.imageBlobKey = key;
          patch.imageUrl = heroSrc;
        }
      }
    }
    await db.update(schema.articles).set(patch).where(eq(schema.articles.id, row.id));
    return { fetched: true, status };
  } catch {
    return { fetched: false, status: row.bodyStatus };
  }
}

// ---------- subpool construction ----------

type ClusterInfo = {
  mediaCount: number;
  scope: "domestic" | "global" | null; // majority of classified, null = none classified
  hasStrongChannel: boolean; // econ / major / global channel present
  lifeImpact: boolean;
};

const STRONG_CHANNELS = new Set(["econ", "major", "global"]);

async function buildClusterInfo(db: DB): Promise<Map<number, ClusterInfo>> {
  const recent = await db
    .select()
    .from(schema.articles)
    .orderBy(desc(schema.articles.publishedAt))
    .limit(400);
  const byCluster = new Map<string, ArticleRow[]>();
  for (const row of recent) {
    const key = row.clusterKey ?? `solo:${row.id}`;
    const list = byCluster.get(key) ?? [];
    list.push(row);
    byCluster.set(key, list);
  }
  const info = new Map<number, ClusterInfo>();
  for (const rows of byCluster.values()) {
    const sources = new Set(rows.map((r) => r.source));
    let dom = 0;
    let glo = 0;
    let strong = false;
    let life = false;
    for (const r of rows) {
      if (r.classified && r.scope) {
        if (r.scope === "domestic") dom++;
        else glo++;
      }
      if (STRONG_CHANNELS.has(r.feedChannel)) strong = true;
      if (hasLifeImpact(`${r.title} ${r.lead}`)) life = true;
    }
    const scope = dom === 0 && glo === 0 ? null : glo > dom ? "global" : "domestic";
    for (const r of rows) {
      info.set(r.id, { mediaCount: sources.size, scope, hasStrongChannel: strong, lifeImpact: life });
    }
  }
  return info;
}

function effectiveScope(row: ArticleRow, ci: ClusterInfo | undefined): "domestic" | "global" {
  if (ci?.scope) return ci.scope;
  if (row.classified && row.scope) return row.scope;
  // Media fallback (specs/02): Japanese domestic-ish channels count as
  // domestic. The politics tab does NOT use this fallback (see tabIncludes).
  if (row.lang === "en") return "global";
  return row.feedChannel === "global" ? "global" : "domestic";
}

function isException(_row: ArticleRow, ci: ClusterInfo | undefined): boolean {
  if (!ci) return false;
  return ci.mediaCount >= 3 || (ci.lifeImpact && ci.mediaCount >= 2);
}

// Sources removed at the user's decisions 2026-12-06: Yahoo!ニュース,
// 朝日新聞, and Google News (plus anything based on Google News). Their
// built-in feeds are gone from FEEDS (news.ts), so no new articles are
// collected; rows already in the pool are hidden everywhere and age out
// under the 24h rule. Google News rows are additionally purged
// physically on the next refresh (see Stage 11 in runRefresh), and
// tabIncludes / getBriefing exclude isGoogleNews rows outright, so an
// article that arrived via Google News never shows regardless of which
// outlet its <source> names.
const REMOVED_FEED_IDS = new Set([
  "yahoo-topics-top",
  "yahoo-topics-domestic",
  "yahoo-topics-world",
  "yahoo-topics-business",
  "yahoo-topics-ent",
  "yahoo-topics-sports",
  "yahoo-cat-it",
  "yahoo-cat-science",
  "yahoo-sorae",
  "asahi-headlines",
  "gn-top",
  "gn-ai",
  "gn-politics",
  "gn-scitech",
]);
const REMOVED_SOURCES = new Set(["Yahoo!ニュース", "朝日新聞", "朝日新聞デジタル", "Google News"]);

function isRemovedSource(row: ArticleRow, removed?: RemovedSources): boolean {
  if (REMOVED_FEED_IDS.has(row.feedId) || REMOVED_SOURCES.has(row.source)) return true;
  // Sources the user removed individually from the settings list.
  if (removed && (removed.feedIds.has(row.feedId) || removed.names.has(row.source))) return true;
  return false;
}

function displayable(row: ArticleRow): boolean {
  return !row.isGoogleNews && row.lead.trim().length > 0;
}

function tabIncludes(
  tab: TabId,
  row: ArticleRow,
  ci: ClusterInfo | undefined,
  removed?: RemovedSources,
): boolean {
  if (isRemovedSource(row, removed)) return false;
  if (tab === "top") {
    // Top is the merged timeline of the whole pool (user request,
    // 2026-12-06): every article inside the caller's 24h window appears,
    // including headline-only items whose lead is still empty. The
    // category tabs exclude those via displayable(). Freshness is
    // enforced by the caller, not here.
    // Exceptions: English-language articles (overseas media) are never
    // shown — those feeds were removed at the user's decision
    // (2026-12-06) and translation is not implemented, so the existing
    // BBC/Guardian rows stay out of the timeline until the 24h rule
    // deletes them. Google News articles are likewise never shown
    // (removed at the user's decision, 2026-12-06): they are other
    // outlets' articles re-distributed through Google's aggregator, so
    // they are excluded here by flag, not just by feed id / source name.
    return row.lang !== "en" && !row.isGoogleNews;
  }
  if (!displayable(row)) return false;
  const scope = effectiveScope(row, ci);
  const cat = row.category ?? "general";
  switch (tab) {
    case "domestic":
      return scope === "domestic" && cat === "general";
    case "politics":
      // No media fallback: a classified domestic judgment is mandatory.
      return row.classified && row.scope === "domestic" && cat === "politics" && (ci?.scope ?? "domestic") === "domestic";
    case "economy":
      return cat === "economy" && (scope === "domestic" || isException(row, ci));
    case "it":
      return cat === "it" && (scope === "domestic" || isException(row, ci));
    case "global":
      return scope === "global";
    case "science":
      return cat === "science" && (scope === "domestic" || isException(row, ci));
    case "entertainment":
      return cat === "entertainment" && (scope === "domestic" || isException(row, ci));
    case "sports":
      return cat === "sports" && (scope === "domestic" || isException(row, ci));
  }
}

async function computeTabRows(db: DB, tab: TabId): Promise<ArticleRow[]> {
  const now = Date.now();
  const pool = await db.select().from(schema.articles).orderBy(desc(schema.articles.publishedAt)).limit(1500);
  const info = await buildClusterInfo(db);
  const removed = await getRemovedSources(db);
  const fresh = pool.filter((r) => r.publishedAt >= now - EXPIRE_MS && r.fetchedAt >= now - EXPIRE_MS);
  const rows = fresh.filter((r) => tabIncludes(tab, r, info.get(r.id), removed));
  // The pool query is published-desc, so every tab — Top included — is a
  // strict newest-first timeline. Top is the full merged timeline (user
  // request, 2026-12-06): every pool article in the 24h window,
  // scrollable to the end — no 30-item cap. Other tabs keep
  // the spec cap of 30.
  return tab === "top" ? rows : rows.slice(0, 30);
}

async function rebuildSubpools(db: DB): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  const now = Date.now();
  for (const tab of TABS) {
    try {
      const rows = await computeTabRows(db, tab);
      await db.delete(schema.subpool).where(eq(schema.subpool.tab, tab));
      if (rows.length > 0) {
        await db.insert(schema.subpool).values(
          rows.map((r, i) => ({ tab, articleId: r.id, position: i, builtAt: now })),
        );
      }
      counts[tab] = rows.length;
    } catch {
      // A failed tab keeps its previous subpool (specs/02).
      counts[tab] = -1;
    }
  }
  return counts;
}

// ---------- refresh pipeline ----------

type RefreshArgs = { extendedBodyPass?: boolean; scheduled?: boolean; focusChannel?: string };

async function runRefresh(ctx: Ctx, args: RefreshArgs): Promise<{ started: boolean; reason?: string }> {
  const db = ctx.db<typeof schema>();
  const now = Date.now();
  const interval = await getIntervalHours(db);

  // Scheduled gate (specs/02): only for scheduled runs, only when the
  // configured interval is >= 2h. A skip is recorded in skip history only.
  if (args.scheduled && interval >= 2) {
    const lastRaw = await getMeta(db, "last_completed_at");
    const lastCompleted = lastRaw ? parseInt(lastRaw, 10) : NaN;
    if (Number.isFinite(lastCompleted) && now - lastCompleted < (interval * HOUR_MS - 60_000)) {
      await db.insert(schema.skipHistory).values({
        skippedAt: now,
        intervalHours: interval,
        lastCompletedAt: lastCompleted,
        reason: "間隔未経過",
      });
      const all = await db.select({ id: schema.skipHistory.id }).from(schema.skipHistory).orderBy(desc(schema.skipHistory.id)).limit(200);
      const excess = all.slice(50);
      if (excess.length > 0) {
        await db.delete(schema.skipHistory).where(inArray(schema.skipHistory.id, excess.map((r) => r.id)));
      }
      return { started: false, reason: "skipped-gate" };
    }
  }

  // Single-flight with stale takeover (4 min without heartbeat).
  const progress = await getProgress(db);
  if (progress.running && now - progress.updatedAt < 4 * 60_000) {
    return { started: false, reason: "already-running" };
  }

  const epoch = await getEpoch(db);
  const poolCountRows = await db.select({ c: sql<number>`count(*)` }).from(schema.articles);
  const poolEmpty = (poolCountRows[0]?.c ?? 0) === 0;
  const extended = args.extendedBodyPass === true || poolEmpty || typeof args.focusChannel === "string";

  const runId = progress.runId + 1;
  const log: { t: number; msg: string }[] = [];
  const pushLog = async (msg: string) => {
    log.push({ t: Date.now(), msg });
    const kept = log.slice(-60);
    log.length = 0;
    log.push(...kept);
    await saveProgress(db, {
      running: true,
      runId,
      startedAt: now,
      updatedAt: Date.now(),
      finalState: null,
      finishedAt: null,
      stats: null,
      log,
    });
  };
  await saveProgress(db, {
    running: true,
    runId,
    startedAt: now,
    updatedAt: now,
    finalState: null,
    finishedAt: null,
    stats: null,
    log,
  });

  const runStats: Record<string, number> = {};
  // Heartbeat without a log line: keeps the progress record fresh during
  // long stages so the stale-takeover / stale-failure rules don't misfire.
  const heartbeat = async () => {
    await saveProgress(db, {
      running: true,
      runId,
      startedAt: now,
      updatedAt: Date.now(),
      finalState: null,
      finishedAt: null,
      stats: null,
      log,
    });
  };
  try {
    // Stage 1: fetch all feeds (built-in + user-added), exclude PR /
    // stale / undated / future.
    const allFeeds = await loadAllFeeds(db);
    type Candidate = { feed: FeedDef; item: RawItem };
    const candidates: Candidate[] = [];
    let feedsOk = 0;
    let fetchedCount = 0;
    let excludedPr = 0;
    let excludedStale = 0;
    const results = await Promise.allSettled(
      allFeeds.map(async (feed) => ({ feed, xml: await fetchText(feed.url, 15000) })),
    );
    for (const res of results) {
      if (res.status !== "fulfilled") continue;
      feedsOk++;
      const items = parseFeed(res.value.xml, res.value.feed);
      for (const item of items) {
        fetchedCount++;
        if (item.publishedAt == null) {
          excludedStale++;
          continue;
        }
        if (item.publishedAt > now + 5 * 60_000) {
          excludedStale++;
          continue;
        }
        if (item.publishedAt < now - FRESH_INGEST_MS) {
          excludedStale++;
          continue;
        }
        if (isPrItem(item.title, item.link, item.lead)) {
          excludedPr++;
          continue;
        }
        candidates.push({ feed: res.value.feed, item });
      }
    }
    runStats.feedsOk = feedsOk;
    runStats.fetched = fetchedCount;
    runStats.excludedPr = excludedPr;
    await pushLog(
      `フィード取得 完了（${fetchedCount}件、成功フィード ${feedsOk}/${allFeeds.length}、除外 PR ${excludedPr}件・鮮度外 ${excludedStale}件）`,
    );
    if (feedsOk === 0) {
      throw new Error("全フィードの取得に失敗しました");
    }

    // Stage 2: pre-classification of candidates (rule-based).
    type Prepared = Candidate & { scope: "domestic" | "global"; category: string; urlKey: string };
    const preparedAll: Prepared[] = candidates.map((c) => {
      const cls = classifyArticle(c.item.title, c.item.lead, c.feed.channel, c.feed.lang);
      return { ...c, scope: cls.scope, category: cls.category, urlKey: normalizeUrlKey(c.item.link) };
    });
    await pushLog(`先行判定 完了（${Math.min(preparedAll.length, 160)}件を分類）`);

    // Stage 3: headline translation — not implemented (user decision).
    await pushLog("見出し翻訳 スキップ（翻訳は実装しない方針のため、英語記事は原文のまま収録）");

    // Stage 4: ingest new articles (dedupe by normalized URL).
    const existingRows = await db.select({ urlKey: schema.articles.urlKey }).from(schema.articles);
    const existingKeys = new Set(existingRows.map((r) => r.urlKey));
    const seenThisRun = new Set<string>();
    const toInsert = preparedAll.filter((p) => {
      if (existingKeys.has(p.urlKey) || seenThisRun.has(p.urlKey)) return false;
      seenThisRun.add(p.urlKey);
      return true;
    });
    // Event clustering against the recent pool (last 400) plus this batch.
    const recentRows = await db.select().from(schema.articles).orderBy(desc(schema.articles.publishedAt)).limit(400);
    const clusters: { key: string; grams: Set<string> }[] = [];
    const clusterSeen = new Set<string>();
    for (const r of recentRows) {
      const key = r.clusterKey ?? `c${r.id}`;
      if (clusterSeen.has(key)) continue;
      clusterSeen.add(key);
      clusters.push({ key, grams: titleGrams(r.title) });
    }
    let clusterSeq = Date.now();
    const insertedIds: number[] = [];
    for (const p of toInsert) {
      const grams = titleGrams(p.item.title);
      let clusterKey: string | null = null;
      for (const c of clusters) {
        if (gramSimilarity(grams, c.grams) >= 0.45) {
          clusterKey = c.key;
          break;
        }
      }
      if (!clusterKey) {
        clusterKey = `c${clusterSeq++}`;
        clusters.push({ key: clusterKey, grams });
      }
      const sourceName = p.feed.googleNews && p.item.source ? p.item.source : p.feed.name;
      const inserted = await db
        .insert(schema.articles)
        .values({
          urlKey: p.urlKey,
          url: p.item.link,
          title: p.item.title,
          lead: cleanLead(p.item.lead),
          body: null,
          bodyStatus: "lead",
          imageUrl: p.item.imageUrl,
          source: sourceName,
          feedId: p.feed.id,
          feedChannel: p.feed.channel,
          lang: p.feed.lang,
          publishedAt: p.item.publishedAt ?? now,
          fetchedAt: now,
          scope: p.scope,
          category: p.category,
          classified: true,
          clusterKey,
          isGoogleNews: p.feed.googleNews === true,
        })
        .returning({ id: schema.articles.id });
      const newId = inserted[0]?.id;
      if (newId != null) insertedIds.push(newId);
      // Feed-embedded full text (e.g. Gizmodo Atom) becomes the body directly.
      if (p.item.contentHtml && newId != null) {
        const paragraphs = htmlToParagraphs(p.item.contentHtml);
        if (paragraphs.length > 0) {
          await db
            .update(schema.articles)
            .set({ body: JSON.stringify({ paragraphs, images: [] }), bodyStatus: "full" })
            .where(eq(schema.articles.id, newId));
        }
      }
    }
    runStats.inserted = insertedIds.length;
    await pushLog(`収録 完了（新規 ${insertedIds.length}件）`);

    // Stage 5: copy feed images for new articles (budget 24).
    const newRows = insertedIds.length
      ? await db.select().from(schema.articles).where(inArray(schema.articles.id, insertedIds))
      : [];
    let imagesCopied = 0;
    const withImages = [...newRows].sort((a, b) => (b.imageUrl ? 1 : 0) - (a.imageUrl ? 1 : 0));
    for (const row of withImages.slice(0, 24)) {
      if (!row.imageUrl) continue;
      const key = await storeImage(ctx, row.imageUrl);
      if (key) {
        await db.update(schema.articles).set({ imageBlobKey: key }).where(eq(schema.articles.id, row.id));
        imagesCopied++;
      }
    }
    runStats.imagesCopied = imagesCopied;
    await pushLog(`画像コピー 完了（${imagesCopied}件）`);

    // Stage 6: classification of new items was done pre-ingest (rule-based).
    await pushLog(`主題分類 完了（新規 ${insertedIds.length}件、ルールベース判定）`);

    // Stage 7+9: tab fulfilment + body prefetch, budgets per specs/02.
    const allRows = await db.select().from(schema.articles).orderBy(desc(schema.articles.publishedAt)).limit(1500);
    const info = await buildClusterInfo(db);
    const removed = await getRemovedSources(db);
    const tabCounts = new Map<TabId, number>();
    for (const tab of TABS) tabCounts.set(tab, 0);
    for (const r of allRows) {
      for (const tab of TABS) {
        if (tabIncludes(tab, r, info.get(r.id), removed)) tabCounts.set(tab, (tabCounts.get(tab) ?? 0) + 1);
      }
    }
    const targets: Record<TabId, number> = {
      top: 30, domestic: 20, politics: 8, economy: 10, it: 12, global: 15, science: 6, entertainment: 12, sports: 12,
    };
    const deficient = new Set<TabId>(TABS.filter((t) => (tabCounts.get(t) ?? 0) < targets[t]));
    if (typeof args.focusChannel === "string" && (TABS as readonly string[]).includes(args.focusChannel)) {
      deficient.add(args.focusChannel as TabId);
    }
    const wouldHelp = (r: ArticleRow): boolean => {
      if (r.isGoogleNews) return false;
      const probe: ArticleRow = { ...r, lead: r.lead || "（本文取得後に表示）" };
      for (const tab of deficient) if (tabIncludes(tab, probe, info.get(r.id), removed)) return true;
      return false;
    };
    // Scarcity of the most-deficient tab this article could fill (0..1).
    const helpScore = (r: ArticleRow): number => {
      if (r.isGoogleNews) return 0;
      const probe: ArticleRow = { ...r, lead: r.lead || "（本文取得後に表示）" };
      let best = 0;
      for (const tab of deficient) {
        if (tabIncludes(tab, probe, info.get(r.id), removed)) {
          const ratio = (targets[tab] - (tabCounts.get(tab) ?? 0)) / targets[tab];
          if (ratio > best) best = ratio;
        }
      }
      return best;
    };
    const extractorVersion = parseInt((await getMeta(db, "extractor_version")) ?? "1", 10) || 1;
    const extractorStale = extractorVersion < EXTRACTOR_VERSION;
    // One-time cleanup of bodies stored by older extractors
    // (v1: Modelpress lead-only bodies, affiliate/donation blocks
    // baked into stored paragraphs; v2: Mediagene Premium card
    // titles/thumbnails in Lifehacker/Gizmodo bodies and page-1-only
    // ガジェット通信 bodies). Suspects join the queue regardless of
    // bodyStatus; the version is only marked done once every suspect
    // actually got a queue slot, so a cap-truncated pass resumes on
    // the next run instead of stranding the rest.
    const cleanupStale =
      (parseInt((await getMeta(db, "body_cleanup_version")) ?? "0", 10) || 0) < 2;
    const suspectIds = new Set<number>();
    if (cleanupStale) {
      for (const r of allRows) {
        if (!r.isGoogleNews && r.bodyStatus !== "lead" && bodyNeedsCleanup(r)) {
          suspectIds.add(r.id);
        }
      }
    }
    const needsBody = allRows.filter(
      (r) =>
        !r.isGoogleNews &&
        (suspectIds.has(r.id) ||
          (r.bodyStatus === "lead" &&
            (r.bodyTriedAt == null || extractorStale || now - r.bodyTriedAt >= 12 * HOUR_MS))),
    );
    needsBody.sort((a, b) => {
      // Cleanup suspects first: their stored bodies are actively
      // wrong (lead only, or ad-laced), which the reader sees every
      // time they open one of those articles — and there is a bounded
      // one-time set of them, so they must not be crowded out of the
      // per-run caps by the steady stream of lead-only articles.
      const as2 = suspectIds.has(a.id) ? 0 : 1;
      const bs2 = suspectIds.has(b.id) ? 0 : 1;
      if (as2 !== bs2) return as2 - bs2;
      // Empty-lead articles next: a successful body fetch fills their
      // lead from the article page, which is what makes them visible in
      // the category tabs at all (headline-only feeds like Yahoo topics
      // and Mainichi ship no lead).
      const ae = a.lead.trim() ? 1 : 0;
      const be = b.lead.trim() ? 1 : 0;
      if (ae !== be) return ae - be;
      const ah = wouldHelp(a) ? 0 : 1;
      const bh = wouldHelp(b) ? 0 : 1;
      if (ah !== bh) return ah - bh;
      const as = helpScore(a);
      const bs = helpScore(b);
      if (as !== bs) return bs - as;
      return b.publishedAt - a.publishedAt;
    });
    const jaCap = extended ? 110 : 36;
    const enCap = extended ? 40 : 18;
    const totalCap = extended ? 160 : 60;
    let jaUsed = 0;
    let enUsed = 0;
    let totalUsed = 0;
    let bodiesFetched = 0;
    const queue: ArticleRow[] = [];
    for (const r of needsBody) {
      if (totalUsed >= totalCap) break;
      if (r.lang === "ja" && jaUsed >= jaCap) continue;
      if (r.lang === "en" && enUsed >= enCap) continue;
      queue.push(r);
      if (r.lang === "ja") jaUsed++;
      else enUsed++;
      totalUsed++;
    }
    const CONCURRENCY = 6;
    for (let i = 0; i < queue.length; i += CONCURRENCY) {
      const batch = queue.slice(i, i + CONCURRENCY);
      const results = await Promise.all(batch.map((r) => fetchAndStoreBody(ctx, db, r)));
      bodiesFetched += results.filter((r) => r.fetched).length;
      await heartbeat();
      if ((await getEpoch(db)) !== epoch) throw new Error("reset-during-run");
    }
    runStats.bodiesFetched = bodiesFetched;
    if (extractorStale) await setMeta(db, "extractor_version", String(EXTRACTOR_VERSION));
    if (cleanupStale && [...suspectIds].every((id) => queue.some((r) => r.id === id))) {
      await setMeta(db, "body_cleanup_version", "2");
    }
    await pushLog(`タブ充足 完了（不足タブ ${deficient.size}件を優先）`);
    await pushLog(`本文先行取得 完了（${bodiesFetched}件取得／対象 ${queue.length}件）`);

    // Stage 8: classification backlog (normally empty; all ingest is classified).
    // Classification rules version 2 (2026-12-06: sports split out of
    // entertainment) re-runs the rules over the whole pool once, so
    // articles ingested under the old marker sets move to the sports
    // category/tab where they belong.
    const classVersion = parseInt((await getMeta(db, "classification_version")) ?? "1", 10) || 1;
    const reclassifyAll = classVersion < 2;
    const unclassified = reclassifyAll
      ? await db.select().from(schema.articles).limit(600)
      : await db
          .select()
          .from(schema.articles)
          .where(eq(schema.articles.classified, false))
          .limit(extended ? 480 : 120);
    for (const r of unclassified) {
      const cls = classifyArticle(r.title, r.lead, r.feedChannel, r.lang);
      await db
        .update(schema.articles)
        .set({ scope: cls.scope, category: cls.category, classified: true })
        .where(eq(schema.articles.id, r.id));
    }
    if (reclassifyAll) await setMeta(db, "classification_version", "2");
    await pushLog(`分類バックログ 完了（${unclassified.length}件）`);

    // Stage 10: translation backlog — not implemented (user decision).
    await pushLog("翻訳バックログ スキップ（翻訳は実装しない方針）");

    // Stage 11: 24h dual-clock deletion. Google News rows are deleted
    // unconditionally as well (user decision, 2026-12-06): the feeds are
    // gone, so the pool copy is purged on the first refresh after the
    // removal instead of lingering for the rest of its 24h window.
    const cutoff = now - EXPIRE_MS;
    const doomed = await db
      .select({ id: schema.articles.id, imageBlobKey: schema.articles.imageBlobKey, body: schema.articles.body })
      .from(schema.articles)
      .where(
        or(
          lt(schema.articles.publishedAt, cutoff),
          lt(schema.articles.fetchedAt, cutoff),
          eq(schema.articles.isGoogleNews, true),
        ),
      );
    for (const d of doomed) {
      if (d.imageBlobKey) {
        try {
          await ctx.blobs.delete(d.imageBlobKey);
        } catch {
          /* ignore */
        }
      }
      if (d.body) {
        try {
          const parsed = JSON.parse(d.body) as { images?: { blobKey?: string | null }[] };
          for (const img of parsed.images ?? []) {
            if (img.blobKey) {
              try {
                await ctx.blobs.delete(img.blobKey);
              } catch {
                /* ignore */
              }
            }
          }
        } catch {
          /* ignore */
        }
      }
    }
    if (doomed.length > 0) {
      await db.delete(schema.articles).where(inArray(schema.articles.id, doomed.map((d) => d.id)));
      await db.delete(schema.subpool).where(inArray(schema.subpool.articleId, doomed.map((d) => d.id)));
    }
    runStats.deleted = doomed.length;
    await pushLog(`24時間削除 完了（${doomed.length}件）`);

    // Stage 12: international gate. Translation is not implemented (user
    // decision), so English articles are shown in the original language.
    await pushLog("国際ゲート 確認（翻訳を行わない方針のため原文表示）");

    // Stage 13: rebuild subpools per tab.
    if ((await getEpoch(db)) !== epoch) throw new Error("reset-during-run");
    const counts = await rebuildSubpools(db);
    await pushLog(
      `サブプール再構築 完了（トップ ${counts.top}／国内 ${counts.domestic}／政治 ${counts.politics}／経済 ${counts.economy}／IT・AI ${counts.it}／国際 ${counts.global}／科学 ${counts.science}／エンタメ ${counts.entertainment}／スポーツ ${counts.sports}）`,
    );

    // Stage 14: record final state (success) — the only place success is set.
    const finishedAt = Date.now();
    const stats = await getStats(db);
    stats.adsExcludedTotal += excludedPr;
    stats.lastRun = { ...runStats };
    await setMeta(db, "stats", JSON.stringify(stats));
    await setMeta(db, "last_completed_at", String(finishedAt));
    await setMeta(db, "last_updated_at", String(finishedAt));
    log.push({ t: finishedAt, msg: `完了（収録 ${runStats.inserted ?? 0}件、本文 ${bodiesFetched}件）` });
    await saveProgress(db, {
      running: false,
      runId,
      startedAt: now,
      updatedAt: finishedAt,
      finalState: "success",
      finishedAt,
      stats: runStats,
      log: log.slice(-60),
    });
    ctx.invalidateQueries();
    return { started: true };
  } catch (err) {
    const finishedAt = Date.now();
    const message = err instanceof Error ? err.message : String(err);
    const resetAbort = message === "reset-during-run";
    log.push({ t: finishedAt, msg: resetAbort ? "中断（リセットが優先されました）" : `失敗（${message}）` });
    await saveProgress(db, {
      running: false,
      runId,
      startedAt: now,
      updatedAt: finishedAt,
      finalState: "failure",
      finishedAt,
      stats: runStats,
      log: log.slice(-60),
    });
    if (!resetAbort) {
      await setMeta(db, "last_completed_at", String(finishedAt));
    }
    ctx.invalidateQueries();
    return { started: true };
  }
}

// ---------- shared response shapes ----------

const articleSummary = z.object({
  id: z.number(),
  title: z.string(),
  lead: z.string(),
  source: z.string(),
  publishedAt: z.string(),
  imageUrl: z.string().nullable(),
  bodyStatus: z.enum(["full", "partial", "lead"]),
  lang: z.enum(["ja", "en"]),
});

const skipEntry = z.object({
  skippedAt: z.string(),
  skippedAtJst: z.string(),
  intervalHours: z.number(),
  lastCompletedAt: z.string(),
  lastCompletedAtJst: z.string(),
  reason: z.string(),
});

async function readSkipHistory(db: DB): Promise<z.infer<typeof skipEntry>[]> {
  const rows = await db.select().from(schema.skipHistory).orderBy(desc(schema.skipHistory.id)).limit(50);
  return rows.map((r) => ({
    skippedAt: new Date(r.skippedAt).toISOString(),
    skippedAtJst: fmtFull(r.skippedAt),
    intervalHours: r.intervalHours,
    lastCompletedAt: new Date(r.lastCompletedAt).toISOString(),
    lastCompletedAtJst: fmtFull(r.lastCompletedAt),
    reason: r.reason,
  }));
}

const statusResponse = z.object({
  running: z.boolean(),
  finalState: z.enum(["success", "failure"]).nullable(),
  finishedAt: z.string().nullable(),
  startedAt: z.string().nullable(),
  lastUpdatedAt: z.string().nullable(),
  lastUpdatedHm: z.string().nullable(),
  intervalHours: z.number(),
  stats: z.record(z.string(), z.number()).nullable(),
  log: z.array(z.object({ t: z.string(), time: z.string(), msg: z.string() })),
  skipHistory: z.array(skipEntry),
});

async function buildStatus(ctx: Ctx): Promise<z.infer<typeof statusResponse>> {
  const db = ctx.db<typeof schema>();
  const progress = await getProgress(db);
  const lastUpdatedRaw = await getMeta(db, "last_updated_at");
  const lastUpdated = lastUpdatedRaw ? parseInt(lastUpdatedRaw, 10) : NaN;
  // A progress record stuck in "running" with no heartbeat for >6 min is
  // treated as a failed final state (specs/02).
  let running = progress.running;
  let finalState = progress.finalState;
  let finishedAt = progress.finishedAt;
  if (running && Date.now() - progress.updatedAt > 6 * 60_000) {
    running = false;
    finalState = "failure";
    finishedAt = progress.updatedAt;
  }
  return {
    running,
    finalState,
    finishedAt: finishedAt ? new Date(finishedAt).toISOString() : null,
    startedAt: progress.startedAt ? new Date(progress.startedAt).toISOString() : null,
    lastUpdatedAt: Number.isFinite(lastUpdated) ? new Date(lastUpdated).toISOString() : null,
    lastUpdatedHm: Number.isFinite(lastUpdated) ? fmtHMS(lastUpdated).slice(0, 5) : null,
    intervalHours: await getIntervalHours(db),
    stats: progress.stats,
    log: progress.log.map((l) => ({ t: new Date(l.t).toISOString(), time: fmtHMS(l.t), msg: l.msg })),
    skipHistory: await readSkipHistory(db),
  };
}

const storyResponse = z.object({
  id: z.number(),
  title: z.string(),
  lead: z.string(),
  source: z.string(),
  publishedAt: z.string(),
  publishedJst: z.string(),
  url: z.string(),
  bodyStatus: z.enum(["full", "partial", "lead"]),
  lang: z.enum(["ja", "en"]),
  isGoogleNews: z.boolean(),
  paragraphs: z.array(z.string()),
  images: z.array(z.object({ url: z.string(), credit: z.string() })),
  heroImageUrl: z.string().nullable(),
});

async function buildStory(ctx: Ctx, row: ArticleRow): Promise<z.infer<typeof storyResponse>> {
  let paragraphs: string[] = [];
  const images: { url: string; credit: string }[] = [];
  if (row.body) {
    try {
      const parsed = JSON.parse(row.body) as {
        paragraphs?: string[];
        images?: { blobKey?: string | null; src: string; credit: string }[];
      };
      paragraphs = parsed.paragraphs ?? [];
      for (const img of parsed.images ?? []) {
        if (img.blobKey) {
          try {
            images.push({ url: await ctx.blobs.getUrl(img.blobKey), credit: img.credit });
          } catch {
            /* skip */
          }
        }
      }
    } catch {
      /* ignore */
    }
  }
  return {
    id: row.id,
    title: row.title,
    lead: row.lead,
    source: row.source,
    publishedAt: new Date(row.publishedAt).toISOString(),
    publishedJst: fmtFull(row.publishedAt),
    url: row.url,
    bodyStatus: row.bodyStatus,
    lang: row.lang,
    isGoogleNews: row.isGoogleNews,
    paragraphs,
    images,
    heroImageUrl: await imageUrlFor(ctx, row),
  };
}

const customFeedEntry = z.object({
  id: z.number(),
  name: z.string(),
  url: z.string(),
  channel: z.string(),
  lang: z.enum(["ja", "en"]),
  createdAt: z.string(),
});

type CustomFeedRow = typeof schema.customFeeds.$inferSelect;

function toCustomFeedEntry(r: CustomFeedRow): z.infer<typeof customFeedEntry> {
  return {
    id: r.id,
    name: r.name,
    url: r.url,
    channel: r.channel,
    lang: r.lang,
    createdAt: new Date(r.createdAt).toISOString(),
  };
}

// ---------- feed sources (settings: genre-grouped source list) ----------

const feedSourceEntry = z.object({
  name: z.string(),
  // How many feeds carry this source name inside the genre (e.g. the
  // eight Yahoo!ニュース feeds spread across genres count per genre).
  count: z.number(),
  lang: z.enum(["ja", "en"]),
  custom: z.boolean(),
  customId: z.number().nullable(),
  // Built-in FEEDS ids this entry covers (empty for user-added feeds);
  // the settings list passes them to removeFeedSource for per-source
  // removal.
  feedIds: z.array(z.string()),
});

const feedSourceGenre = z.object({
  channel: z.string(),
  sources: z.array(feedSourceEntry),
});

// Display order for the genre groups in the settings source list.
const GENRE_ORDER = ["major", "domestic", "it", "econ", "science", "global", "ent", "sport", "hot", "search"];

// ---------- public actions ----------

export const Actions = {
  refreshNews: defineAction({
    description:
      "Runs one news collection cycle (feeds, rule-based classification, body prefetch, subpool rebuild). Pass scheduled=true for the hourly cron run so the interval gate applies.",
    request: z.object({
      extendedBodyPass: z.boolean().optional(),
      scheduled: z.boolean().optional(),
      focusChannel: z.string().max(20).optional(),
    }),
    response: z.object({
      started: z.boolean(),
      reason: z.string().nullable(),
    }),
    async handler(ctx, args) {
      const result = await runRefresh(ctx, args);
      return { started: result.started, reason: result.reason ?? null };
    },
  }),

  getBriefing: defineAction({
    description: "Returns the stored subpool (article list) for one tab, newest first, with expired rows filtered out.",
    request: z.object({ channel: z.enum(TABS) }),
    response: z.object({
      channel: z.enum(TABS),
      updatedAt: z.string().nullable(),
      articles: z.array(articleSummary),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const now = Date.now();
      const sub = await db
        .select()
        .from(schema.subpool)
        .where(eq(schema.subpool.tab, args.channel))
        .orderBy(schema.subpool.position);
      let rows: ArticleRow[] = [];
      if (sub.length > 0) {
        const ids = sub.map((s) => s.articleId);
        const found = await db.select().from(schema.articles).where(inArray(schema.articles.id, ids));
        const byId = new Map(found.map((r) => [r.id, r]));
        rows = ids.map((id) => byId.get(id)).filter((r): r is ArticleRow => r != null);
      } else {
        // Migration fallback: compute on the fly with the same rules.
        rows = await computeTabRows(db, args.channel);
      }
      const removed = await getRemovedSources(db);
      const fresh = rows.filter(
        (r) =>
          r.publishedAt >= now - EXPIRE_MS &&
          r.fetchedAt >= now - EXPIRE_MS &&
          !isRemovedSource(r, removed) &&
          !r.isGoogleNews &&
          r.lang !== "en",
      );
      const lastUpdatedRaw = await getMeta(db, "last_updated_at");
      const articles: z.infer<typeof articleSummary>[] = [];
      // Top returns the whole merged timeline; other tabs cap at 30.
      const visible = args.channel === "top" ? fresh : fresh.slice(0, 30);
      for (const r of visible) {
        articles.push({
          id: r.id,
          title: r.title,
          lead: r.lead,
          source: r.source,
          publishedAt: new Date(r.publishedAt).toISOString(),
          imageUrl: await imageUrlFor(ctx, r),
          bodyStatus: r.bodyStatus,
          lang: r.lang,
        });
      }
      return {
        channel: args.channel,
        updatedAt: lastUpdatedRaw ? new Date(parseInt(lastUpdatedRaw, 10)).toISOString() : null,
        articles,
      };
    },
  }),

  getStory: defineAction({
    description: "Returns one article's stored data immediately; never starts fetching or translation.",
    request: z.object({ articleId: z.number().int().positive() }),
    response: storyResponse.nullable(),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.articles).where(eq(schema.articles.id, args.articleId)).limit(1);
      const row = rows[0];
      if (!row) return null;
      return buildStory(ctx, row);
    },
  }),

  fetchStoryBody: defineAction({
    description:
      "On-demand body fetch for an opened article whose body is still lead-only or was stored by an older extractor (multi-page articles fetched page-1-only, promo blocks baked in). Retries are allowed 30 seconds after the previous attempt, so an article the prefetch could not extract is retried when the reader opens it. Returns the updated story.",
    request: z.object({ articleId: z.number().int().positive() }),
    response: storyResponse.nullable(),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.articles).where(eq(schema.articles.id, args.articleId)).limit(1);
      const row = rows[0];
      if (!row) return null;
      const now = Date.now();
      if (
        (row.bodyStatus === "lead" || bodyNeedsCleanup(row)) &&
        (row.bodyTriedAt == null || now - row.bodyTriedAt >= 30_000)
      ) {
        await fetchAndStoreBody(ctx, db, row);
        const updated = await db.select().from(schema.articles).where(eq(schema.articles.id, args.articleId)).limit(1);
        if (updated[0]) return buildStory(ctx, updated[0]);
      }
      return buildStory(ctx, row);
    },
  }),

  getYou: defineAction({
    description: "Returns the settings-screen statistics: last update, pool size, body breakdown, PR exclusion total, and skip history.",
    request: z.object({}),
    response: z.object({
      lastUpdatedAt: z.string().nullable(),
      lastUpdatedJst: z.string().nullable(),
      poolCount: z.number(),
      bodyFull: z.number(),
      bodyPartial: z.number(),
      bodyLead: z.number(),
      inAppReadable: z.number(),
      adsExcludedTotal: z.number(),
      intervalHours: z.number(),
      builtinFeedCount: z.number(),
      customFeedCount: z.number(),
      skipHistory: z.array(skipEntry),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const all = await db
        .select({ bodyStatus: schema.articles.bodyStatus })
        .from(schema.articles);
      let full = 0;
      let partial = 0;
      let lead = 0;
      for (const r of all) {
        if (r.bodyStatus === "full") full++;
        else if (r.bodyStatus === "partial") partial++;
        else lead++;
      }
      const stats = await getStats(db);
      const removedSources = await getRemovedSources(db);
      const lastUpdatedRaw = await getMeta(db, "last_updated_at");
      const lastUpdated = lastUpdatedRaw ? parseInt(lastUpdatedRaw, 10) : NaN;
      return {
        lastUpdatedAt: Number.isFinite(lastUpdated) ? new Date(lastUpdated).toISOString() : null,
        lastUpdatedJst: Number.isFinite(lastUpdated) ? fmtFull(lastUpdated) : null,
        poolCount: all.length,
        bodyFull: full,
        bodyPartial: partial,
        bodyLead: lead,
        inAppReadable: full + partial,
        adsExcludedTotal: stats.adsExcludedTotal,
        intervalHours: await getIntervalHours(db),
        builtinFeedCount: FEEDS.filter((f) => !removedSources.feedIds.has(f.id)).length,
        customFeedCount: (await db.select({ id: schema.customFeeds.id }).from(schema.customFeeds)).length,
        skipHistory: await readSkipHistory(db),
      };
    },
  }),

  getRefreshStatus: defineAction({
    description: "Returns the collection progress record (running flag, final state, stage log) and the scheduled-run skip history.",
    request: z.object({}),
    response: statusResponse,
    async handler(ctx) {
      return buildStatus(ctx);
    },
  }),

  setRefreshInterval: defineAction({
    description: "Saves the collection interval in hours (one of 1, 2, 3, 4, 6, 8, 12, 24) on the server.",
    request: z.object({ hours: z.number().int() }),
    response: z.object({ ok: z.literal(true), intervalHours: z.number() }),
    async handler(ctx, args): Promise<{ ok: true; intervalHours: number }> {
      if (!VALID_INTERVALS.includes(args.hours)) {
        throw new Error("収集間隔は 1 / 2 / 3 / 4 / 6 / 8 / 12 / 24 時間から選んでください");
      }
      const db = ctx.db<typeof schema>();
      await setMeta(db, "refresh_interval_hours", String(args.hours));
      return { ok: true, intervalHours: args.hours };
    },
  }),

  listFeedSources: defineAction({
    description:
      "Returns every collection source (built-in feeds plus user-added feeds) grouped by genre channel for the settings source list. Built-in feeds sharing a name inside one genre are merged into one entry with a feed count. Sources the user removed individually are excluded.",
    request: z.object({}),
    response: z.object({ genres: z.array(feedSourceGenre) }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const removed = await getRemovedSources(db);
      const byChannel = new Map<string, Map<string, z.infer<typeof feedSourceEntry>>>();
      const put = (channel: string, entry: z.infer<typeof feedSourceEntry>) => {
        let group = byChannel.get(channel);
        if (!group) {
          group = new Map();
          byChannel.set(channel, group);
        }
        const prev = group.get(entry.name);
        if (prev && !prev.custom && !entry.custom) {
          prev.count += entry.count;
          prev.feedIds.push(...entry.feedIds);
        } else if (!prev) {
          group.set(entry.name, entry);
        }
      };
      for (const f of FEEDS) {
        if (removed.feedIds.has(f.id)) continue;
        put(f.channel, { name: f.name, count: 1, lang: f.lang, custom: false, customId: null, feedIds: [f.id] });
      }
      const customRows = await db.select().from(schema.customFeeds).orderBy(schema.customFeeds.id);
      for (const r of customRows) {
        put(r.channel, { name: r.name, count: 1, lang: r.lang, custom: true, customId: r.id, feedIds: [] });
      }
      const channels = [...byChannel.keys()].sort((a, b) => {
        const ia = GENRE_ORDER.indexOf(a);
        const ib = GENRE_ORDER.indexOf(b);
        return (ia === -1 ? GENRE_ORDER.length : ia) - (ib === -1 ? GENRE_ORDER.length : ib);
      });
      return {
        genres: channels.map((channel) => ({
          channel,
          sources: [...(byChannel.get(channel)?.values() ?? [])],
        })),
      };
    },
  }),

  listCustomFeeds: defineAction({
    description: "Lists the user-added RSS/Atom feeds that are collected together with the built-in feeds.",
    request: z.object({}),
    response: z.object({ feeds: z.array(customFeedEntry) }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.customFeeds).orderBy(schema.customFeeds.id);
      return { feeds: rows.map(toCustomFeedEntry) };
    },
  }),

  addCustomFeed: defineAction({
    description:
      "Registers a user-supplied RSS/Atom feed after verifying it can be fetched and parsed. A web page URL is accepted too: the feed the page declares for itself is resolved and registered.",
    request: z.object({
      url: z.string().trim().min(1, "フィードのURLを入力してください").max(2000),
      name: z.string().trim().max(60).optional(),
      channel: z.enum(CUSTOM_FEED_CHANNELS),
      lang: z.enum(["ja", "en"]),
    }),
    response: z.object({ feed: customFeedEntry }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      let parsed: URL;
      try {
        parsed = new URL(args.url);
      } catch {
        throw new Error("URLの形式が正しくありません");
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error("http または https のURLを入力してください");
      }
      if (parsed.hostname === "news.google.com") {
        throw new Error("Google Newsのフィードは登録できません（収集元から除外されています）");
      }
      const probe: FeedDef = { id: "probe", name: "probe", url: parsed.toString(), channel: args.channel, lang: args.lang };
      let xml: string;
      try {
        xml = await fetchText(probe.url, 15000);
      } catch {
        throw new Error("URLにアクセスできませんでした。アドレスを確認してください");
      }
      let items = parseFeed(xml, probe);
      let feedUrl = probe.url;
      if (items.length === 0) {
        // Not a feed document: if it is a web page, follow the feed the
        // page declares for itself and register that instead.
        const candidates = discoverFeedUrls(xml, probe.url);
        let resolved: { url: string; xml: string; items: RawItem[] } | null = null;
        for (const cand of candidates) {
          try {
            const candXml = await fetchText(cand, 15000);
            const candItems = parseFeed(candXml, { ...probe, url: cand });
            if (candItems.length > 0) {
              resolved = { url: cand, xml: candXml, items: candItems };
              break;
            }
          } catch {
            /* try the next candidate */
          }
        }
        if (!resolved) {
          throw new Error("フィードとして読み取れませんでした。RSS/AtomフィードのURLを入力してください");
        }
        feedUrl = resolved.url;
        xml = resolved.xml;
        items = resolved.items;
      }
      try {
        if (new URL(feedUrl).hostname === "news.google.com") {
          throw new Error("Google Newsのフィードは登録できません（収集元から除外されています）");
        }
      } catch (e) {
        if (e instanceof Error && e.message.includes("Google News")) throw e;
        /* an unparseable resolved URL falls through to the checks below */
      }
      const urlKey = normalizeUrlKey(feedUrl);
      const knownKeys = new Set<string>([
        ...FEEDS.map((f) => normalizeUrlKey(f.url)),
        ...(await db.select({ urlKey: schema.customFeeds.urlKey }).from(schema.customFeeds)).map((r) => r.urlKey),
      ]);
      if (knownKeys.has(urlKey)) {
        throw new Error("このフィードはすでに登録されています");
      }
      const name =
        (args.name ?? "").trim() ||
        parseFeedTitle(xml) ||
        (() => {
          try {
            return new URL(feedUrl).hostname;
          } catch {
            return feedUrl;
          }
        })();
      const inserted = await db
        .insert(schema.customFeeds)
        .values({ name, url: feedUrl, urlKey, channel: args.channel, lang: args.lang, createdAt: Date.now() })
        .returning();
      const row = inserted[0];
      if (!row) throw new Error("登録に失敗しました。もう一度お試しください");
      ctx.invalidateQueries();
      return { feed: toCustomFeedEntry(row) };
    },
  }),

  removeCustomFeed: defineAction({
    description:
      "Removes a user-added feed. Articles already collected from it stay until the usual 24-hour expiry.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx, args): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.customFeeds).where(eq(schema.customFeeds.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  removeFeedSource: defineAction({
    description:
      "Removes built-in collection sources by feed id, as chosen individually in the settings source list: collection stops for those feeds and their already-collected articles stop showing immediately (they age out under the 24-hour rule).",
    request: z.object({ feedIds: z.array(z.string().trim().min(1).max(80)).min(1).max(60) }),
    response: z.object({ ok: z.literal(true), removedCount: z.number() }),
    async handler(ctx, args): Promise<{ ok: true; removedCount: number }> {
      const db = ctx.db<typeof schema>();
      const targets = FEEDS.filter((f) => args.feedIds.includes(f.id));
      if (targets.length === 0) throw new Error("対象のソース元が見つかりませんでした");
      const removed = await getRemovedSources(db);
      for (const f of targets) {
        removed.feedIds.add(f.id);
        removed.names.add(f.name);
      }
      await saveRemovedSources(db, removed);
      ctx.invalidateQueries();
      return { ok: true, removedCount: targets.length };
    },
  }),

  resetNews: defineAction({
    description:
      "Deletes all collected news data (articles, bodies, images, logs, stats, skip history) while keeping settings. An in-flight collection's results are discarded.",
    request: z.object({}),
    response: z.object({ ok: z.literal(true) }),
    async handler(ctx): Promise<{ ok: true }> {
      const db = ctx.db<typeof schema>();
      const epoch = await getEpoch(db);
      await setMeta(db, "reset_epoch", String(epoch + 1));
      const rows = await db.select({ imageBlobKey: schema.articles.imageBlobKey, body: schema.articles.body }).from(schema.articles);
      for (const r of rows) {
        if (r.imageBlobKey) {
          try {
            await ctx.blobs.delete(r.imageBlobKey);
          } catch {
            /* ignore */
          }
        }
        if (r.body) {
          try {
            const parsed = JSON.parse(r.body) as { images?: { blobKey?: string | null }[] };
            for (const img of parsed.images ?? []) {
              if (img.blobKey) {
                try {
                  await ctx.blobs.delete(img.blobKey);
                } catch {
                  /* ignore */
                }
              }
            }
          } catch {
            /* ignore */
          }
        }
      }
      await db.delete(schema.articles);
      await db.delete(schema.subpool);
      await db.delete(schema.skipHistory);
      await db.delete(schema.meta).where(
        inArray(schema.meta.key, ["progress", "stats", "last_completed_at", "last_updated_at"]),
      );
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
