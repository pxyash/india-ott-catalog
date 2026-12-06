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
    api_key: KEY,
    language: "en-US",
    watch_region: "IN",
    with_watch_monetization_types: "flatrate",
    with_watch_providers: provider,
    with_original_language: lang,
    include_adult: "false",
    sort_by: `${dateField}.desc`,
    page: String(page)
  };

  if (bucket === "new") {
    p[`${dateField}.gte`] = b.newStart;
    p[`${dateField}.lte`] = b.today;
  } else {
    p[`${dateField}.lte`] = b.oldEnd;
    p["vote_count.gte"] = "10";
  }
  return new URLSearchParams(p).toString();
}

// TMDB discover query se items [start, start+count) nikalta hai (20 per page)
async function fetchRange(kind, type, bucket, provider, lang, start, count) {
  const firstPage = Math.floor(start / 20) + 1;
  const lastPage = Math.floor((start + count - 1) / 20) + 1;
  const pages = [];
  for (let pg = firstPage; pg <= lastPage; pg++) {
    pages.push(
      tmdb(`/discover/${kind}?${buildQuery(type, bucket, provider, pg, lang)}`)
        .then((d) => d.results || [])
        .catch(() => [])
    );
  }
  const all = (await Promise.all(pages)).flat();
  const offset = start - (firstPage - 1) * 20;
  return all.slice(offset, offset + count);
}

async function isOnOtt(kind, id) {
  try {
    const d = await tmdb(`/${kind}/${id}/watch/providers?api_key=${KEY}`);
    const inIN = d.results && d.results.IN;
    return !!(inIN && inIN.flatrate && inIN.flatrate.length);
  } catch {
    return false;
  }
}

// ---------- IMDb ID cache ----------
const imdbCache = new Map();
async function getImdbId(kind, id) {
  const k = `${kind}:${id}`;
  if (imdbCache.has(k)) return imdbCache.get(k);
  const ext = await tmdb(`/${kind}/${id}/external_ids?api_key=${KEY}`);
  const imdb = ext.imdb_id || null;
  imdbCache.set(k, imdb);
  return imdb;
}

async function toMeta(item, type, checkOtt) {
  const kind = type === "movie" ? "movie" : "tv";
  try {
    const [imdb, ok] = await Promise.all([
      getImdbId(kind, item.id),
      checkOtt ? isOnOtt(kind, item.id) : Promise.resolve(true)
    ]);
    if (!imdb || !ok) return null;
    const date = item.release_date || item.first_air_date || "";
    return {
      id: imdb,
      type,
      name: item.title || item.name,
      poster: item.poster_path
        ? `https://image.tmdb.org/t/p/w342${item.poster_path}`
        : undefined,
      background: item.backdrop_path
        ? `https://image.tmdb.org/t/p/w780${item.backdrop_path}`
        : undefined,
      description: item.overview,
      releaseInfo: date.slice(0, 4),
      imdbRating: item.vote_average ? item.vote_average.toFixed(1) : undefined
    };
  } catch {
    return null;
  }
}

function dedupe(items) {
  const seen = new Set();
  return items.filter((it) => (seen.has(it.id) ? false : (seen.add(it.id), true)));
}

// ---------- Operator catalog ----------
async function getCatalog(type, op, bucket, skip) {
  const kind = type === "movie" ? "movie" : "tv";
  const pageIndex = Math.floor(skip / PAGE_SIZE);

  const [hindi, english] = await Promise.all([
    fetchRange(kind, type, bucket, op.ids, "hi", pageIndex * HINDI_PER_PAGE, HINDI_PER_PAGE),
    fetchRange(kind, type, bucket, op.ids, "en", pageIndex * ENGLISH_PER_PAGE, ENGLISH_PER_PAGE)
  ]);

  const merged = dedupe([...hindi, ...english]);
  const metas = (await Promise.all(merged.map((i) => toMeta(i, type, false)))).filter(Boolean);
  return { metas };
}

// ---------- In Theatres (Hindi -> South -> Others, har group trending) ----------
function theatreQuery(lang, page) {
  return new URLSearchParams({
    api_key: KEY,
    language: "en-US",
    include_adult: "false",
    region: "IN",
    with_release_type: "2|3", // theatrical
    "release_date.gte": daysAgo(THEATRE_DAYS),
    "release_date.lte": isoDate(new Date()),
    with_original_language: lang,
    sort_by: "popularity.desc",
    page: String(page)
  }).toString();
}

