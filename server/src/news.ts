// Muse News core: feed definitions, feed parsing, rule-based topic
// classification, event clustering, and article-body extraction.
// Classification is rule-based only and no translation is performed,
// per the user's explicit decision (see DATA-PLAN.md).

export const TABS = [
"top",
"domestic",
"politics",
"economy",
"it",
"global",
"science",
"entertainment",
"sports",
] as const;
export type TabId = (typeof TABS)[number];

export const TAB_LABELS: Record<TabId, string> = {
top: "トップ",
domestic: "国内",
politics: "政治",
economy: "経済",
it: "IT・AI",
global: "国際",
science: "科学",
entertainment: "エンタメ",
sports: "スポーツ",
};

export type FeedDef = {
id: string;
name: string;
url: string;
// Channel = what the feed primarily supplies material for. Final tab
// assignment is by topic classification, not by channel.
channel: string;
lang: "ja" | "en";
googleNews?: boolean;
};

// Adopted feeds: specs/02 appendix (24 feeds, values as of 2026-12-03,
// reachability re-verified 2026-12-06). NHK and paywall-majority feeds
// are excluded per spec.
export const FEEDS: FeedDef[] = [
// Yahoo!ニュース (8 topic/category feeds + sorae via Yahoo) and 朝日新聞
// were removed 2026-12-06 at the user's decision ("ソースから外していい").
// Their feedIds / source names are also filtered in tabIncludes
// (actions.ts) so existing pool rows stop showing immediately and age
// out under the 24h rule. See REMOVED_FEED_IDS / REMOVED_SOURCES there.
{ id: "sankei-flash", name: "産経新聞", url: "https://assets.wor.jp/rss/rdf/sankei/flash.rdf", channel: "major", lang: "ja"},
{ id: "yomiuri-latest", name: "読売新聞", url: "https://assets.wor.jp/rss/rdf/yomiuri/latestnews.rdf", channel: "major", lang: "ja"},
{ id: "hatena-hot", name: "はてなブックマーク", url: "https://b.hatena.ne.jp/hotentry.rss", channel: "hot", lang: "ja"},
// Google News feeds (gn-top / gn-ai / gn-politics / gn-scitech) were
// removed 2026-12-06 at the user's decision ("Google Newsならびに、
// それをもとにしたサイトは外して"): Google News is an aggregator that
// re-distributes other outlets' articles, and the user asked for it —
// and anything based on it — to be excluded. Their feedIds / source
// name are filtered in tabIncludes / getBriefing (actions.ts,
// REMOVED_FEED_IDS / REMOVED_SOURCES) so existing pool rows stop
// showing immediately, the refresh pipeline physically deletes
// isGoogleNews rows, and addCustomFeed refuses news.google.com URLs
// so Google News cannot be re-added as a custom feed either.
{ id: "itmedia-bursts", name: "ITmedia", url: "https://rss.itmedia.co.jp/rss/2.0/news_bursts.xml", channel: "it", lang: "ja"},
{ id: "gizmodo-atom", name: "ギズモード・ジャパン", url: "https://www.gizmodo.jp/feed/atom.xml", channel: "it", lang: "ja"},
// Overseas (non-Japanese) media feeds — BBC News ×4 and The Guardian —
// were removed 2026-12-06 at the user's decision; translation is not
// implemented, so English-language sources are no longer collected.
// Existing English articles are also filtered out of the timeline (see
// tabIncludes in actions.ts) and age out under the 24h rule.
// Added 2026-12-06 at the user's request (16 sites named; Gizmodo was
// already adopted above). Each feed URL was taken from the site's own
// <link rel="alternate"> declaration or its official feed path and
// verified live on 2026-12-06 (HTTP 200 with same-day items).
// Not adopted: BCN+R (https://www.bcnretail.com/rss/ answers 200 with an
// empty body from this network), Mac Fan (no public feed found),
// Ledge.ai (no live feed; the former admin.ledge.ai/feed/ is unreachable).
{ id: "rbbtoday", name: "RBB TODAY", url: "https://www.rbbtoday.com/rss20/index.rdf", channel: "ent", lang: "ja"},
{ id: "iphone-mania", name: "iPhone Mania", url: "https://iphone-mania.jp/feed/", channel: "it", lang: "ja"},
{ id: "lifehacker-jp", name: "ライフハッカー・ジャパン", url: "https://www.lifehacker.jp/feed/index.xml", channel: "it", lang: "ja"},
{ id: "impress-watch", name: "Impress Watch", url: "https://www.watch.impress.co.jp/data/rss/1.0/ipw/feed.rdf", channel: "it", lang: "ja"},
{ id: "getnews", name: "ガジェット通信", url: "https://getnews.jp/feed", channel: "ent", lang: "ja"},
{ id: "gigazine", name: "GIGAZINE", url: "https://gigazine.net/news/rss_2.0/", channel: "it", lang: "ja"},
{ id: "ascii-jp", name: "ASCII.jp", url: "https://ascii.jp/rss.xml", channel: "it", lang: "ja"},
{ id: "goodspress", name: "GoodsPress", url: "https://www.goodspress.jp/feed/", channel: "ent", lang: "ja"},
{ id: "scan-netsecurity", name: "ScanNetSecurity", url: "https://scan.netsecurity.ne.jp/rss20/index.rdf", channel: "it", lang: "ja"},
{ id: "techreview-jp", name: "MITテクノロジーレビュー", url: "https://www.technologyreview.jp/feed/", channel: "science", lang: "ja"},
{ id: "gorime", name: "ゴリミー", url: "https://gori.me/feed", channel: "it", lang: "ja"},
{ id: "phileweb-gadget", name: "Gadget Gate", url: "https://gadget.phileweb.com/feed/", channel: "it", lang: "ja"},
// Added 2026-12-06 at the user's explicit request, overriding the
// specs/02 rejection of paywall-majority feeds for this outlet only.
// Only the free public RSS feeds listed on Mainichi's own RSS page
// (https://mainichi.jp/rss/) are used — no account credentials are
// involved. Verified live 2026-12-06 with this app's user agent:
// all three return HTTP 200 (RSS 1.0/RDF, title + link + dc:date,
// 20 headline items each, no description — same shape as the Yahoo
// topics feeds; leads are filled from the article page as usual, and
// paywalled articles surface as partial bodies). Note: mainichi.jp
// answers 403 to a plain desktop "Mozilla/5.0" UA; the iPhone Safari
// UA used by fetchText is accepted.
{ id: "mainichi-flash", name: "毎日新聞", url: "https://mainichi.jp/rss/etc/mainichi-flash.rss", channel: "major", lang: "ja"},
{ id: "mainichi-sports", name: "毎日新聞", url: "https://mainichi.jp/rss/etc/mainichi-sports.rss", channel: "sport", lang: "ja"},
{ id: "mainichi-enta", name: "毎日新聞", url: "https://mainichi.jp/rss/etc/mainichi-enta.rss", channel: "ent", lang: "ja"},
// Added 2026-12-06 at the user's request: entertainment/芸能 outlets for
// the entertainment tab, and sports outlets for the new sports tab.
// Every URL below was verified live on 2026-12-06 (HTTP 200, parseable
// items/entries, newest item same-day unless noted). Feed URLs come from
// each site's own RSS index page or feed declaration.
// Not adopted (verified 2026-12-06): ナタリー (natalie.mu answers 405
// with an AWS WAF captcha challenge from this network), オリコン
// (oricon.co.jp answers 403/429), スポニチ・サンスポ・デイリースポーツ・
// スポーツ報知 (no working public feed found at their official paths).
{ id: "nikkan-ent", name: "日刊スポーツ", url: "https://www.nikkansports.com/entertainment/atom.xml", channel: "ent", lang: "ja"},
{ id: "modelpress-ent", name: "モデルプレス", url: "https://feed.mdpr.jp/rss/export/mdpr-entertainment.xml", channel: "ent", lang: "ja"},
{ id: "josei-jishin", name: "女性自身", url: "https://jisin.jp/feed", channel: "ent", lang: "ja"},
{ id: "cinra", name: "CINRA", url: "https://www.cinra.net/feed", channel: "ent", lang: "ja"},
{ id: "qetic", name: "Qetic", url: "https://qetic.jp/feed", channel: "ent", lang: "ja"},
{ id: "nikkan-sports", name: "日刊スポーツ", url: "https://www.nikkansports.com/sports/atom.xml", channel: "sport", lang: "ja"},
{ id: "nikkan-baseball", name: "日刊スポーツ", url: "https://www.nikkansports.com/baseball/atom.xml", channel: "sport", lang: "ja"},
{ id: "nikkan-soccer", name: "日刊スポーツ", url: "https://www.nikkansports.com/soccer/atom.xml", channel: "sport", lang: "ja"},
{ id: "soccer-king", name: "サッカーキング", url: "https://www.soccer-king.jp/feed", channel: "sport", lang: "ja"},
{ id: "full-count", name: "Full-Count", url: "https://full-count.jp/feed", channel: "sport", lang: "ja"},
{ id: "the-answer", name: "THE ANSWER", url: "https://the-ans.jp/feed", channel: "sport", lang: "ja"},
// Added 2026-12-06 at the user's request (20 sites named). Five were
// already adopted above and are not duplicated: RBB TODAY, Impress
// Watch, ScanNetSecurity, ゴリミー, Gadget Gate (Phile Web). The 13 below
// were each verified live on 2026-12-06 (HTTP 200, parseable items,
// newest item same-day) using the feed URL the site itself declares
// (<link rel="alternate">, its header RSS link, or its /feed path).
// Notes: AFPBB's feed host refuses HTTPS from this network (empty
// reply) but serves the same feed over HTTP, so the http:// URL is
// stored as-is. JBpress answers 404 to the app's mobile UA and 200 to
// a desktop UA, which is why fetchText now has a desktop-UA fallback.
// Not adopted: Web UOMO (webuomo.jp — no feed declared on the site and
// /feed, /rss, /feed/, /list/feed/rss etc. all answer 404 HTML);
// Merkmal (merkmal-biz.jp/feed is a real RSS feed, but the site's bot
// wall intermittently answers with a "One moment, please..." challenge
// page instead — 3 of 6 test fetches — so it cannot be collected
// reliably, same call as ナタリー in the entertainment batch).
{ id: "afpbb", name: "AFPBB News", url: "http://feeds.afpbb.com/rss/afpbb/afpbbnews", channel: "global", lang: "ja"},
{ id: "inside-games", name: "インサイド", url: "https://www.inside-games.jp/rss20/index.rdf", channel: "ent", lang: "ja"},
{ id: "mynavi-news", name: "マイナビニュース", url: "https://news.mynavi.jp/rss/index", channel: "it", lang: "ja"},
{ id: "jbpress", name: "JBpress", url: "https://jbpress.ismedia.jp/list/feed/rss", channel: "econ", lang: "ja"},
{ id: "president-online", name: "PRESIDENT Online", url: "https://president.jp/list/rss", channel: "econ", lang: "ja"},
{ id: "zaikei", name: "財経新聞", url: "https://www.zaikei.co.jp/rss/main.xml", channel: "econ", lang: "ja"},
{ id: "monomax", name: "MonoMax", url: "https://monomax.jp/feed/", channel: "ent", lang: "ja"},
{ id: "ubergizmo-jp", name: "Ubergizmo JAPAN", url: "https://jp.ubergizmo.com/feed/", channel: "it", lang: "ja"},
{ id: "huffpost-jp", name: "ハフポスト日本版", url: "https://www.huffingtonpost.jp/feeds/index.xml", channel: "major", lang: "ja"},
{ id: "dxmagazine", name: "DXマガジン", url: "https://dxmagazine.jp/feed/", channel: "it", lang: "ja"},
{ id: "dempa-times", name: "電波タイムズ", url: "https://www.dempa-times.co.jp/feed", channel: "it", lang: "ja"},
{ id: "internetcom", name: "インターネットコム", url: "https://internetcom.jp/news/feed.rss", channel: "it", lang: "ja"},
{ id: "mensnonno", name: "MEN'S NON-NO", url: "https://www.mensnonno.jp/feed", channel: "ent", lang: "ja"},
];

