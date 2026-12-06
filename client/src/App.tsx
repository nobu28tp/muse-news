import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ExternalLink, RefreshCw, Settings as SettingsIcon, Trash2, X } from "lucide-react";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { api, type ApiResponse } from "./api";

const FIELDS = actionFields<typeof Actions>();

type Status = ApiResponse<typeof api, "getRefreshStatus">;
type Briefing = ApiResponse<typeof api, "getBriefing">;
type Story = NonNullable<ApiResponse<typeof api, "getStory">>;
type YouInfo = ApiResponse<typeof api, "getYou">;
type ArticleSummary = Briefing["articles"][number];

type ThemeMode = "system" | "light" | "dark";
type FontSize = "small" | "standard" | "large" | "xlarge";
type View = { name: "list" } | { name: "settings" };

// Scroll-position persistence for the single timeline (user request,
// 2026-12-06). The anchor is the article at the top of the viewport
// plus its offset from the viewport top, so a restore lands on the
// same article even when newer articles were inserted above it or the
// font size (and therefore row heights) changed; scrollTop is kept as
// the fallback for when that article has aged out of the 24h pool.
// The key starts with "mn-scroll-" so resetNews' client-side cleanup
// in SettingsView clears it together with the legacy key.
const SCROLL_ANCHOR_KEY = "mn-scroll-anchor";
type SavedScroll = { articleId: number | null; offset: number; scrollTop: number };

function readSavedScroll(): SavedScroll | null {
  try {
    const raw = localStorage.getItem(SCROLL_ANCHOR_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SavedScroll>;
      if (typeof parsed.scrollTop === "number" && Number.isFinite(parsed.scrollTop)) {
        return {
          articleId: typeof parsed.articleId === "number" ? parsed.articleId : null,
          offset: typeof parsed.offset === "number" && Number.isFinite(parsed.offset) ? parsed.offset : 0,
          scrollTop: parsed.scrollTop,
        };
      }
    }
    const legacy = localStorage.getItem("mn-scroll-top");
    const n = legacy ? parseFloat(legacy) : NaN;
    if (Number.isFinite(n)) return { articleId: null, offset: 0, scrollTop: n };
  } catch {
    /* storage unavailable */
  }
  return null;
}

const INTERVALS = [1, 2, 3, 4, 6, 8, 12, 24];

// ---------- formatting helpers ----------

function formatLead(raw: string): string {
  const text = raw.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  const chars = Array.from(text);
  if (chars.length > 90) return `${chars.slice(0, 90).join("")}...`;
  return text;
}

const rowTimeFmt = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
const rowDayFmt = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  month: "numeric",
  day: "numeric",
});
const rowDayKeyFmt = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "numeric",
  day: "numeric",
});

function rowTime(iso: string): string {
  const d = new Date(iso);
  const today = rowDayKeyFmt.format(new Date());
  if (rowDayKeyFmt.format(d) === today) return rowTimeFmt.format(d);
  return `${rowDayFmt.format(d)} ${rowTimeFmt.format(d)}`;
}

// ---------- time-slot jump bar ----------
// One slot per JST hour present in the pool. The pool spans at most
// 24h, so a slot is keyed by JST date + hour (the same hour number can
// occur on two dates at the edges of the window). Articles arrive
// published-descending, so the first article met in a slot is that
// hour's newest — the jump target.

const rowHourPartsFmt = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  hour: "2-digit",
  hourCycle: "h23",
});

function jstHour(d: Date): number {
  for (const p of rowHourPartsFmt.formatToParts(d)) {
    if (p.type === "hour") {
      const n = parseInt(p.value, 10);
      return Number.isFinite(n) ? n % 24 : 0;
    }
  }
  return 0;
}

function slotKeyOf(iso: string): string {
  const d = new Date(iso);
  return `${rowDayKeyFmt.format(d)}#${jstHour(d)}`;
}

type TimeSlot = { key: string; label: string; articleId: number; count: number };

function buildTimeSlots(articles: ArticleSummary[]): TimeSlot[] {
  const todayKey = rowDayKeyFmt.format(new Date());
  const slots: TimeSlot[] = [];
  const byKey = new Map<string, TimeSlot>();
  for (const a of articles) {
    const key = slotKeyOf(a.publishedAt);
    const existing = byKey.get(key);
    if (existing) {
      existing.count += 1;
      continue;
    }
    const d = new Date(a.publishedAt);
    const hour = jstHour(d);
    const label =
      rowDayKeyFmt.format(d) === todayKey ? `${hour}時` : `${rowDayFmt.format(d)} ${hour}時`;
    const slot: TimeSlot = { key, label, articleId: a.id, count: 1 };
    byKey.set(key, slot);
    slots.push(slot);
  }
  return slots;
}

function slotChipClass(active: boolean): string {
  return `shrink-0 whitespace-nowrap border border-line px-3 py-1.5 text-[12.5px] ${
    active ? "bg-inverse font-bold text-inverse-ink" : "bg-paper-raised"
  }`;
}

// ---------- shared small components ----------

// Commercial-use notice: exact wording fixed by specs/04 (heading + 9
// sentences, at most one comma per sentence). Used on the first-run
// screen and in Settings — the same component in both places.
export function CommercialNotice() {
  return (
    <section aria-label="商用利用に関する注意" className="border border-line bg-paper-raised px-4 py-3">
      <h3 className="font-serif text-[15px] font-bold">商用利用に関する注意</h3>
      <div className="mt-2 space-y-2 text-[12.5px] leading-[1.8]">
        <p>
          このアプリは個人利用を前提に構築されています。情報源には各ニュース配信元が公開するRSSフィードを使っています。多くのRSSフィードは利用規約で個人利用や非商用利用に限られています。大規模なアクセスを禁止しているフィードも少なくありません。
        </p>
        <p>
          このアプリを構築したプロンプト（仕様書）を流用する場合も同様です。RSSフィードを最初から同梱したオリジナルのニュースアプリを商用目的で公開する際は、フィードのURLを除外してください。Webサービスとして公開する場合も同じ扱いになります。
        </p>
        <p>
          商用で利用する場合は各配信元の利用規約を必ず確認してください。必要な許諾も各自で得てください。
        </p>
      </div>
    </section>
  );
}

function Coffee() {
  return (
    <div className="flex flex-col items-center" aria-hidden="true">
      <div className="relative h-[52px] w-[64px]">
        <span className="mn-steam absolute left-[22px] top-0 block h-[14px] w-[3px] rounded-full bg-mute" />
        <span className="mn-steam mn-steam-2 absolute left-[31px] top-0 block h-[14px] w-[3px] rounded-full bg-mute" />
        <span className="mn-steam mn-steam-3 absolute left-[40px] top-0 block h-[14px] w-[3px] rounded-full bg-mute" />
        <div className="absolute bottom-[10px] left-[14px] h-[22px] w-[36px] rounded-b-[10px] rounded-t-[2px] border-2 border-ink bg-paper-raised" />
        <div className="absolute bottom-[16px] left-[50px] h-[12px] w-[10px] rounded-r-[6px] border-2 border-l-0 border-ink" />
        <div className="absolute bottom-[4px] left-[10px] h-[2px] w-[44px] bg-ink" />
      </div>
      <p className="mt-1 text-center text-[12px] leading-[1.7] text-mute">
        その間、Museで他のタスクを回したり、コーヒーを飲むなどして、のんびりお待ちください。
      </p>
    </div>
  );
}