async function theatreGroup(langs, start, count) {
  const pages = Math.min(3, Math.max(1, Math.ceil((start + count) / 20)));
  const calls = [];
  for (const lang of langs) {
    for (let pg = 1; pg <= pages; pg++) {
      calls.push(
        tmdb(`/discover/movie?${theatreQuery(lang, pg)}`)
          .then((d) => d.results || [])
          .catch(() => [])
      );
    }
  }
  const merged = dedupe((await Promise.all(calls)).flat());
  merged.sort((a, b) => (b.popularity || 0) - (a.popularity || 0));
  return merged.slice(start, start + count);
}

async function getTheatres(skip) {
  const pageIndex = Math.floor(skip / PAGE_SIZE);
  const groups = await Promise.all(
    THEATRE_GROUPS.map((g) => theatreGroup(g.langs, pageIndex * g.per, g.per))
  );
  const ordered = dedupe(groups.flat()); // Hindi, phir South, phir baaki
  const metas = (await Promise.all(ordered.map((i) => toMeta(i, "movie", false)))).filter(Boolean);
  return { metas };
}

// ---------- Latest on OTT (Hindi movies / series) ----------
function ottParams(id, page, fallback) {
  const today = isoDate(new Date());
  const base = {
    api_key: KEY,
    language: "en-US",
    include_adult: "false",
    page: String(page),
    watch_region: "IN",
    with_watch_providers: ALL_PROVIDER_IDS,
    with_watch_monetization_types: "flatrate",
    with_original_language: "hi"
  };

  if (id === "ott-hindi-movies") {
    if (!fallback) {
      return {
        ...base,
        region: "IN",
        with_release_type: "4",
        "release_date.lte": today,
        sort_by: "release_date.desc"
      };
    }
    return {
      ...base,
      "primary_release_date.lte": today,
      "primary_release_date.gte": daysAgo(365),
      sort_by: "primary_release_date.desc"
    };
  }

  // ott-hindi-series
  return {
    ...base,
    "first_air_date.lte": today,
    sort_by: "first_air_date.desc"
  };
}

async function getOtt(id, skip) {
  const page = Math.floor(skip / PAGE_SIZE) + 1;
  const type = id === "ott-hindi-series" ? "series" : "movie";
  const kind = type === "movie" ? "movie" : "tv";

  const run = (fallback) =>
    tmdb(`/discover/${kind}?${new URLSearchParams(ottParams(id, page, fallback))}`)
      .then((d) => d.results || [])
      .catch(() => []);

  let results = await run(false);
  if (!results.length && page === 1 && id === "ott-hindi-movies") {
    results = await run(true);
  }

  const metas = (await Promise.all(dedupe(results).map((i) => toMeta(i, type, false)))).filter(
    Boolean
  );
  return { metas };
}

// ---------- Search ----------
async function getSearch(type, query, skip) {
  const kind = type === "movie" ? "movie" : "tv";
  const page = Math.floor(skip / PAGE_SIZE) + 1;
  const params = new URLSearchParams({
    api_key: KEY,
    language: "en-US",
    query,
    include_adult: "false",
    page: String(page)
  });
  const data = await tmdb(`/search/${kind}?${params.toString()}`);

  const rank = (it) =>
    it.original_language === "hi" ? 0 : it.original_language === "en" ? 1 : 2;

  const sorted = [...(data.results || [])].sort((a, b) => rank(a) - rank(b));

  const metas = (
    await Promise.all(sorted.map((i) => toMeta(i, type, ONLY_ON_OTT_IN_SEARCH)))
  ).filter(Boolean);
  return { metas };
}

// =====================================================
//  META: Cinemeta + TMDB + TVmaze
// =====================================================

// ---------- Source 1: Cinemeta ----------
async function getCinemeta(type, imdbId) {
  try {
    const d = await getJson(`${CINEMETA}/meta/${type}/${imdbId}.json`, 6000);
    return d && d.meta ? d.meta : null;
  } catch {
    return null;
  }
}

function normalizeCinemetaVideos(imdbId, videos) {
  return (videos || [])
    .filter((v) => v && v.season > 0 && v.episode > 0)
    .map((v) => ({
      id: `${imdbId}:${v.season}:${v.episode}`,
      title: v.title || v.name || `Episode ${v.episode}`,
      season: v.season,
      episode: v.episode,
      released: safeISO(v.released || v.firstAired),
      overview: v.overview || undefined,
      thumbnail: v.thumbnail || undefined
    }));
}