export const HOUR_MS = 3600_000;
export const FRESH_INGEST_MS = 24 * HOUR_MS;
export const EXPIRE_MS = 24 * HOUR_MS;

// ---------- time formatting (JST fixed) ----------

const hmsFmt = new Intl.DateTimeFormat("ja-JP", {
timeZone: "Asia/Tokyo",
hour: "2-digit",
minute: "2-digit",
second: "2-digit",
hour12: false,
});
const hmFmt = new Intl.DateTimeFormat("ja-JP", {
timeZone: "Asia/Tokyo",
hour: "2-digit",
minute: "2-digit",
hour12: false,
});
const fullFmt = new Intl.DateTimeFormat("ja-JP", {
timeZone: "Asia/Tokyo",
year: "numeric",
month: "numeric",
day: "numeric",
hour: "2-digit",
minute: "2-digit",
hour12: false,
});
export const fmtHMS = (ms: number) => hmsFmt.format(new Date(ms));
export const fmtHM = (ms: number) => hmFmt.format(new Date(ms));
export const fmtFull = (ms: number) => fullFmt.format(new Date(ms));

// ---------- text helpers ----------

export function decodeEntities(s: string): string {
return s
.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
.replace(/&lt;/g, "<")
.replace(/&gt;/g, ">")
.replace(/&quot;/g, '"')
.replace(/&apos;/g, "'")
.replace(/&#x([0-9a-fA-F]+);/g, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
.replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(parseInt(d, 10)))
.replace(/&amp;/g, "&");
}

