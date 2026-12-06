const KEY = process.env.TMDB_KEY;
const TMDB = "https://api.themoviedb.org/3";
const CINEMETA = "https://v3-cinemeta.strem.io";
const TVMAZE = "https://api.tvmaze.com";

// Operators. Row ke naam mein "label" dikhega.
// Koi operator nahi chahiye to uski poori line hata do.
const OPERATORS = [
  { slug: "netflix", label: "Netflix", ids: "8" },
  { slug: "prime", label: "Prime Video", ids: "119" },
  { slug: "jiohotstar", label: "JioHotstar", ids: "2336|122" },
  { slug: "zee5", label: "ZEE5", ids: "232" },
  { slug: "sonyliv", label: "SonyLIV", ids: "237" },
  { slug: "appletv", label: "Apple TV+", ids: "350" }
];
const ALL_PROVIDER_IDS = OPERATORS.map((o) => o.ids).join("|");

// ---------- In Theatres settings ----------
const THEATRE_DAYS = 45; // itne din purani release tak "in theatres" maana jayega
// Har page par kitni movies: Hindi, South, Baaki
const THEATRE_GROUPS = [
  { name: "Hindi", langs: ["hi"], per: 10 },
  { name: "South", langs: ["ta", "te", "ml", "kn"], per: 7 },
  { name: "Other", langs: ["bn", "mr", "pa", "gu"], per: 3 }
];
// true karoge to Hollywood (English) movies bhi sabse neeche aayengi
const THEATRE_INCLUDE_ENGLISH = false;
if (THEATRE_INCLUDE_ENGLISH) {
  THEATRE_GROUPS[0].per = 8;
  THEATRE_GROUPS[1].per = 5;
  THEATRE_GROUPS[2].per = 3;
  THEATRE_GROUPS.push({ name: "English", langs: ["en"], per: 4 });
}

const PAGE_SIZE = 20;
const HINDI_PER_PAGE = 12;
const ENGLISH_PER_PAGE = PAGE_SIZE - HINDI_PER_PAGE; // 8

// true karoge to search sirf India ke OTT par available titles dikhayega (slow)
const ONLY_ON_OTT_IN_SEARCH = false;

const TYPE_LABEL = { movie: "Movies", series: "Series" };

const SPECIAL_ROWS = [
  { id: "in-theatres", type: "movie", name: "In Theatres • Trending (Hindi, South, Others)" },
  { id: "ott-hindi-movies", type: "movie", name: "Latest on OTT • Hindi Movies" },
  { id: "ott-hindi-series", type: "series", name: "Latest on OTT • Hindi Series" }
];

const manifest = {
  id: "community.india.ott.catalog",
  version: "1.8.0",
  name: "India OTT Catalog",
  description:
    "In theatres, latest OTT Hindi movies and series, and operator-wise recently added and older titles on major streaming platforms in India. This product uses the TMDB API but is not endorsed or certified by TMDB.",
  resources: ["catalog", "meta"],
  types: ["movie", "series"],
  idPrefixes: ["tt"],
  catalogs: [
    // 1) Pehle teen special rows
    ...SPECIAL_ROWS.map((r) => ({
      type: r.type,
      id: r.id,
      name: r.name,
      extra: [{ name: "skip" }]
    })),
    // 2) Phir har operator ki 4 rows
    ...OPERATORS.flatMap((op) =>
      ["movie", "series"].flatMap((type) => [
        {
          type,
          id: `${op.slug}-new`,
          name: `${op.label} ${TYPE_LABEL[type]} • Recently Added (3 Months)`,
          extra: [{ name: "skip" }]
        },
        {
          type,
          id: `${op.slug}-old`,
          name: `${op.label} ${TYPE_LABEL[type]} • Older Titles`,
          extra: [{ name: "skip" }]
        }
      ])
    ),
    // 3) Search
    ...["movie", "series"].map((type) => ({
      type,
      id: "search",
      name: "India OTT Search",
      extra: [{ name: "search", isRequired: true }, { name: "skip" }]
    }))
  ]
};

// ---------- HTTP helpers ----------
async function getJson(url, timeoutMs = 6000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

async function tmdb(path, timeoutMs = 5000) {
  return getJson(`${TMDB}${path}`, timeoutMs);
}

// Galat date aaye to crash na ho
function safeISO(d, fallback) {
  const t = new Date(d);
  if (!isNaN(t.getTime())) return t.toISOString();
  const f = new Date(fallback || "2000-01-01");
  return (isNaN(f.getTime()) ? new Date("2000-01-01") : f).toISOString();
}

// ---------- Date helpers ----------
const isoDate = (d) => d.toISOString().slice(0, 10);
const daysAgo = (n) => isoDate(new Date(Date.now() - n * 86400000));

// "Recently added" = is mahine ki 1 tareekh se 2 mahine pehle ki 1 tareekh tak (total 3 mahine)
function boundaries() {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  return {
    today: isoDate(now),
    newStart: isoDate(new Date(Date.UTC(y, m - 2, 1))),
    oldEnd: isoDate(new Date(Date.UTC(y, m - 2, 0)))
  };
}

// ---------- Operator rows ka query ----------
function buildQuery(type, bucket, provider, page, lang) {
  const isMovie = type === "movie";
  const dateField = isMovie ? "primary_release_date" : "first_air_date";
  const b = boundaries();

  const p = {