function BootLog({ status, firstRun }: { status: Status; firstRun: boolean }) {
  const logRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [status.log]);
  return (
    <div className="px-4 py-4">
      {firstRun && (
        <div className="mb-4">
          <h2 className="font-serif text-[20px] font-bold">ニュースを準備しています</h2>
          <p className="mt-2 text-[13px] leading-[1.8]">
            表示に十分な記事が揃うまで、収集・翻訳・本文の先行取得を行っています。終わると自動で一覧が表示されます。
          </p>
          <p className="mt-2 text-[13px] font-bold leading-[1.8]">
            初回の収集は、全タブ分の記事・翻訳・本文まで手厚く揃えるため、数分かかることがあります。
          </p>
        </div>
      )}
      <div
        ref={logRef}
        className="max-h-[300px] overflow-y-auto border border-line bg-paper-raised px-3 py-2"
        aria-label="収集ログ"
      >
        <p className="font-mono text-[10px] tracking-widest text-mute">BOOT LOG</p>
        {status.log.length === 0 ? (
          <p className="mt-1 font-mono text-[11px] text-mute">
            収集を開始しています<span className="mn-blink">…</span>
          </p>
        ) : (
          status.log.map((line, i) => (
            <p key={i} className="mt-1 font-mono text-[11px] leading-[1.6]">
              [{line.time}] {line.msg}
            </p>
          ))
        )}
        {status.running && <p className="mt-1 font-mono text-[11px] text-mute">処理中<span className="mn-blink">…</span></p>}
      </div>
      {firstRun && (
        <div className="mt-5 space-y-5">
          <Coffee />
          <CommercialNotice />
        </div>
      )}
    </div>
  );
}

// ---------- article list ----------

function ArticleRow({ article, onOpen }: { article: ArticleSummary; onOpen: (id: number) => void }) {
  return (
    <button
      type="button"
      onClick={() => onOpen(article.id)}
      aria-label={article.title}
      data-article-id={article.id}
      className="block w-full border-b border-line px-4 py-3 text-left"
    >
      <div className="flex gap-3">
        <div className="min-w-0 flex-1">
          <p className="font-serif font-bold leading-[1.45]" style={{ fontSize: "var(--mn-title-size)" }}>
            {article.title}
          </p>
          {article.lead && (
            <p className="mt-1 leading-[1.6] text-mute" style={{ fontSize: "var(--mn-lead-size)" }}>
              {formatLead(article.lead)}
            </p>
          )}
          <p className="mt-1.5 font-mono text-[10px] text-mute">
            {article.source} ・ {rowTime(article.publishedAt)}
          </p>
        </div>
        {article.imageUrl && (
          <figure className="w-[84px] shrink-0">
            <img
              src={article.imageUrl}
              alt=""
              className="h-[63px] w-[84px] rounded-[2px] object-cover"
              loading="lazy"
            />
            <figcaption className="mt-0.5 text-right text-[9px] text-mute">{article.source}</figcaption>
          </figure>
        )}
      </div>
    </button>
  );
}

// ---------- article sheet (with swipe-back) ----------