export function stripTags(s: string): string {
return decodeEntities(s.replace(/<[^>]*>/g, " "))
.replace(/\s+/g, " ")
.trim();
}

function tagText(block: string, tag: string): string | null {
const m = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "i"));
return m?.[1]!= null? decodeEntities(m[1]).trim(): null;
}

// ---------- URL normalization (dedupe key) ----------

const TRACKING_PARAMS = new Set(["fbclid", "gclid", "at_medium", "at_campaign", "ref", "ref_src"]);
export function normalizeUrlKey(raw: string): string {
try {
const u = new URL(raw);
u.protocol = "https:";
u.hash = "";
for (const key of [...u.searchParams.keys()]) {
if (key.startsWith("utm_") || TRACKING_PARAMS.has(key)) u.searchParams.delete(key);
if (key === "source" && (u.hostname.includes("yahoo") || u.hostname.includes("google"))) {
u.searchParams.delete(key);
}
}
let path = u.pathname;
if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
const qs = u.searchParams.toString();
return `${u.hostname}${path}${qs? `?${qs}`: ""}`;
} catch {
return raw.trim();
}
}

// ---------- feed parsing (RSS 2.0 / RDF 1.0 / Atom, tolerant) ----------

export type RawItem = {
title: string;
link: string;
publishedAt: number | null;
lead: string;
source: string | null;
imageUrl: string | null;
contentHtml: string | null;
};

export function parseFeed(xml: string, feed: FeedDef): RawItem[] {
const items: RawItem[] = [];
const isAtom = /<feed[\s>]/.test(xml) &&!/<rss[\s>]/.test(xml);
const blockRe = isAtom? /<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/g: /<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/g;
let m: RegExpExecArray | null;
while ((m = blockRe.exec(xml))!== null) {
const block = m[1]?? "";
const title = stripTags(tagText(block, "title")?? "");
if (!title) continue;
let link = "";
if (isAtom) {
const alt = block.match(/<link[^>]*rel="alternate"[^>]*href="([^"]+)"/i)?? block.match(/<link[^>]*href="([^"]+)"/i);
link = alt?.[1]? decodeEntities(alt[1]): "";
} else {
link = stripTags(tagText(block, "link")?? "");
}
if (!link) continue;
const dateRaw =
tagText(block, "pubDate")?? tagText(block, "dc:date")?? tagText(block, "published")?? tagText(block, "updated");
let publishedAt: number | null = null;
if (dateRaw) {
const t = Date.parse(decodeEntities(dateRaw));
publishedAt = Number.isFinite(t)? t: null;
}
const descRaw =
tagText(block, "description")?? tagText(block, "summary")?? tagText(block, "content:encoded")?? "";
const contentRaw = tagText(block, "content:encoded")?? (isAtom? tagText(block, "content"): null);
const lead = stripTags(descRaw).slice(0, 600);
const source = tagText(block, "source")? stripTags(tagText(block, "source")?? ""): null;
let imageUrl: string | null = null;
const yahooImg = tagText(block, "image");
if (yahooImg && /^https?:\/\//.test(yahooImg) &&!yahooImg.includes("yjnews_s")) imageUrl = yahooImg;
if (!imageUrl) {
const thumb = block.match(/<media:thumbnail[^>]*url="([^"]+)"/i)?? block.match(/<media:content[^>]*url="([^"]+)"/i);
if (thumb?.[1]) imageUrl = decodeEntities(thumb[1]);
}
if (!imageUrl) {
const enc = block.match(/<enclosure[^>]*url="([^"]+)"[^>]*type="image/i)?? block.match(/<enclosure[^>]*type="image[^>]*url="([^"]+)"/i);
if (enc?.[1]) imageUrl = decodeEntities(enc[1]);
}
if (!imageUrl && contentRaw) {
const img = contentRaw.match(/<img[^>]*src="(https?:[^"]+)"/i);
if (img?.[1]) imageUrl = decodeEntities(img[1]);
}
items.push({
title,
link,
publishedAt,
lead: lead === title? "": lead,
source,
imageUrl,
contentHtml: contentRaw && contentRaw.length > 200? contentRaw: null,
});
void feed;
}
return items;
}