// ---------- Source 3: TVmaze (free, key nahi chahiye) ----------
async function getTvmazeVideos(imdbId) {
  try {
    const show = await getJson(`${TVMAZE}/lookup/shows?imdb=${imdbId}`, 6000);
    if (!show || !show.id) return [];
    const eps = await getJson(`${TVMAZE}/shows/${show.id}/episodes`, 8000);
    return (eps || [])
      .filter((e) => e.season > 0 && e.number)
      .map((e) => ({
        id: `${imdbId}:${e.season}:${e.number}`,
        title: e.name || `Episode ${e.number}`,
        season: e.season,
        episode: e.number,
        released: safeISO(e.airstamp || e.airdate),
        overview: e.summary ? e.summary.replace(/<[^>]+>/g, "").trim() || undefined : undefined,
        thumbnail: e.image && e.image.medium ? e.image.medium : undefined
      }));
  } catch {
    return [];
  }
}

// ---------- Source 2: TMDB (seasons chhote groups mein + retry) ----------
async function fetchSeasons(tvId, seasonNumbers) {
  const out = {};
  let failed = false;
  const chunks = [];
  for (let i = 0; i < seasonNumbers.length; i += 8) {
    chunks.push(seasonNumbers.slice(i, i + 8));
  }

  await Promise.all(
    chunks.map(async (ch) => {
      try {
        const r = await tmdb(
          `/tv/${tvId}?api_key=${KEY}&language=en-US&append_to_response=${ch
            .map((n) => `season/${n}`)
            .join(",")}`,
          10000
        );
        for (const n of ch) if (r[`season/${n}`]) out[n] = r[`season/${n}`];
      } catch (e) {
        // niche alag se try honge
      }
      await Promise.all(
        ch
          .filter((n) => !out[n])
          .map(async (n) => {
            try {
              out[n] = await tmdb(
                `/tv/${tvId}/season/${n}?api_key=${KEY}&language=en-US`,
                10000
              );
            } catch (e) {
              failed = true;
            }
          })
      );
    })
  );
  return { out, failed };
}

// Return: { meta, partial } ya null
async function getTmdbMeta(type, imdbId) {
  const kind = type === "movie" ? "movie" : "tv";
  const found = await tmdb(
    `/find/${imdbId}?api_key=${KEY}&external_source=imdb_id&language=en-US`
  );
  const results = (kind === "movie" ? found.movie_results : found.tv_results) || [];
  const hit = results[0];
  if (!hit) return null;

  const d = await tmdb(
    `/${kind}/${hit.id}?api_key=${KEY}&language=en-US&append_to_response=credits`,
    8000
  );
  const date = d.release_date || d.first_air_date || "";
  const crew = (d.credits && d.credits.crew) || [];
  const cast = (d.credits && d.credits.cast) || [];

  const meta = {
    id: imdbId,
    type,
    name: d.title || d.name,
    poster: d.poster_path ? `https://image.tmdb.org/t/p/w500${d.poster_path}` : undefined,
    background: d.backdrop_path
      ? `https://image.tmdb.org/t/p/w1280${d.backdrop_path}`
      : undefined,
    description: d.overview,
    releaseInfo: date.slice(0, 4),
    released: date ? safeISO(date) : undefined,
    genres: (d.genres || []).map((g) => g.name),
    cast: cast.slice(0, 10).map((c) => c.name),
    director: crew.filter((c) => c.job === "Director").map((c) => c.name),
    imdbRating: d.vote_average ? d.vote_average.toFixed(1) : undefined
  };

  if (kind === "movie") {
    if (d.runtime) meta.runtime = `${d.runtime} min`;
    return { meta, partial: false };
  }

  const seasonList = (d.seasons || []).filter((s) => s.season_number > 0);
  const seasonNumbers = seasonList.map((s) => s.season_number);
  const { out: seasonData, failed } = await fetchSeasons(hit.id, seasonNumbers);

  meta.videos = [];
  for (const sn of seasonNumbers) {
    const sd = seasonData[sn];
    if (sd && sd.episodes && sd.episodes.length) {
      for (const e of sd.episodes) {
        meta.videos.push({
          id: `${imdbId}:${e.season_number}:${e.episode_number}`,
          title: e.name || `Episode ${e.episode_number}`,
          season: e.season_number,
          episode: e.episode_number,
          released: safeISO(e.air_date || sd.air_date || date),
          overview: e.overview || undefined,
          thumbnail: e.still_path ? `https://image.tmdb.org/t/p/w300${e.still_path}` : undefined
        });
      }
    } else {
      const info = seasonList.find((s) => s.season_number === sn);
      const count = (info && info.episode_count) || 0;
      for (let ep = 1; ep <= count; ep++) {
        meta.videos.push({
          id: `${imdbId}:${sn}:${ep}`,
          title: `Episode ${ep}`,
          season: sn,
          episode: ep,
          released: safeISO((info && info.air_date) || date)
        });
      }
    }
  }
  meta.videos.sort((a, b) => a.season - b.season || a.episode - b.episode);
  return { meta, partial: failed };
}