function ArticleSheet({
  articleId,
  onBack,
}: {
  articleId: number;
  onBack: () => void;
}) {
  const queryClient = useQueryClient();
  const story = useQuery({
    queryKey: ["story", articleId],
    queryFn: () => api.getStory({ articleId }),
  });
  const [bodySettled, setBodySettled] = useState(false);
  const bodyFetch = useMutation({
    mutationFn: () => api.fetchStoryBody({ articleId }),
    onSuccess: (data) => {
      if (data) queryClient.setQueryData(["story", articleId], data);
    },
    onError: () => {
      // Body fetch is best-effort background work; the stored story stays.
    },
    onSettled: () => setBodySettled(true),
  });
  const retryBody = () => {
    setBodySettled(false);
    bodyFetch.mutate();
  };
  const fetchedForRef = useRef<number | null>(null);
  useEffect(() => {
    if (fetchedForRef.current !== articleId) {
      fetchedForRef.current = articleId;
      bodyFetch.mutate();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [articleId]);

  // Swipe-back gesture (specs/04): dead zone 10px, horizontal lock when
  // |dx| > |dy| * 1.4, release past 56px goes back, drag capped at 340px.
  const sheetRef = useRef<HTMLDivElement>(null);
  const backRef = useRef(onBack);
  backRef.current = onBack;
  useEffect(() => {
    const el = sheetRef.current;
    if (!el) return;
    let g: { x0: number; y0: number; mode: "none" | "h" | "v"; dx: number } | null = null;
    const start = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!t) return;
      g = { x0: t.clientX, y0: t.clientY, mode: "none", dx: 0 };
    };
    const move = (e: TouchEvent) => {
      const t = e.touches[0];
      if (!g || !t) return;
      const dx = t.clientX - g.x0;
      const dy = t.clientY - g.y0;
      if (g.mode === "none") {
        if (Math.hypot(dx, dy) < 10) return;
        g.mode = dx > 0 && Math.abs(dx) > Math.abs(dy) * 1.4 ? "h" : "v";
      }
      if (g.mode === "h") {
        e.preventDefault();
        g.dx = Math.max(0, Math.min(dx, 340));
        el.style.transition = "none";
        el.style.transform = `translateX(${g.dx}px)`;
      }
    };
    const end = () => {
      if (!g) return;
      const shouldBack = g.mode === "h" && g.dx > 56;
      g = null;
      el.style.transition = "transform 200ms ease";
      if (shouldBack) {
        backRef.current();
      } else {
        el.style.transform = "translateX(0px)";
      }
    };
    el.addEventListener("touchstart", start, { passive: true });
    el.addEventListener("touchmove", move, { passive: false });
    el.addEventListener("touchend", end);
    el.addEventListener("touchcancel", end);
    return () => {
      el.removeEventListener("touchstart", start);
      el.removeEventListener("touchmove", move);
      el.removeEventListener("touchend", end);
      el.removeEventListener("touchcancel", end);
    };
  }, [articleId]);

  const data: Story | null | undefined = story.data;
  return (
    <div
      ref={sheetRef}
      className="absolute inset-0 z-20 flex flex-col bg-paper"
      style={{ boxShadow: "-8px 0 20px rgba(0, 0, 0, 0.22)" }}
      role="dialog"
      aria-label="記事"
    >
      {/* The sheet has its own in-flow header bar: the back button lives
          here, never floating over the article, so the headline and the
          meta line are always fully visible below it. */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-paper px-3 py-2">
        <button
          type="button"
          onClick={onBack}
          aria-label="一覧に戻る"
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-line bg-paper-raised"
        >
          <ChevronLeft className="h-5 w-5" />
        </button>
        {data ? (
          <a
            href={data.url}
            target="_blank"
            rel="noreferrer"
            className="flex min-h-10 shrink-0 items-center gap-1 px-1 text-[12.5px] underline underline-offset-4"
          >
            原文で読む <ExternalLink className="h-3.5 w-3.5" />
          </a>
        ) : (
          <span />
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-10 pt-4">
        {story.isPending && <p className="text-[13px] text-mute">読み込んでいます…</p>}
        {story.isError && <p className="text-[13px]">記事を読み込めませんでした。</p>}
        {data === null && <p className="text-[13px]">記事が見つかりません。</p>}
        {data && (
          <article>
            <h1 className="font-serif font-bold leading-[1.5]" style={{ fontSize: "var(--mn-headline-size)" }}>
              {data.title}
            </h1>
            <p className="mt-2 font-mono text-[11px] text-mute">
              {data.source} ・ {data.publishedJst}
            </p>
            <p className="mt-1 text-[11px] text-mute">← 右へスワイプでも一覧に戻れます</p>

            {data.heroImageUrl && (
              <figure className="mt-4">
                <img src={data.heroImageUrl} alt="" className="max-h-[300px] w-full rounded-[2px] object-cover" />
                <figcaption className="mt-1 text-right text-[10px] text-mute">{data.source}</figcaption>
              </figure>
            )}

            <div className="mt-4">
              {data.lang === "en" ? (
                <>
                  {data.lead && <p className="leading-[1.9]" style={{ fontSize: "var(--mn-body-size)" }}>{data.lead}</p>}
                  <p className="mt-4 border border-line bg-paper-raised px-3 py-2 text-[12.5px] leading-[1.7]">
                    この記事は英語で配信されています。本文は原文でご覧ください。
                  </p>
                </>
              ) : data.paragraphs.length > 0 ? (
                <>
                  {data.paragraphs.map((p, i) => (
                    <div key={i}>
                      <p className="mb-4 leading-[1.9]" style={{ fontSize: "var(--mn-body-size)" }}>{p}</p>
                      {i === 1 &&
                        data.images.map((img, j) => (
                          <figure key={j} className="mb-4">
                            {/* Body images keep their natural size, capped by
                                the column width and a max height: a small
                                thumbnail must not be stretched across the
                                whole column (Lifehacker promo thumbs were
                                rendered huge), and a tall photo must not
                                dominate the article. */}
                            <img
                              src={img.url}
                              alt=""
                              className="mx-auto block h-auto max-h-[360px] w-auto max-w-full rounded-[2px] object-contain"
                              loading="lazy"
                            />
                            <figcaption className="mt-1 text-right text-[10px] text-mute">{img.credit}</figcaption>
                          </figure>
                        ))}
                    </div>
                  ))}
                  {data.paragraphs.length <= 2 &&
                    data.images.map((img, j) => (
                      <figure key={j} className="mb-4">
                        <img
                          src={img.url}
                          alt=""
                          className="mx-auto block h-auto max-h-[360px] w-auto max-w-full rounded-[2px] object-contain"
                          loading="lazy"
                        />
                        <figcaption className="mt-1 text-right text-[10px] text-mute">{img.credit}</figcaption>
                      </figure>
                    ))}
                  {data.bodyStatus === "partial" && (
                    <p className="mt-2 border border-line bg-paper-raised px-3 py-2 text-[12.5px] leading-[1.7]">
                      この記事は有料記事のため、公開部分のみを表示しています
                    </p>
                  )}
                </>
              ) : data.isGoogleNews ? (
                <>
                  {data.lead && <p className="leading-[1.9]" style={{ fontSize: "var(--mn-body-size)" }}>{data.lead}</p>}
                  <p className="mt-4 border border-line bg-paper-raised px-3 py-2 text-[12.5px] leading-[1.7]">
                    この記事はGoogle News経由で収録しているため、本文は原文でご覧ください。
                  </p>
                </>
              ) : (
                <>
                  {data.lead && <p className="leading-[1.9]" style={{ fontSize: "var(--mn-body-size)" }}>{data.lead}</p>}
                  {bodyFetch.isPending || !bodySettled ? (
                    <p className="mt-4 text-[12.5px] leading-[1.7] text-mute">
                      本文を取得しています<span className="mn-blink">…</span>
                    </p>
                  ) : (
                    <>
                      <p className="mt-4 text-[12.5px] leading-[1.7] text-mute">
                        本文を取得できませんでした。原文でご覧ください。
                      </p>
                      <button
                        type="button"
                        onClick={retryBody}
                        className="mt-2 min-h-9 border border-line bg-paper-raised px-3 py-1.5 text-[12.5px]"
                      >
                        本文の取得を再試行
                      </button>
                    </>
                  )}
                </>
              )}
            </div>
          </article>
        )}
      </div>
    </div>
  );
}

// ---------- settings ----------

const FEED_CHANNEL_OPTIONS = [
  { v: "it", label: "IT・AI" },
  { v: "major", label: "総合" },
  { v: "econ", label: "経済" },
  { v: "science", label: "科学" },
  { v: "ent", label: "エンタメ" },
  { v: "sport", label: "スポーツ" },
  { v: "global", label: "国際" },
] as const;
type FeedChannel = (typeof FEED_CHANNEL_OPTIONS)[number]["v"];

const GENRE_LABELS: Record<string, string> = {
  major: "総合",
  domestic: "国内",
  it: "IT・AI",
  econ: "経済",
  science: "科学",
  global: "国際",
  ent: "エンタメ",
  sport: "スポーツ",
  hot: "話題",
  search: "検索",
};

function feedChannelLabel(v: string): string {
  return GENRE_LABELS[v] ?? FEED_CHANNEL_OPTIONS.find((o) => o.v === v)?.label ?? v;
}

function FeedSourcesSection() {
  const queryClient = useQueryClient();
  const sourcesQuery = useQuery({ queryKey: ["feed-sources"], queryFn: () => api.listFeedSources({}) });
  const [confirmingKey, setConfirmingKey] = useState<string | null>(null);
  const genres = sourcesQuery.data?.genres ?? [];

  const removeMutation = useMutation({
    mutationFn: async (vars: { customId: number | null; feedIds: string[] }) =>
      vars.customId != null
        ? await api.removeCustomFeed({ id: vars.customId })
        : await api.removeFeedSource({ feedIds: vars.feedIds }),
    onSuccess: () => {
      setConfirmingKey(null);
      void queryClient.invalidateQueries({ queryKey: ["feed-sources"] });
      void queryClient.invalidateQueries({ queryKey: ["custom-feeds"] });
      void queryClient.invalidateQueries({ queryKey: ["you"] });
      void queryClient.invalidateQueries({ queryKey: ["briefing"] });
    },
    onError: () => {
      // Failure surfaces via the default notice.
    },
  });

  return (
    <section aria-label="ソース元一覧">
      <h2 className="font-serif text-[16px] font-bold">ソース元一覧</h2>
      <p className="mt-1 text-[12.5px] leading-[1.7] text-mute">
        ジャンル別の収集元です。下の「カスタムRSSフィード」で追加したフィードは、選んだカテゴリの欄に「追加」と表示されます。各ソース元の「削除」から個別に外せます。削除すると収集を停止し、収集済みの記事も表示されなくなります。
      </p>
      {sourcesQuery.isPending ? (
        <p className="mt-2 text-[13px] text-mute">読み込んでいます…</p>
      ) : (
        <div className="mt-2 space-y-4">
          {genres.map((g) => (
            <div key={g.channel}>
              <h3 className="text-[13px] font-bold">{feedChannelLabel(g.channel)}</h3>
              <ul className="mt-1 border-t border-line">
                {g.sources.map((s) => {
                  const rowKey = `${g.channel}|${s.custom ? `c${s.customId}` : "b"}|${s.name}`;
                  const confirming = confirmingKey === rowKey;
                  return (
                    <li key={rowKey} className="border-b border-line py-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="min-w-0 text-[13px] leading-[1.5]">{s.name}</span>
                        <span className="flex shrink-0 items-center gap-2">
                          <span className="font-mono text-[10.5px] text-mute">
                            {s.custom ? "追加" : s.count > 1 ? `フィード${s.count}件` : ""}
                            {s.lang === "en" ? " ・ 英語" : ""}
                          </span>
                          {!confirming && (
                            <button
                              type="button"
                              aria-label={`${s.name}をソース元から削除`}
                              onClick={() => setConfirmingKey(rowKey)}
                              className="flex min-h-9 items-center gap-1 border border-line bg-paper-raised px-2.5 py-1.5 text-[12px]"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              削除
                            </button>
                          )}
                        </span>
                      </div>
                      {confirming && (
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          <span className="text-[12px] font-bold">
                            「{s.name}」を削除しますか？収集を停止し、収集済みの記事も表示されなくなります。
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              removeMutation.mutate({ customId: s.customId, feedIds: s.feedIds })
                            }
                            disabled={removeMutation.isPending}
                            className="min-h-9 bg-inverse px-3 py-1.5 text-[12px] font-bold text-inverse-ink"
                          >
                            {removeMutation.isPending ? "削除中…" : "削除する"}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmingKey(null)}
                            className="min-h-9 border border-line px-3 py-1.5 text-[12px]"
                          >
                            やめる
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function CustomFeedsSection() {
  const queryClient = useQueryClient();
  const feedsQuery = useQuery({ queryKey: ["custom-feeds"], queryFn: () => api.listCustomFeeds({}) });
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [channel, setChannel] = useState<FeedChannel>("it");
  const [lang, setLang] = useState<"ja" | "en">("ja");
  const [formError, setFormError] = useState<string | null>(null);
  const [addedNote, setAddedNote] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<number | null>(null);

  const refreshMutation = useMutation({
    mutationFn: async () => await api.refreshNews({}),
    onError: () => {
      // Collection state is judged by the progress record, not this call.
    },
  });

  const addMutation = useMutation({
    mutationFn: async () =>
      await api.addCustomFeed({
        url: url.trim(),
        name: name.trim() ? name.trim() : undefined,
        channel,
        lang,
      }),
    onSuccess: (data) => {
      setUrl("");
      setName("");
      setFormError(null);
      setAddedNote(`「${data.feed.name}」を追加しました。収集を開始します。`);
      void queryClient.invalidateQueries({ queryKey: ["custom-feeds"] });
      void queryClient.invalidateQueries({ queryKey: ["feed-sources"] });
      void queryClient.invalidateQueries({ queryKey: ["you"] });
      refreshMutation.mutate();
    },
    onError: (e) => {
      setAddedNote(null);
      setFormError(e instanceof Error ? e.message : "追加できませんでした");
    },
  });

  const removeMutation = useMutation({
    mutationFn: async (id: number) => await api.removeCustomFeed({ id }),
    onSuccess: () => {
      setConfirmingId(null);
      void queryClient.invalidateQueries({ queryKey: ["custom-feeds"] });
      void queryClient.invalidateQueries({ queryKey: ["feed-sources"] });
      void queryClient.invalidateQueries({ queryKey: ["you"] });
    },
    onError: () => {
      // Failure surfaces via the default notice.
    },
  });

  const submit = () => {
    if (!url.trim()) {
      setFormError("フィードのURLを入力してください");
      return;
    }
    setFormError(null);
    addMutation.mutate();
  };

  const feeds = feedsQuery.data?.feeds ?? [];
  return (
    <section aria-label="カスタムRSSフィード">
      <h2 className="font-serif text-[16px] font-bold">カスタムRSSフィード</h2>
      <p className="mt-1 text-[12.5px] leading-[1.7] text-mute">
        RSS/AtomフィードのURLを登録すると、標準のフィードと一緒に毎回収集します。サイトのトップページのURLでも、そのページがフィードを案内していれば自動で検出します。
      </p>

      {feedsQuery.isPending ? (
        <p className="mt-2 text-[13px] text-mute">読み込んでいます…</p>
      ) : feeds.length === 0 ? (
        <p className="mt-2 text-[13px] text-mute">追加したフィードはまだありません</p>
      ) : (
        <ul className="mt-2 border-t border-line">
          {feeds.map((f) => (
            <li key={f.id} className="border-b border-line py-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[13.5px] font-bold leading-[1.5]">{f.name}</p>
                  <p className="truncate font-mono text-[10.5px] text-mute">{f.url}</p>
                  <p className="mt-0.5 text-[11px] text-mute">
                    {feedChannelLabel(f.channel)} ・ {f.lang === "en" ? "英語" : "日本語"}
                  </p>
                </div>
                {confirmingId !== f.id && (
                  <button
                    type="button"
                    aria-label={`${f.name}を削除`}
                    onClick={() => setConfirmingId(f.id)}
                    className="flex min-h-9 shrink-0 items-center gap-1 border border-line bg-paper-raised px-2.5 py-1.5 text-[12px]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    削除
                  </button>
                )}
              </div>
              {confirmingId === f.id && (
                <div className="mt-2 flex items-center gap-2">
                  <span className="text-[12px] font-bold">このフィードを削除しますか？</span>
                  <button
                    type="button"
                    onClick={() => removeMutation.mutate(f.id)}
                    disabled={removeMutation.isPending}
                    className="min-h-9 bg-inverse px-3 py-1.5 text-[12px] font-bold text-inverse-ink"
                  >
                    {removeMutation.isPending ? "削除中…" : "削除する"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmingId(null)}
                    className="min-h-9 border border-line px-3 py-1.5 text-[12px]"
                  >
                    やめる
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <div className="mt-4 space-y-2">
        <label className="block text-[13px]">
          <span className="mb-1 block font-bold">フィードまたはサイトのURL</span>
          <input
            {...FIELDS.addCustomFeed.url}
            type="url"
            inputMode="url"
            placeholder="https://example.jp/feed"
            aria-label="フィードまたはサイトのURL"
            className="min-h-9 w-full border border-line bg-paper-raised px-2 py-2 text-[14px]"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </label>
        <label className="block text-[13px]">
          <span className="mb-1 block font-bold">表示名（任意）</span>
          <input
            {...FIELDS.addCustomFeed.name}
            type="text"
            placeholder="空欄ならフィードのタイトルを使います"
            aria-label="表示名（任意）"
            className="min-h-9 w-full border border-line bg-paper-raised px-2 py-2 text-[14px]"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <div className="flex gap-2">
          <label className="block flex-1 text-[13px]">
            <span className="mb-1 block font-bold">主なカテゴリ</span>
            <select
              aria-label="主なカテゴリ"
              className="min-h-9 w-full border border-line bg-paper-raised px-2 py-2 text-[14px]"
              value={channel}
              onChange={(e) => setChannel(e.target.value as FeedChannel)}
            >
              {FEED_CHANNEL_OPTIONS.map((o) => (
                <option key={o.v} value={o.v}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block flex-1 text-[13px]">
            <span className="mb-1 block font-bold">言語</span>
            <select
              aria-label="言語"
              className="min-h-9 w-full border border-line bg-paper-raised px-2 py-2 text-[14px]"
              value={lang}
              onChange={(e) => setLang(e.target.value as "ja" | "en")}
            >
              <option value="ja">日本語</option>
              <option value="en">英語</option>
            </select>
          </label>
        </div>
        {formError && <p className="text-[12.5px] font-bold text-red-700">{formError}</p>}
        {addedNote && <p className="text-[12.5px]">{addedNote}</p>}
        <button
          type="button"
          onClick={submit}
          disabled={addMutation.isPending}
          className="min-h-9 bg-inverse px-4 py-2 text-[13px] font-bold text-inverse-ink disabled:opacity-50"
        >
          {addMutation.isPending ? "確認中…" : "フィードを追加"}
        </button>
        <p className="text-[12px] leading-[1.7] text-mute">
          削除しても、収集済みの記事は通常の24時間ルールで消えるまで残ります。
        </p>
      </div>
    </section>
  );
}

function SettingsView({
  mode,
  setMode,
  fontSize,
  setFontSize,
}: {
  mode: ThemeMode;
  setMode: (m: ThemeMode) => void;
  fontSize: FontSize;
  setFontSize: (f: FontSize) => void;
}) {
  const queryClient = useQueryClient();
  const you = useQuery({ queryKey: ["you"], queryFn: () => api.getYou({}) });
  const [confirmingReset, setConfirmingReset] = useState(false);
  const [intervalError, setIntervalError] = useState<string | null>(null);

  const intervalMutation = useMutation({
    mutationFn: (hours: number) => api.setRefreshInterval({ hours }),
    onSuccess: () => {
      setIntervalError(null);
      void queryClient.invalidateQueries({ queryKey: ["you"] });
      void queryClient.invalidateQueries({ queryKey: ["refresh-status"] });
    },
    onError: (e) => setIntervalError(e instanceof Error ? e.message : "保存できませんでした"),
  });

  const resetMutation = useMutation({
    mutationFn: () => api.resetNews({}),
    onSuccess: () => {
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith("mn-scroll-")) localStorage.removeItem(key);
      }
      setConfirmingReset(false);
      void queryClient.invalidateQueries();
    },
    onError: () => {
      // Failure surfaces via the default notice; keep the confirm state.
    },
  });

  const info: YouInfo | undefined = you.data;
  return (
    <div className="mx-auto w-full max-w-[720px] space-y-6 px-4 py-5">
      <section aria-label="表示モード">
        <h2 className="font-serif text-[16px] font-bold">表示モード</h2>
        <div className="mt-2 flex border border-line" role="radiogroup" aria-label="表示モード">
          {(
            [
              { v: "system", label: "システム" },
              { v: "light", label: "ライト" },
              { v: "dark", label: "ダーク" },
            ] as { v: ThemeMode; label: string }[]
          ).map((opt) => (
            <button
              key={opt.v}
              type="button"
              role="radio"
              aria-checked={mode === opt.v}
              onClick={() => setMode(opt.v)}
              className={`min-h-9 flex-1 px-3 py-2 text-[13px] ${
                mode === opt.v ? "bg-inverse font-bold text-inverse-ink" : "bg-paper-raised"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </section>

      <section aria-label="文字サイズ">
        <h2 className="font-serif text-[16px] font-bold">文字サイズ</h2>
        <p className="mt-1 text-[12.5px] leading-[1.7] text-mute">
          一覧の見出し・リード文と、記事の見出し・本文の大きさが変わります。設定はこの端末に保存され、次回開いたときも維持されます。
        </p>
        <div className="mt-2 flex border border-line" role="radiogroup" aria-label="文字サイズ">
          {(
            [
              { v: "small", label: "小" },
              { v: "standard", label: "標準" },
              { v: "large", label: "大" },
              { v: "xlarge", label: "特大" },
            ] as { v: FontSize; label: string }[]
          ).map((opt) => (
            <button
              key={opt.v}
              type="button"
              role="radio"
              aria-checked={fontSize === opt.v}
              onClick={() => setFontSize(opt.v)}
              className={`min-h-9 flex-1 px-3 py-2 text-[13px] ${
                fontSize === opt.v ? "bg-inverse font-bold text-inverse-ink" : "bg-paper-raised"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
        <div className="mt-3 border border-line bg-paper-raised px-4 py-3" aria-label="文字サイズのプレビュー">
          <p className="font-mono text-[10px] tracking-widest text-mute">プレビュー</p>
          <p className="mt-2 font-serif font-bold leading-[1.45]" style={{ fontSize: "var(--mn-title-size)" }}>
            見出しのサンプルです。選択中の文字サイズで表示しています
          </p>
          <p className="mt-1 leading-[1.6] text-mute" style={{ fontSize: "var(--mn-lead-size)" }}>
            これはリード文のサンプルです。一覧では各記事の冒頭がこの大きさで表示されます。
          </p>
          <p className="mt-3 leading-[1.9]" style={{ fontSize: "var(--mn-body-size)" }}>
            これは記事本文のサンプルです。記事を開いたとき、本文はこの大きさで表示されます。読みやすい大きさを選んでください。
          </p>
        </div>
      </section>

      <CommercialNotice />

      <section aria-label="収集間隔">
        <h2 className="font-serif text-[16px] font-bold">収集間隔</h2>
        <label className="mt-2 block text-[13px]">
          <span className="sr-only">収集間隔（時間）</span>
          <select
            aria-label="収集間隔（時間）"
            className="min-h-9 w-full border border-line bg-paper-raised px-2 py-2 text-[14px]"
            value={info?.intervalHours ?? 1}
            disabled={!info || intervalMutation.isPending}
            onChange={(e) => intervalMutation.mutate(parseInt(e.target.value, 10))}
          >
            {INTERVALS.map((h) => (
              <option key={h} value={h}>
                {h}時間
              </option>
            ))}
          </select>
        </label>
        {intervalError && <p className="mt-1 text-[12px] text-red-700">{intervalError}</p>}
        <p className="mt-1 text-[12px] leading-[1.7] text-mute">
          定時収集は毎時実行され、ここで設定した間隔を過ぎている場合のみ収集します。
        </p>
      </section>

      <section aria-label="配信と収録">
        <h2 className="font-serif text-[16px] font-bold">配信と収録</h2>
        {you.isPending && <p className="mt-2 text-[13px] text-mute">読み込んでいます…</p>}
        {info && (
          <dl className="mt-2 border-t border-line text-[13px]">
            <div className="flex justify-between border-b border-line py-2">
              <dt className="text-mute">最終更新</dt>
              <dd className="font-mono text-[12px]">{info.lastUpdatedJst ?? "未収集"}</dd>
            </div>
            <div className="flex justify-between border-b border-line py-2">
              <dt className="text-mute">収録中の記事数</dt>
              <dd>{info.poolCount}件</dd>
            </div>
            <div className="flex justify-between border-b border-line py-2">
              <dt className="text-mute">本文（全文）</dt>
              <dd>{info.bodyFull}件</dd>
            </div>
            <div className="flex justify-between border-b border-line py-2">
              <dt className="text-mute">本文（一部・有料）</dt>
              <dd>{info.bodyPartial}件</dd>
            </div>
            <div className="flex justify-between border-b border-line py-2">
              <dt className="text-mute">本文（リードのみ）</dt>
              <dd>{info.bodyLead}件</dd>
            </div>
            <div className="flex justify-between border-b border-line py-2">
              <dt className="text-mute">原文をアプリ内で表示できる記事数</dt>
              <dd>{info.inAppReadable}件</dd>
            </div>
            <div className="flex justify-between border-b border-line py-2">
              <dt className="text-mute">除外した広告・PR の累計</dt>
              <dd>{info.adsExcludedTotal}件</dd>
            </div>
            <div className="flex justify-between border-b border-line py-2">
              <dt className="text-mute">広告表示</dt>
              <dd>広告表示なし</dd>
            </div>
            <div className="flex justify-between border-b border-line py-2">
              <dt className="text-mute">収集フィード（標準）</dt>
              <dd>{info.builtinFeedCount}件</dd>
            </div>
            <div className="flex justify-between border-b border-line py-2">
              <dt className="text-mute">収集フィード（追加分）</dt>
              <dd>{info.customFeedCount}件</dd>
            </div>
          </dl>
        )}
        {info && info.skipHistory.length > 0 && (
          <div className="mt-3">
            <h3 className="text-[13px] font-bold">定時収集のスキップ履歴</h3>
            <ul className="mt-1 space-y-1 font-mono text-[11px] leading-[1.6] text-mute">
              {info.skipHistory.slice(0, 10).map((s, i) => (
                <li key={i}>
                  {s.skippedAtJst} ・ 間隔 {s.intervalHours}時間 ・ 前回完了 {s.lastCompletedAtJst} ・ {s.reason}
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <FeedSourcesSection />

      <CustomFeedsSection />

      <section aria-label="リセット">
        <h2 className="font-serif text-[16px] font-bold">リセット</h2>
        <p className="mt-1 text-[12.5px] leading-[1.7] text-mute">
          収集済みの全ニュースデータ（記事・本文・画像・収集ログと統計）を消去します。収集間隔・表示モード・文字サイズ・カスタムフィード・削除したソース元の設定は保持されます。読んでいた位置の記録は消去されます。
        </p>
        {!confirmingReset ? (
          <button
            type="button"
            onClick={() => setConfirmingReset(true)}
            className="mt-2 min-h-9 border border-line bg-paper-raised px-4 py-2 text-[13px]"
          >
            ニュースデータをリセット
          </button>
        ) : (
          <div className="mt-2 border border-line bg-paper-raised px-3 py-3">
            <p className="text-[13px] font-bold">本当にリセットしますか？</p>
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                onClick={() => resetMutation.mutate()}
                disabled={resetMutation.isPending}
                className="min-h-9 bg-inverse px-4 py-2 text-[13px] font-bold text-inverse-ink"
              >
                {resetMutation.isPending ? "消去中…" : "リセットを実行"}
              </button>
              <button
                type="button"
                onClick={() => setConfirmingReset(false)}
                className="min-h-9 border border-line px-4 py-2 text-[13px]"
              >
                やめる
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

// ---------- root ----------

type Watch = { baseline: string | null; startedAt: number; manual: boolean };

export function App() {
  const queryClient = useQueryClient();
  const [view, setView] = useState<View>({ name: "list" });
  const [openArticleId, setOpenArticleId] = useState<number | null>(null);
  const [mode, setModeState] = useState<ThemeMode>(() => {
    const saved = localStorage.getItem("mn-theme-mode");
    return saved === "light" || saved === "dark" || saved === "system" ? saved : "system";
  });
  const setMode = (m: ThemeMode) => {
    setModeState(m);
    localStorage.setItem("mn-theme-mode", m);
  };
  const [fontSize, setFontSizeState] = useState<FontSize>(() => {
    const saved = localStorage.getItem("mn-font-size");
    return saved === "small" || saved === "large" || saved === "xlarge" || saved === "standard"
      ? saved
      : "standard";
  });
  const setFontSize = (f: FontSize) => {
    setFontSizeState(f);
    localStorage.setItem("mn-font-size", f);
  };
  // Keep the shell container's background (SDK var --bg on :root, used
  // for .hatch-space-root and the page background) in sync with the
  // effective display mode, so any area the shell paints outside the
  // app root matches the app's paper color instead of the SDK default
  // navy. Runs on mount, on mode change, and on OS scheme change while
  // in "system" mode.
  useEffect(() => {
    const apply = () => {
      const dark =
        mode === "dark" ||
        (mode === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
      document.documentElement.style.setProperty("--bg", dark ? "#16130e" : "#faf7f0");
      document.documentElement.style.setProperty("--text", dark ? "#ece7db" : "#1a1712");
    };
    apply();
    if (mode !== "system") return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [mode]);
  const [watch, setWatch] = useState<Watch | null>(null);
  const [notice, setNotice] = useState<{ kind: "success" | "failure"; text: string } | null>(null);
  const watchRef = useRef<Watch | null>(null);
  watchRef.current = watch;
  const retriesRef = useRef(0);
  const bootFiredRef = useRef(false);
  const lastDeadlineRef = useRef<string | null>(null);
  const prevUpdatedRef = useRef<string | null>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const scrollSaveTickRef = useRef(false);
  // Time-slot jump bar: article id -> slot key (for highlighting the
  // hour currently at the top of the viewport) and the active slot.
  const articleSlotRef = useRef<Map<number, string>>(new Map());
  const activeSlotRef = useRef<string | null>(null);
  const [activeSlotKey, setActiveSlotKey] = useState<string | null>(null);
  // Monotonic token for time-slot jumps: a jump re-asserts its landing
  // position over the next two frames, and any newer scroll command
  // (another jump, or a manual refresh returning to the top) bumps the
  // token so a stale correction never fires.
  const jumpSeqRef = useRef(0);
  // Restore runs once per entry into the list view (initial mount, and
  // again after returning from Settings, whose view replaces the list
  // element). It must NOT re-run on every briefing refetch — polling /
  // auto-redisplay updates the list in place and the live scroll
  // position already reflects where the user is.
  const scrollRestoredRef = useRef(false);
  // Set when a manual refresh starts: pressing 更新 returns the
  // scroll start position to the newest article immediately — the
  // button handler clears the saved position and scrolls to the top
  // at press time, restore stays suppressed for that cycle, and the
  // watch-conclusion success path re-applies scrollTop = 0 when the
  // new articles land.
  const suppressScrollRestoreRef = useRef(false);

  const status = useQuery({
    queryKey: ["refresh-status"],
    queryFn: () => api.getRefreshStatus({}),
    refetchInterval: (q) => (q.state.data?.running || watchRef.current ? 1500 : 60_000),
  });
  const statusData = status.data;

  // Single-screen app (user direction, 2026-12-06): no tab switching —
  // the list is always the Top merged timeline of the whole pool.
  const briefing = useQuery({
    queryKey: ["briefing", "top"],
    queryFn: () => api.getBriefing({ channel: "top" }),
    enabled: view.name === "list",
  });

  const refreshMutation = useMutation({
    mutationFn: (args: { focusChannel?: string; scheduled?: boolean; extendedBodyPass?: boolean }) =>
      api.refreshNews(args),
    onError: () => {
      // A failed client call is not a failed collection: the final state
      // in the progress record decides (specs/02, specs/04).
    },
  });
  const refreshMutateRef = useRef(refreshMutation.mutate);
  refreshMutateRef.current = refreshMutation.mutate;

  const triggerRefresh = useCallback(
    (args: { focusChannel?: string }, manual: boolean) => {
      if (manual) suppressScrollRestoreRef.current = true;
      setWatch({ baseline: statusData?.finishedAt ?? null, startedAt: Date.now(), manual });
      refreshMutateRef.current(args);
    },
    [statusData?.finishedAt],
  );

  // Initial collection on an empty store (first run / after reset).
  useEffect(() => {
    if (!statusData) return;
    if (statusData.lastUpdatedAt == null && statusData.finishedAt == null && !statusData.running && !watchRef.current && !bootFiredRef.current) {
      bootFiredRef.current = true;
      triggerRefresh({}, false);
    }
  }, [statusData, triggerRefresh]);

  // Catch-up auto collection: fire once per elapsed deadline.
  useEffect(() => {
    if (!statusData || statusData.running || watchRef.current) return;
    if (!statusData.finishedAt) return;
    const finishedMs = Date.parse(statusData.finishedAt);
    const deadline = finishedMs + statusData.intervalHours * 3600_000;
    if (Date.now() > deadline && lastDeadlineRef.current !== String(deadline)) {
      lastDeadlineRef.current = String(deadline);
      triggerRefresh({}, false);
    }
  }, [statusData, triggerRefresh]);

  // Auto-redisplay: a newer last-updated time replaces the list in place.
  useEffect(() => {
    const cur = statusData?.lastUpdatedAt ?? null;
    if (prevUpdatedRef.current != null && cur != null && cur !== prevUpdatedRef.current) {
      void queryClient.invalidateQueries({ queryKey: ["briefing"] });
      void queryClient.invalidateQueries({ queryKey: ["you"] });
    }
    if (cur != null) prevUpdatedRef.current = cur;
  }, [statusData?.lastUpdatedAt, queryClient]);

  // Watch conclusion: judge only by the server-side final state.
  useEffect(() => {
    if (!watch || !statusData) return;
    if (statusData.running) return;
    if (statusData.finishedAt && statusData.finishedAt !== watch.baseline && statusData.finalState) {
      const succeeded = statusData.finalState === "success";
      setWatch(null);
      if (succeeded) {
        retriesRef.current = 0;
        void queryClient.invalidateQueries({ queryKey: ["briefing"] });
        void queryClient.invalidateQueries({ queryKey: ["you"] });
        if (watch.manual) {
          setNotice({ kind: "success", text: "更新しました" });
          // Manual refresh keeps its existing behavior: land at the
          // top once the new articles arrive. Clear the saved reading
          // position and mark restore as done so the restore effect
          // does not pull the list back down when the refetch lands.
          try {
            localStorage.removeItem(SCROLL_ANCHOR_KEY);
            localStorage.removeItem("mn-scroll-top");
          } catch {
            /* ignore */
          }
          scrollRestoredRef.current = true;
          suppressScrollRestoreRef.current = false;
          jumpSeqRef.current += 1;
          const el = scrollerRef.current;
          if (el) el.scrollTop = 0;
        }
      } else {
        if (retriesRef.current < 5) {
          retriesRef.current += 1;
          const retryWatch: Watch = { baseline: statusData.finishedAt, startedAt: Date.now(), manual: watch.manual };
          const timer = setTimeout(() => {
            setWatch(retryWatch);
            refreshMutateRef.current({});
          }, 3000);
          return () => clearTimeout(timer);
        }
        retriesRef.current = 0;
        suppressScrollRestoreRef.current = false;
        setNotice({ kind: "failure", text: "更新に失敗しました。しばらくしてからもう一度お試しください。" });
      }
      return;
    }
    // The run never started: allow a 30s grace period before failing.
    if (!refreshMutation.isPending && Date.now() - watch.startedAt > 30_000) {
      setWatch(null);
      suppressScrollRestoreRef.current = false;
      setNotice({ kind: "failure", text: "更新を開始できませんでした。しばらくしてからもう一度お試しください。" });
    }
  }, [watch, statusData, refreshMutation.isPending, queryClient]);

  // Refetch status immediately when the app becomes visible again.
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === "visible") {
        void queryClient.refetchQueries({ queryKey: ["refresh-status"] });
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [queryClient]);

  // Success notice auto-dismiss.
  useEffect(() => {
    if (notice?.kind !== "success") return;
    const t = setTimeout(() => setNotice(null), 4000);
    return () => clearTimeout(t);
  }, [notice]);

  // Scroll position of the single timeline (terminal-side storage).
  // Saves the anchor article (first row whose bottom is still below
  // the viewport top) plus its offset from the viewport top, with
  // scrollTop as fallback. Synchronous so pagehide / visibilitychange
  // handlers can use it when no further frame will run.
  const saveScrollNow = useCallback(() => {
    const el = scrollerRef.current;
    if (!el || view.name !== "list") return;
    try {
      const scrollerRect = el.getBoundingClientRect();
      let anchor: SavedScroll = { articleId: null, offset: 0, scrollTop: el.scrollTop };
      const rows = el.querySelectorAll<HTMLElement>("[data-article-id]");
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (!row) continue;
        const rect = row.getBoundingClientRect();
        if (rect.bottom > scrollerRect.top + 1) {
          const id = Number(row.dataset.articleId);
          anchor = {
            articleId: Number.isFinite(id) ? id : null,
            offset: rect.top - scrollerRect.top,
            scrollTop: el.scrollTop,
          };
          break;
        }
      }
      localStorage.setItem(SCROLL_ANCHOR_KEY, JSON.stringify(anchor));
      localStorage.setItem("mn-scroll-top", String(el.scrollTop));
      // Keep the time-slot bar's highlight on the hour of the article
      // at the top of the viewport ("__top__" when at the very top).
      const slotKey =
        el.scrollTop <= 1
          ? "__top__"
          : anchor.articleId != null
            ? (articleSlotRef.current.get(anchor.articleId) ?? null)
            : null;
      if (slotKey !== activeSlotRef.current) {
        activeSlotRef.current = slotKey;
        setActiveSlotKey(slotKey);
      }
    } catch {
      /* storage unavailable */
    }
  }, [view.name]);
  const saveScrollNowRef = useRef(saveScrollNow);
  saveScrollNowRef.current = saveScrollNow;

  const saveScroll = useCallback(() => {
    if (scrollSaveTickRef.current) return;
    scrollSaveTickRef.current = true;
    requestAnimationFrame(() => {
      scrollSaveTickRef.current = false;
      saveScrollNowRef.current();
    });
  }, []);

  // Leaving the space (or the OS discarding the webview) must not lose
  // the position between the last scroll event and the exit: save
  // synchronously on pagehide and when the page becomes hidden.
  useEffect(() => {
    const onPageHide = () => saveScrollNowRef.current();
    const onVis = () => {
      if (document.visibilityState === "hidden") saveScrollNowRef.current();
    };
    window.addEventListener("pagehide", onPageHide);
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, []);

  // Entering Settings unmounts the list element; coming back creates a
  // fresh one at scrollTop 0, so restore must run again on return.
  useEffect(() => {
    if (view.name === "settings") {
      scrollRestoredRef.current = false;
    }
  }, [view.name]);

  const collecting = (statusData?.running ?? false) || watch != null;
  const latestLog = statusData?.log[statusData.log.length - 1];
  const neverUpdated = statusData != null && statusData.lastUpdatedAt == null;
  const showBoot =
    view.name === "list" &&
    (neverUpdated || ((briefing.data?.articles.length ?? 0) === 0 && collecting && statusData != null));
  const openArticle = (id: number) => {
    saveScrollNow();
    setOpenArticleId(id);
  };

  // Restore the saved reading position once per entry into the list
  // view, and only after the briefing has loaded and the rows are
  // rendered — restoring earlier would be overwritten by the initial
  // render at scrollTop 0. The article sheet is an overlay above the
  // still-mounted list, so closing it needs no restore: the list never
  // lost its position. If the anchor article has aged out of the 24h
  // pool, fall back to the saved scrollTop clamped to the list height.
  const briefingArticles = briefing.data?.articles;

  // Time-slot jump bar data: hour buckets of the current pool, plus
  // the id -> slot map used for the highlight. Rebuilt whenever the
  // briefing changes; the bar itself renders only in the list view.
  const timeSlots = useMemo(
    () => (briefingArticles ? buildTimeSlots(briefingArticles) : []),
    [briefingArticles],
  );
  useEffect(() => {
    if (!briefingArticles) return;
    const map = new Map<number, string>();
    for (const a of briefingArticles) map.set(a.id, slotKeyOf(a.publishedAt));
    articleSlotRef.current = map;
  }, [briefingArticles]);

  // Jump so the slot's newest article sits at the top of the viewport
  // (same anchor math as the scroll restore). The resulting scroll
  // event saves it as the reading position, like any manual scroll.
  // The landing is re-asserted over the next two frames with fresh
  // measurements (user report, 2026-12-06: on the iPhone the target
  // article's headline ended up clipped at the top of the list, as if
  // the scroll had overshot by ~20px — a late reflow, a viewport
  // resize, or scroll momentum settling after the tap can shift the
  // first measurement; re-measuring once layout settles lands the row
  // exactly at the top). A newer scroll command cancels the pending
  // correction via jumpSeqRef.
  const jumpToSlot = useCallback((slot: TimeSlot) => {
    const el = scrollerRef.current;
    if (!el) return;
    const seq = ++jumpSeqRef.current;
    const apply = () => {
      const target = el.querySelector<HTMLElement>(`[data-article-id="${slot.articleId}"]`);
      if (!target) return;
      const scrollerRect = el.getBoundingClientRect();
      const rect = target.getBoundingClientRect();
      el.scrollTop = Math.max(0, el.scrollTop + (rect.top - scrollerRect.top));
    };
    apply();
    activeSlotRef.current = slot.key;
    setActiveSlotKey(slot.key);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (jumpSeqRef.current === seq && scrollerRef.current === el) apply();
      });
    });
  }, []);
  const jumpToTop = useCallback(() => {
    jumpSeqRef.current += 1;
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollTop = 0;
    activeSlotRef.current = "__top__";
    setActiveSlotKey("__top__");
  }, []);

  useEffect(() => {
    if (view.name !== "list" || showBoot) return;
    if (scrollRestoredRef.current || suppressScrollRestoreRef.current) return;
    if (!briefingArticles || briefingArticles.length === 0) return;
    const saved = readSavedScroll();
    if (!saved || saved.scrollTop <= 0) {
      scrollRestoredRef.current = true;
      return;
    }
    let cancelled = false;
    // Two frames: the first lets the freshly rendered rows lay out,
    // the second applies the position against final row heights.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (cancelled) return;
        const el = scrollerRef.current;
        if (!el) return;
        scrollRestoredRef.current = true;
        const anchorEl =
          saved.articleId != null
            ? el.querySelector<HTMLElement>(`[data-article-id="${saved.articleId}"]`)
            : null;
        if (anchorEl) {
          const scrollerRect = el.getBoundingClientRect();
          const rect = anchorEl.getBoundingClientRect();
          const target = el.scrollTop + (rect.top - scrollerRect.top) - saved.offset;
          el.scrollTop = Math.max(0, target);
        } else {
          const max = Math.max(0, el.scrollHeight - el.clientHeight);
          el.scrollTop = Math.min(saved.scrollTop, max);
        }
      });
    });
    return () => {
      cancelled = true;
    };
  }, [view.name, showBoot, briefingArticles]);

  return (
    <div className="theme-root flex h-full flex-col bg-paper text-ink" data-mode={mode} data-font={fontSize}>
      <header className="shrink-0 border-b border-line bg-paper pt-safe">
        <div className="flex items-center gap-2 px-3 py-1.5">
          <h1 className="shrink-0 font-serif text-[1.3rem] font-bold leading-none">Muse News</h1>
          <div className="min-w-0 flex-1 truncate text-right font-mono text-[10px] text-mute" aria-live="polite">
            {collecting
              ? (latestLog ? `${latestLog.msg}` : "更新中…")
              : statusData?.lastUpdatedHm
                ? `更新 ${statusData.lastUpdatedHm}`
                : ""}
          </div>
          {view.name === "list" ? (
            <>
              <button
                type="button"
                aria-label="ニュースを更新"
                disabled={collecting}
                onClick={() => {
                  retriesRef.current = 0;
                  // Pressing 更新 returns the scroll start position to
                  // the newest article immediately (user request,
                  // 2026-12-06): do not wait for the collection to
                  // finish. Clear the saved reading position and jump
                  // to the top now, so leaving the space mid-refresh
                  // cannot restore the old position on the next open.
                  // The watch-conclusion success path still re-applies
                  // scrollTop = 0 when the new articles land.
                  try {
                    localStorage.removeItem(SCROLL_ANCHOR_KEY);
                    localStorage.removeItem("mn-scroll-top");
                  } catch {
                    /* ignore */
                  }
                  scrollRestoredRef.current = true;
                  jumpSeqRef.current += 1;
                  const el = scrollerRef.current;
                  if (el) el.scrollTop = 0;
                  triggerRefresh({}, true);
                }}
                className="flex h-[2.15rem] shrink-0 items-center gap-1 border border-line bg-paper-raised px-3 text-[13px] disabled:opacity-50"
              >
                <RefreshCw className={`h-4 w-4 ${collecting ? "animate-spin" : ""}`} />
                更新
              </button>
              <button
                type="button"
                aria-label="設定"
                onClick={() => {
                  saveScrollNow();
                  setOpenArticleId(null);
                  setView({ name: "settings" });
                }}
                className="flex h-[2.15rem] shrink-0 items-center gap-1 border border-line bg-paper-raised px-3 text-[13px]"
              >
                <SettingsIcon className="h-4 w-4" />
                設定
              </button>
            </>
          ) : (
            <button
              type="button"
              aria-label="ニュースに戻る"
              onClick={() => setView({ name: "list" })}
              className="flex h-[2.15rem] shrink-0 items-center gap-1 border border-line bg-paper-raised px-3 text-[13px]"
            >
              <ChevronLeft className="h-4 w-4" />
              戻る
            </button>
          )}
        </div>
      </header>

      {notice && (
        <div
          role="status"
          className={`flex shrink-0 items-center justify-between gap-2 border-b border-line px-4 py-1.5 text-[12.5px] ${
            notice.kind === "failure" ? "bg-paper-raised font-bold" : "bg-paper-raised"
          }`}
        >
          <span>{notice.text}</span>
          <button type="button" aria-label="通知を閉じる" onClick={() => setNotice(null)} className="p-1">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      <div className="relative min-h-0 flex-1">
        {view.name === "settings" ? (
          <main className="h-full overflow-y-auto">
            <SettingsView mode={mode} setMode={setMode} fontSize={fontSize} setFontSize={setFontSize} />
          </main>
        ) : (
          <main ref={scrollerRef} onScroll={saveScroll} className="h-full overflow-y-auto">
            {status.isPending || (briefing.isPending && !showBoot) ? (
              <p className="px-4 py-8 text-center text-[13px] text-mute">読み込んでいます…</p>
            ) : showBoot && statusData ? (
              <BootLog status={statusData} firstRun={neverUpdated} />
            ) : (
              <div className="mx-auto w-full max-w-[820px] pb-[max(1.25rem,env(safe-area-inset-bottom))]">
                <div className="flex items-center justify-between gap-2 px-4 pb-1 pt-3">
                  <h2 className="font-serif text-[16px] font-bold">トップのニュース</h2>
                  <span className="font-mono text-[10px] text-mute">
                    {briefing.data ? `${briefing.data.articles.length}件` : ""}
                    {statusData?.lastUpdatedHm ? ` ・ 更新 ${statusData.lastUpdatedHm}` : ""}
                  </span>
                </div>
                {briefing.data && briefing.data.articles.length === 0 ? (
                  <p className="px-4 py-10 text-center text-[13px] text-mute">記事はまだありません</p>
                ) : (
                  briefing.data?.articles.map((a) => <ArticleRow key={a.id} article={a} onOpen={openArticle} />)
                )}
              </div>
            )}
          </main>
        )}

        {openArticleId != null && view.name === "list" && (
          <ArticleSheet articleId={openArticleId} onBack={() => setOpenArticleId(null)} />
        )}
      </div>

      {view.name === "list" && openArticleId == null && !showBoot && timeSlots.length > 0 && (
        <nav aria-label="時間帯ジャンプ" className="shrink-0 border-t border-line bg-paper pb-safe">
          <div className="flex gap-1.5 overflow-x-auto px-3 py-2">
            <button
              type="button"
              aria-label="最新の記事へ移動"
              aria-pressed={activeSlotKey === "__top__"}
              onClick={jumpToTop}
              className={slotChipClass(activeSlotKey === "__top__")}
            >
              最新
            </button>
            {timeSlots.map((slot) => (
              <button
                key={slot.key}
                type="button"
                aria-label={`${slot.label}台の最新記事へ移動（${slot.count}件）`}
                aria-pressed={activeSlotKey === slot.key}
                onClick={() => jumpToSlot(slot)}
                className={slotChipClass(activeSlotKey === slot.key)}
              >
                {slot.label}
                <span className="ml-1 font-mono text-[10px] opacity-70">{slot.count}件</span>
              </button>
            ))}
          </div>
        </nav>
      )}
    </div>
  );
}