// The feed's own declared title (channel / feed level), used to name a
// user-added feed when the user did not type a name.
export function parseFeedTitle(xml: string): string | null {
// Channel-level <title> appears before the first <item>/<entry>.
const head = xml.split(/<item[\s>]|<entry[\s>]/)[0]?? xml;
const m = head.match(/<title(?:\s[^>]*)?>([\s\S]*?)<\/title>/i);
if (!m?.[1]) return null;
const t = stripTags(m[1]).replace(/\s+/g, " ").trim();
return t? t.slice(0, 80): null;
}

// Feed URLs a web page declares for itself (<link rel="alternate"
// type="application/rss+xml" / atom+xml), resolved against the page URL.
// Used when a user pastes a site URL instead of a feed URL.
export function discoverFeedUrls(html: string, baseUrl: string): string[] {
const out: string[] = [];
const re = /<link[^>]+>/gi;
let m: RegExpExecArray | null;
while ((m = re.exec(html))!== null) {
const tag = m[0];
if (!/rel\s*=\s*["']alternate["']/i.test(tag)) continue;
if (!/type\s*=\s*["']application\/(rss|atom)\+xml["']/i.test(tag)) continue;
const href = tag.match(/href\s*=\s*["']([^"']+)["']/i)?.[1];
if (!href) continue;
try {
const u = new URL(decodeEntities(href), baseUrl).toString();
if (!out.includes(u)) out.push(u);
} catch {
/* skip */
}
if (out.length >= 3) break;
}
return out;
}

// ---------- PR / advertising exclusion ----------

const PR_TITLE_RE = /\[PR\]|\u3010PR\u3011|\(PR\)|\uFF08PR\uFF09|PR\u8A18\u4E8B|\u5E83\u544A\u8A18\u4E8B|\u30B9\u30DD\u30F3\u30B5\u30FC\u30C9|\u30D7\u30ED\u30E2\u30FC\u30B7\u30E7\u30F3/;
const PR_URL_RE = /\/(pr|ad|advertorial|sponsored|promotion)\//i;
const PR_BODY_RE = /\u63D0\u4F9B[:\uFF1A].*(\u682A\u5F0F\u4F1A\u793E|\u5408\u540C\u4F1A\u793E)|\u3010PR\u3011|\[PR\]/;

export function isPrItem(title: string, url: string, lead: string): boolean {
return PR_TITLE_RE.test(title) || PR_URL_RE.test(url) || PR_BODY_RE.test(lead);
}

// ---------- markers (specs/02 representative vocabulary) ----------

export const LIFE_IMPACT = [
"日本", "日銀", "円安", "円高", "為替", "関税", "輸出", "輸入", "物価", "原油",
"ガソリン", "電気料金", "食品", "半導体", "自動車", "観光", "訪日", "台風",
"地震", "津波", "気象庁", "年金", "医療費", "最低賃金", "消費者物価", "国内総生産",
];

const JAPAN_MARKERS = [
"日本", "国内", "東京", "大阪", "政府", "首相", "国会", "日銀", "気象庁",
"警察庁", "自民", "立憲", "円安", "円高", "東証", "日経平均", "都内", "県内",
"市内", "全国", "各地", "列島", "被災", "避難",
];

const FOREIGN_MARKERS = [
"米国", "アメリカ", "米軍", "米大統領", "ホワイトハウス", "中国", "北京", "ロシア",
"モスクワ", "ウクライナ", "韓国", "ソウル", "北朝鮮", "台湾", "英国", "イギリス",
"ロンドン", "フランス", "パリ", "ドイツ", "ベルリン", "EU", "欧州", "NATO",
"国連", "ガザ", "イスラエル", "イラン", "イラク", "シリア", "インド", "豪州",
"オーストラリア", "カナダ", "ブラジル", "メキシコ", "中東", "アフリカ", "ホルムズ",
"南シナ海", "海外", "国外", "世界各国", "外務省発表",
];

const POLITICS_TITLE = [
"政治", "国会", "選挙", "政党", "内閣", "首相", "総理", "大臣", "議員", "自民党",
"立憲民主党", "公明党", "日本維新の会", "国民民主党", "共産党", "れいわ", "社民党",
"与党", "野党", "法案", "予算案", "外交", "防衛", "安全保障", "憲法", "衆院",
"参院", "解散", "内閣支持率", "官房長官", "外相", "防衛相", "財務相", "知事選",
"市長選", "首脳会談", "政権", "閣議", "国政", "地方自治", "条例案",
];
// Lead set deliberately excludes person titles (specs/02).
const POLITICS_LEAD_STRONG = [
"国会", "選挙", "政党", "内閣", "自民党", "立憲民主党", "公明党", "日本維新の会",
"国民民主党", "共産党", "与党", "野党", "法案", "予算案", "衆院", "参院", "解散",
"安全保障", "憲法改正", "内閣支持率", "閣議決定", "国政", "政権",
];

const ECONOMY_MARKERS = [
"経済", "株価", "日経平均", "株式", "為替", "円安", "円高", "金利", "日銀", "物価",
"インフレ", "GDP", "決算", "売上", "営業利益", "純利益", "上場", "東証", "市場",
"貿易", "関税", "輸出", "輸入", "景気", "金融", "銀行", "証券", "不動産", "賃金",
"雇用", "失業", "企業", "産業", "財政", "国債", "投資", "ファンド", "ベンチャー",
"スタートアップ", "M&A", "買収", "増益", "減益", "業績",
];

const IT_MARKERS = [
"AI", "人工知能", "生成AI", "ChatGPT", "OpenAI", "Anthropic", "Google", "Apple",
"Microsoft", "Amazon", "Meta", "NVIDIA", "ソフトウェア", "アプリ", "スマホ",
"iPhone", "Android", "半導体", "サイバー", "セキュリティ", "データセンター",
"ロボット", "自動運転", "テクノロジー", "デジタル", "SNS", "クラウド", "量子コンピュータ",
"プログラミング", "OS", "アップデート", "サービス開始", "新機能", "IT",
];

const SCIENCE_MARKERS = [
"科学", "研究", "論文", "宇宙", "衛星", "ロケット", "JAXA", "NASA", "惑星",
"彗星", "小惑星", "観測", "実験", "新種", "化石", "恐竜", "進化", "遺伝子",
"DNA", "細胞", "ウイルス", "感染症", "気候", "温暖化", "物理", "化学", "生物",
"天文", "探査機", "月面", "火星", "木星", "ブラックホール", "ノーベル賞", "学会",
"研究チーム", "分析で判明", "解明",
];

const ENT_MARKERS = [
"映画", "ドラマ", "アニメ", "漫画", "マンガ", "音楽", "コンサート", "ライブ",
"芸能", "俳優", "女優", "アイドル", "タレント", "声優", "芸人", "お笑い",
"主演", "写真集", "主題歌", "グラビア", "紅白", "テレビ", "番組", "放送",
"興行", "将棋", "囲碁", "ゲーム", "eスポーツ", "舞台", "ミュージカル",
"新曲", "アルバム",
];

// Sports vocabulary, split out of the entertainment set when the sports
// tab was created (2026-12-06): sports items classify as "sports", not
// "entertainment".
const SPORTS_MARKERS = [
"スポーツ", "野球", "プロ野球", "高校野球", "甲子園", "サッカー", "Jリーグ",
"ラグビー", "テニス", "ゴルフ", "バスケットボール", "Bリーグ", "バレーボール",
"Vリーグ", "相撲", "大相撲", "競馬", "競輪", "オリンピック", "五輪",
"パラリンピック", "ワールドカップ", "W杯", "MLB", "大リーグ", "NBA", "NFL",
"選手権", "優勝", "決勝", "準決勝", "リーグ戦", "日本代表", "侍ジャパン",
"投手", "打者", "本塁打", "ホームラン", "マラソン", "駅伝",
"フィギュアスケート", "柔道", "水泳", "陸上", "卓球", "バドミントン",
"F1", "ボクシング", "プロレス", "格闘技", "メダル", "移籍", "ドラフト",
"開幕戦", "プレーオフ", "MVP", "連覇", "天皇杯",
];

function countHits(text: string, markers: string[]): number {
let n = 0;
for (const mk of markers) if (text.includes(mk)) n++;
return n;
}

export function hasLifeImpact(text: string): boolean {
return countHits(text, LIFE_IMPACT) > 0;
}

// Strip a leading 【媒体名】 tag from a lead (datelines with ＝ are kept).
export function cleanLead(s: string): string {
return s.replace(/^【[^】]{1,8}】\s*/, "").replace(/\s+/g, " ").trim();
}

export type Classification = { scope: "domestic" | "global"; category: string};

// Rule-based topic classification (specs/02): topic, not outlet.
// Category by weighted marker score; politics uses the title/lead split sets.
export function classifyArticle(
title: string,
lead: string,
channel: string,
lang: "ja" | "en",
): Classification {
const text = `${title} ${lead}`;
let scope: "domestic" | "global";
if (lang === "en") {
scope = "global";
} else {
const jp = countHits(text, JAPAN_MARKERS);
const fr = countHits(text, FOREIGN_MARKERS);
if (channel === "global" && jp === 0) scope = "global";
else if (fr >= 1 && jp === 0) scope = "global";
else if (fr >= 2 && jp <= 1) scope = "global";
else scope = "domestic";
}

const scores: Record<string, number> = { politics: 0, economy: 0, it: 0, science: 0, entertainment: 0, sports: 0};
const politicsTitleHit = countHits(title, POLITICS_TITLE) > 0;
const politicsLeadHit = channel !== "hot" && countHits(lead, POLITICS_LEAD_STRONG) > 0;
if (politicsTitleHit || politicsLeadHit) {
scores.politics = 3 + countHits(title, POLITICS_TITLE);
}
scores.economy = countHits(title, ECONOMY_MARKERS) * 2 + countHits(lead, ECONOMY_MARKERS);
scores.it = countHits(title, IT_MARKERS) * 2 + countHits(lead, IT_MARKERS);
const sciTitle = title.replace(/文部科学省/g, "文科省");
const sciLead = lead.replace(/文部科学省/g, "文科省");
scores.science = countHits(sciTitle, SCIENCE_MARKERS) * 2 + countHits(sciLead, SCIENCE_MARKERS);
scores.entertainment = countHits(title, ENT_MARKERS) * 2 + countHits(lead, ENT_MARKERS);
scores.sports = countHits(title, SPORTS_MARKERS) * 2 + countHits(lead, SPORTS_MARKERS);

const priority = ["politics", "economy", "it", "science", "sports", "entertainment"];
let category = "general";
let best = 0;
for (const cat of priority) {
const s = scores[cat]?? 0;
if (s > best) {
best = s;
category = cat;
}
}
if (category === "general") {
if (channel === "it") category = "it";
else if (channel === "science") category = "science";
else if (channel === "econ") category = "economy";
else if (channel === "ent") category = "entertainment";
else if (channel === "sport") category = "sports";
}
return { scope, category};
}

// ---------- event clustering (title character 3-grams) ----------

export function titleGrams(title: string): Set<string> {
const norm = title.replace(/[\s　・「」『』\[\]（）()<>＜＞:：/／|｜,、。！!？?\-—ー~～"']/g, "").toLowerCase();
const grams = new Set<string>();
for (let i = 0; i + 3 <= norm.length; i++) grams.add(norm.slice(i, i + 3));
if (grams.size === 0 && norm.length > 0) grams.add(norm);
return grams;
}

export function gramSimilarity(a: Set<string>, b: Set<string>): number {
if (a.size === 0 || b.size === 0) return 0;
let inter = 0;
for (const g of a) if (b.has(g)) inter++;
return inter / (a.size + b.size - inter);
}

// ---------- HTTP ----------

const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
// Some outlets reject the mobile UA outright (JBpress answers 404 to it
// while serving its feed fine to a desktop UA; Mainichi is the mirror
// case and rejects desktop UAs). fetchText therefore tries the mobile UA
// first and falls back to this desktop UA only on failure.
const DESKTOP_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

async function fetchTextWithUa(url: string, ua: string, timeoutMs: number): Promise<string> {
const ctrl = new AbortController();
const timer = setTimeout(() => ctrl.abort(), timeoutMs);
try {
const res = await fetch(url, {
headers: { "User-Agent": ua, Accept: "*/*"},
signal: ctrl.signal,
redirect: "follow",
});
if (!res.ok) throw new Error(`HTTP ${res.status}`);
return await res.text();
} finally {
clearTimeout(timer);
}
}

export async function fetchText(url: string, timeoutMs = 15000): Promise<string> {
try {
return await fetchTextWithUa(url, UA, timeoutMs);
} catch (e) {
return await fetchTextWithUa(url, DESKTOP_UA, timeoutMs).catch(() => {
throw e;
});
}
}

export async function fetchBytes(
url: string,
timeoutMs = 10000,
): Promise<{ bytes: Uint8Array; contentType: string} | null> {
const ctrl = new AbortController();
const timer = setTimeout(() => ctrl.abort(), timeoutMs);
try {
const res = await fetch(url, { headers: { "User-Agent": UA}, signal: ctrl.signal, redirect: "follow"});
if (!res.ok) return null;
const buf = new Uint8Array(await res.arrayBuffer());
if (buf.byteLength === 0 || buf.byteLength > 8_000_000) return null;
return { bytes: buf, contentType: res.headers.get("content-type")?? "image/jpeg"};
} catch {
return null;
} finally {
clearTimeout(timer);
}
}

// ---------- article body extraction ----------

export type ExtractedBody = {
paragraphs: string[];
imageUrls: string[];
ogImage: string | null;
ogDescription: string | null;
paywall: boolean;
};

const PAYWALL_RE = /この記事は有料|有料会員限定|会員限定記事|有料記事です|続きを読むには.*会員|paywall|subscribe to read/i;

// Share of a block's text that sits inside <a> elements. A block whose
// text is (almost) all link text is a link list — related-article
// cards, photo-link cards, ranking widgets — not prose. GIGAZINE's
// mid-article ・関連記事 block is exactly this shape (a <p> of bold
// links, so the single-link check below does not catch it).
function linkTextRatio(inner: string, ptext: string): number {
if (!inner.includes("<a")) return 0;
let linkChars = 0;
const aRe = /<a(?:\s[^>]*)?>([\s\S]*?)<\/a>/gi;
let am: RegExpExecArray | null;
while ((am = aRe.exec(inner))!== null) linkChars += stripTags(am[1]?? "").length;
return ptext.length? linkChars / ptext.length: 0;
}

function collectParagraphs(text: string): string[] {
const paragraphs: string[] = [];
const seen = new Set<string>();
const pRe = /<(p|h2|h3|li)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi;
let pm: RegExpExecArray | null;
while ((pm = pRe.exec(text))!== null) {
const inner = pm[2]?? "";
const ptext = stripTags(inner);
if (ptext.length < 30) continue;
if (/^(関連|おすすめ|あわせて読みたい|シェア|広告|PR[:：]|Copyright|©)/.test(ptext)) continue;
// A block that is nothing but one link is a card / navigation item
// (related-article lists etc.), not body text.
if (ptext.length < 120 && /^<a(?:\s[^>]*)?>[\s\S]*<\/a>$/i.test(inner.trim())) continue;
// Link-dominated blocks are link lists, not prose (see linkTextRatio).
if (linkTextRatio(inner, ptext) >= 0.75) continue;
if (seen.has(ptext)) continue;
seen.add(ptext);
paragraphs.push(ptext.slice(0, 2000));
if (paragraphs.length >= 60) break;
}
return paragraphs;
}

// Bare-text extraction for body containers whose prose is NOT wrapped
// in <p> elements. Modelpress (mdpr.jp) is the case that forced this:
// its pg-articleDetail__body holds the full article as bare text nodes
// separated by <br>, interleaved with <h2> headings, figures and ad
// divs — element-based collection found only the separate lead <p>
// (1 paragraph, 118 chars, verified live 2026-12-06), so Modelpress
// articles were stored "full" with just the lead as their body.
// The region is linearized at <br> and block boundaries; each resulting
// line goes through the same length / link-ratio / card-prefix filters
// as element paragraphs (link spans are marked with \u0001/\u0002
// before tag stripping so the ratio survives).
export function collectTextSegments(regionHtml: string): string[] {
const marked = regionHtml
.replace(/<a(?:\s[^>]*)?>/gi, "\u0001")
.replace(/<\/a>/gi, "\u0002")
.replace(/<br\s*\/?>/gi, "\n")
.replace(/<(h1|h2|h3|h4)(?:\s[^>]*)?>/gi, "\n")
.replace(/<\/(p|div|section|article|main|h1|h2|h3|h4|li|ul|ol|figure|figcaption|blockquote|tr|table)>/gi, "\n");
const text = decodeEntities(marked.replace(/<[^>]*>/g, ""));
const segments: string[] = [];
const seen = new Set<string>();
for (const rawLine of text.split("\n")) {
let linkChars = 0;
let plain = "";
let inLink = false;
for (const ch of rawLine) {
if (ch === "\u0001") { inLink = true; continue; }
if (ch === "\u0002") { inLink = false; continue; }
plain += ch;
if (inLink) linkChars++;
}
const line = plain.replace(/\s+/g, " ").trim();
if (line.length < 30) continue;
if (plain.length && linkChars / plain.length >= 0.75) continue;
if (/^(関連|おすすめ|あわせて読みたい|シェア|広告|PR[:：]|Copyright|©|【写真】)/.test(line)) continue;
if (seen.has(line)) continue;
seen.add(line);
segments.push(line.slice(0, 2000));
if (segments.length >= 60) break;
}
return segments;
}

function segmentChars(text: string): number {
return collectTextSegments(text).reduce((a, p) => a + p.length, 0);
}

function paragraphChars(text: string): number {
return collectParagraphs(text).reduce((a, p) => a + p.length, 0);
}

// The balanced region of the element whose open tag starts at openIndex
// (nesting-aware: inner elements of the same tag do not end it early).
function balancedRegion(work: string, openIndex: number, tag: string): string | null {
const re = new RegExp(`</?${tag}(?:\\s[^>]*)?>`, "gi");
re.lastIndex = openIndex;
let depth = 0;
let m: RegExpExecArray | null;
while ((m = re.exec(work))!== null) {
if (m[0].startsWith("</")) {
depth--;
if (depth === 0) return work.slice(openIndex, re.lastIndex);
} else if (!m[0].endsWith("/>")) {
depth++;
}
}
return null;
}

// Class/id vocabulary that marks an element as an advertisement or a
// promotional widget rather than article content. These blocks sit
// INSIDE the body container, so region picking cannot avoid them; they
// are cut out before extraction. Verified live 2026-12-06:
// - Mediagene "loom" platform (Gizmodo / Lifehacker): an
//   "article-amazon-product" affiliate embed with a PR badge, inserted
//   mid-article — its <li> price-ranking items (unrelated products:
//   1Password, NordVPN, …) were collected as body paragraphs. The same
//   platform's ad slots use "adDisplay" / "bodyAd" / "*AdContainer"
//   classes, and Modelpress uses "c-adDisplay" divs inside its body.
// - GIGAZINE: donation appeals in #donate_large / #donate_footer /
//   #sponsors-comment-wrapper surrounded the real body text.
// - Mediagene "loom" platform (Lifehacker / Gizmodo), v4 additions
//   (verified live 2026-12-06): the "article_pArticle_Premium" blocks
//   are あわせて読みたい promo cards for OTHER articles, inserted at
//   the end of (and inside) the body container. Their titles are
//   <p> elements wrapped in an <a> (the link is OUTSIDE the <p>), so
//   the link-ratio filter in collectParagraphs cannot see them, and
//   their 240x180 thumbnails were collected as body images and then
//   stretched to full column width by the reader. "araklet" is the
//   Amazon affiliate embed (aside form is already removed with all
//   <aside> elements; this covers the div form), and "logly" /
//   "mbskin" are the Logly lift-ad placeholders embedded in the body.
const AD_CONTAINER_RE = /(amazon[-_]?product|ad[-_]?display|bodyad|ad[-_]?container|adcontainer|gpt[-_]?ad|adsense|advert|donat|[-_]ad[-_]|[-_]ads[-_]|\bad[-_]|sponsor|premium|araklet|logly|mbskin)/i;

function stripAdContainers(work: string): string {
const tagRe = /<(div|section|aside|ul|figure)(?:\s[^>]*)?>/gi;
let out = work;
let guard = 0;
let m: RegExpExecArray | null;
while ((m = tagRe.exec(out))!== null && guard < 60) {
if (!AD_CONTAINER_RE.test(m[0])) continue;
const region = balancedRegion(out, m.index, (m[1]?? "").toLowerCase());
if (!region) continue;
out = out.slice(0, m.index) + " " + out.slice(m.index + region.length);
tagRe.lastIndex = m.index;
guard++;
}
return out;
}

// Class/id vocabulary that marks an element as the article-body container.
// The [\w-]*__body alternative covers BEM-style containers such as
// Modelpress's pg-articleDetail__body; candidates still compete on
// text yield below, so a small widget __body cannot win over the real
// body container.
const BODY_CONTAINER_RE = /(article[-_ ]?body|post[-_ ]?content|postcontent|entry[-_ ]?content|post[-_ ]?body|story[-_ ]?body|content[-_ ]?body|article[-_ ]?content|text[-_ ]?body|[\w-]*__body)/i;

// Choose the region of the page the body text is extracted from.
// The previous implementation took the FIRST <article>...</article>
// fragment (non-greedy), which breaks on sites that use <article> for
// related-article cards and keep the real body in a named container —
// e.g. Lifehacker Japan (Mediagene "loom" platform), whose pages carry
// dozens of tiny <article> cards while the body sits in a
// class="... postContent" div; extraction yielded 0 paragraphs and the
// article stayed lead-only forever (verified live 2026-12-06).
// Now every <article>/<main> block and every named body container is
// scored by its paragraph yield, and the best one wins when it holds a
// substantial share of the page's paragraph text; otherwise the whole
// cleaned document is used.
function pickBodyRegion(work: string): { region: string; named: boolean } {
const wholeChars = paragraphChars(work);
type Candidate = { region: string; chars: number; textYield: number };
const named: Candidate[] = [];
const structural: Candidate[] = [];
const tagRe = /<(div|section|main|article)(?:\s[^>]*)?>/gi;
let tm: RegExpExecArray | null;
let scanned = 0;
while ((tm = tagRe.exec(work))!== null && scanned < 80) {
const tag = (tm[1]?? "").toLowerCase();
const isNamed = BODY_CONTAINER_RE.test(tm[0]);
if (tag !== "article" && tag !== "main" && !isNamed) continue;
scanned++;
const region = balancedRegion(work, tm.index, tag);
if (!region) continue;
// textYield counts bare-text segments as well as element paragraphs:
// a container like Modelpress's pg-articleDetail__body holds its
// prose as bare text (no <p>), so element yield alone (~0) would
// never let it win. Structural candidates keep the element-only
// score for the share test below, where bare text from link lists
// outside <main> would otherwise inflate the page total.
const elChars = paragraphChars(region);
const entry: Candidate = {
region,
chars: elChars,
textYield: elChars >= 2000 ? elChars : Math.max(elChars, segmentChars(region)),
};
if (isNamed) named.push(entry);
else structural.push(entry);
}
const largest = (list: Candidate[], by: (c: Candidate) => number) =>
list.reduce<Candidate | null>((acc, c) => (!acc || by(c) > by(acc) ? c : acc), null);
// A container the site itself labels as the article body is the
// strongest signal: trust it once it holds a real body's worth of
// text, even when the rest of the page (related lists, rankings)
// outweighs it — that was the case on Lifehacker article pages,
// where the named container holds ~40% of the page's paragraph text.
const bestNamed = largest(named, (c) => c.textYield);
if (bestNamed && bestNamed.textYield >= 200) return { region: bestNamed.region, named: true };
const bestStructural = largest(structural, (c) => c.chars);
if (bestStructural && bestStructural.chars >= 200 && bestStructural.chars >= wholeChars * 0.5) {
return { region: bestStructural.region, named: false };
}
return { region: work, named: false };
}

function collectImageUrls(text: string, baseUrl: string): string[] {
const imageUrls: string[] = [];
const imgRe = /<img[^>]+src="(https?:[^"]+)"/gi;
let im: RegExpExecArray | null;
while ((im = imgRe.exec(text))!== null) {
const src = decodeEntities(im[1]?? "");
if (/\b(logo|icon|banner|ad[sx]?\b|pixel|spacer|btn|button)\b/i.test(src)) continue;
// Modelpress overlays every body photo with a transparent
// "img_protect" placeholder <img> before the real one.
if (/img_protect/i.test(src)) continue;
// Cropped list thumbnails (an explicit small width AND height in the
// URL query — the loom CDN's w=240&h=180 / w=180&h=120 / w=135&h=135
// card images) are not body photos; collecting one made the reader
// stretch a 240px thumbnail across the whole column.
try {
const u = new URL(src);
const w = Number(u.searchParams.get("w"));
const h = Number(u.searchParams.get("h"));
if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && w <= 260 && h > 0) continue;
} catch {
/* keep unparsable srcs */
}
try {
imageUrls.push(new URL(src, baseUrl).toString());
} catch {
/* skip */
}
if (imageUrls.length >= 8) break;
}
return imageUrls;
}

export function extractBody(html: string, baseUrl: string): ExtractedBody {
const ogImage = html.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/i)?.[1]
?? html.match(/<meta[^>]+content="([^"]+)"[^>]+property="og:image"/i)?.[1]
?? null;
const ogDescription = html.match(/<meta[^>]+property="og:description"[^>]+content="([^"]+)"/i)?.[1]
?? html.match(/<meta[^>]+name="description"[^>]+content="([^"]+)"/i)?.[1]
?? null;
const paywall = PAYWALL_RE.test(html);