// ---------- Teeno ko jodkar final meta ----------
// Return: { meta, partial } ya null
async function getMeta(type, imdbId) {
  const [tm, cm] = await Promise.all([
    getTmdbMeta(type, imdbId).catch(() => null),
    getCinemeta(type, imdbId)
  ]);
  if (!tm && !cm) return null;

  // Movie: TMDB, na mile to Cinemeta
  if (type === "movie") {
    if (tm) return { meta: tm.meta, partial: false };
    return { meta: { ...cm, id: imdbId, type }, partial: false };
  }

  // Series: base detail TMDB se, na mile to Cinemeta se
  const base = tm ? { ...tm.meta } : { ...cm, id: imdbId, type };
  const tmdbVideos = tm && tm.meta.videos ? tm.meta.videos : [];
  const cmVideos = cm ? normalizeCinemetaVideos(imdbId, cm.videos) : [];

  // Jisme zyada episodes, wahi. Barabar ho to Cinemeta (IMDb numbering)
  let best = cmVideos.length >= tmdbVideos.length ? cmVideos : tmdbVideos;
  let bestIsTmdb = best === tmdbVideos;

  // Dono mein kam episodes hon to TVmaze bhi check karo
  if (best.length <= 3) {
    const tv = await getTvmazeVideos(imdbId);
    if (tv.length > best.length) {
      best = tv;
      bestIsTmdb = false;
    }
  }

  best = [...best].sort((a, b) => a.season - b.season || a.episode - b.episode);
  base.videos = best;

  const partial = best.length <= 1 || (bestIsTmdb && tm && tm.partial);
  return { meta: base, partial };
}

// ---------- Server ----------
module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "*");
  res.setHeader("Content-Type", "application/json");

  const path = req.url.split("?")[0];

  if (path === "/manifest.json") {
    res.setHeader("Cache-Control", "public, max-age=3600");
    return res.status(200).send(JSON.stringify(manifest));
  }

  const mm = path.match(/^\/meta\/(movie|series)\/([^/]+)\.json$/);
  if (mm) {
    const [, type, id] = mm;
    try {
      const result = await getMeta(type, decodeURIComponent(id));
      if (!result) return res.status(404).send(JSON.stringify({ meta: null }));
      // Adhoora data ho to sirf 2 minute cache, warna 12 ghante
      res.setHeader(
        "Cache-Control",
        result.partial
          ? "public, s-maxage=120"
          : "public, s-maxage=43200, stale-while-revalidate=86400"
      );
      return res.status(200).send(JSON.stringify({ meta: result.meta }));
    } catch (e) {
      return res.status(404).send(JSON.stringify({ meta: null }));
    }
  }

  const m = path.match(/^\/catalog\/(movie|series)\/([^/]+?)(?:\/([^/]+?))?\.json$/);
  if (m) {
    const [, type, id, extraStr] = m;
    const extra = Object.fromEntries(new URLSearchParams(extraStr || ""));
    const skip = parseInt(extra.skip || "0", 10) || 0;

    try {
      let data = { metas: [] };
      if (id === "search") {
        if (extra.search) {
          data = await getSearch(type, extra.search, skip);
          res.setHeader("Cache-Control", "public, s-maxage=600");
        }
      } else if (id === "in-theatres" && type === "movie") {
        data = await getTheatres(skip);
        res.setHeader("Cache-Control", "public, s-maxage=3600, stale-while-revalidate=86400");
      } else if (SPECIAL_ROWS.some((r) => r.id === id && r.type === type)) {
        data = await getOtt(id, skip);
        res.setHeader("Cache-Control", "public, s-maxage=3600, stale-while-revalidate=86400");
      } else {
        const sm = id.match(/^(.+)-(new|old)$/);
        const op = sm && OPERATORS.find((o) => o.slug === sm[1]);
        if (op) {
          data = await getCatalog(type, op, sm[2], skip);
          res.setHeader("Cache-Control", "public, s-maxage=3600, stale-while-revalidate=86400");
        }
      }
      return res.status(200).send(JSON.stringify(data));
    } catch (e) {
      return res.status(200).send(JSON.stringify({ metas: [] }));
    }
  }

  res.status(404).send(JSON.stringify({ error: "not found" }));
};