const cleaned = html
.replace(/<script[\s\S]*?<\/script>/gi, " ")
.replace(/<style[\s\S]*?<\/style>/gi, " ")
.replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
.replace(/<nav[\s\S]*?<\/nav>/gi, " ")
.replace(/<header[\s\S]*?<\/header>/gi, " ")
.replace(/<footer[\s\S]*?<\/footer>/gi, " ")
.replace(/<aside[\s\S]*?<\/aside>/gi, " ")
.replace(/<form[\s\S]*?<\/form>/gi, " ")
.replace(/<!--[\s\S]*?-->/g, " ");
// Ad / promo widgets embedded inside the body container (affiliate
// product embeds, ad slots, donation appeals) are cut out before
// region picking so they can neither leak into the paragraphs nor
// inflate a region's score.
const work = stripAdContainers(cleaned);

const picked = pickBodyRegion(work);
const region = picked.region;
let paragraphs = collectParagraphs(region);
// When element collection finds almost nothing, the container's prose
// is bare text rather than <p> elements (Modelpress): fall back to
// the segment collector, which splits the region at <br> and block
// boundaries. Sites with real <p> bodies never reach this branch, so
// their extraction is unchanged.
const elChars = paragraphs.reduce((a, p) => a + p.length, 0);
if (elChars < 200) {
const segments = collectTextSegments(region);
const segChars = segments.reduce((a, p) => a + p.length, 0);
if (segChars > elChars) paragraphs = segments;
}
let imageUrls = collectImageUrls(region, baseUrl);
// The whole-document image fallback only applies when no named body
// container won: a site-declared body container is authoritative, and
// scavenging the full page on Mediagene articles collected the
// recommend/ranking card thumbnails that sit outside the body.
if (imageUrls.length === 0 && region !== work && !picked.named) {
imageUrls = collectImageUrls(work, baseUrl);
}

return {
paragraphs,
imageUrls,
ogImage: ogImage? decodeEntities(ogImage): null,
ogDescription: ogDescription? stripTags(ogDescription): null,
paywall,
};
}

// HTML embedded in a feed (e.g. Gizmodo Atom content) -> plain paragraphs.
export function htmlToParagraphs(html: string): string[] {
return collectParagraphs(html);
}

// Continuation pages of a multi-page article (WordPress `<!--nextpage-->`
// posts). ガジェット通信 (getnews.jp, WordPress) splits long articles
// across numbered URLs — the sampled photo report runs to
// https://getnews.jp/archives/3756098/9 — and the first page alone
// ends mid-article with a "2ページ目以降も…" notice, which is exactly
// the truncation the user reported (verified live 2026-12-06). The
// page bar WordPress renders uses class "post-page-numbers" anchors
// whose hrefs are the article URL plus "/<n>"; attachment URLs under
// the same prefix end in a slug, not a bare number, so they are not
// followed. Returns the continuation URLs in page order (at most 9,
// i.e. pages 2..10).
export function findContinuationUrls(html: string, baseUrl: string): string[] {
const base = baseUrl.replace(/\/+$/, "");
const byPage = new Map<number, string>();
const aRe = /<a(?:\s[^>]*)?>/gi;
let m: RegExpExecArray | null;
while ((m = aRe.exec(html)) !== null) {
const tag = m[0];
const isPageLink = /post-page-numbers/.test(tag) || /rel\s*=\s*["']next["']/i.test(tag);
if (!isPageLink) continue;
const href = tag.match(/href="([^"]+)"/i)?.[1];
if (!href) continue;
let resolved: string;
try {
resolved = new URL(decodeEntities(href), baseUrl).toString().replace(/\/+$/, "");
} catch {
continue;
}
if (!resolved.startsWith(`${base}/`)) continue;
const rest = resolved.slice(base.length + 1);
if (!/^\d+$/.test(rest)) continue;
const n = parseInt(rest, 10);
if (n >= 2 && !byPage.has(n)) byPage.set(n, resolved);
}
return [...byPage.entries()]
.sort((a, b) => a[0] - b[0])
.slice(0, 9)
.map(([, u]) => u);
}
