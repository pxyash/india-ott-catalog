const KEY = process.env.TMDB_KEY;
const TMDB = "https://api.themoviedb.org/3";

// Verify these IDs for India (Step 6 dekho)
const PROVIDERS = {
  "Netflix": 8,
  "Prime Video": 119,
  "JioHotstar": "2336|122",
  "ZEE5": 232,
  "SonyLIV": 237,
  "Apple TV+": 350
};
const ALL_PROVIDERS = Object.values(PROVIDERS).join("|");

const PAGE_SIZE = 20;
const HINDI_PER_PAGE = 12;
const ENGLISH_PER_PAGE = PAGE_SIZE - HINDI_PER_PAGE; // 8

// true karoge to search sirf India ke OTT par available titles dikhayega (slow)
const ONLY_ON_OTT_IN_SEARCH = false;

const LISTS = {
  recent: "Recently Added",
  popular: "Popular",
  classics: "Classics",
  gems: "Hidden Gems"
};

const manifest = {
  id: "community.india.ott.catalog",
  version: "1.1.0",
  name: "India OTT Catalog",
  description:
    "Recently added, popular, classic and hidden gem titles on major streaming platforms in India. Hindi first, then English. This product uses the TMDB API but is not endorsed or certified by TMDB.",
  resources: ["catalog"],
  types: ["movie", "series"],
  idPrefixes: ["tt"],
  catalogs: ["movie", "series"].flatMap((type) => [
    ...Object.entries(LISTS).map(([id, label]) => ({
      type,
      id,
      name: `${label} (India OTT)`,
      extra: [
        { name: "genre", options: ["All", ...Object.keys(PROVIDERS)] },
        { name: "skip" }
      ]
    })),
    {
      type,
      id: "search",
      name: "India OTT Search",
      extra: [{ name: "search", isRequired: true }, { name: "skip" }]
    }
  ])
};

async function tmdb(path) {
  const r = await fetch(`${TMDB}${path}`);
  if (!r.ok) throw new Error(`TMDB ${r.status}`);
  return r.json();
}

function buildQuery(type, list, provider, page, lang) {
  const isMovie = type === "movie";
  const today = new Date().toISOString().slice(0, 10);
  const dateField = isMovie ? "primary_release_date" : "first_air_date";

  const p = {
    api_key: KEY,
    language: "en-US",
    watch_region: "IN",
    with_watch_monetization_types: "flatrate",
    with_watch_providers: provider,
    with_original_language: lang,
    include_adult: "false",
    page: String(page)
  };

  p[`${dateField}.lte`] = today;

  if (list === "recent") {
    p.sort_by = `${dateField}.desc`;
    p["vote_count.gte"] = "5";
  } else if (list === "popular") {
    p.sort_by = "popularity.desc";
  } else if (list === "classics") {
    p[`${dateField}.lte`] = "1999-12-31";
    p.sort_by = "vote_average.desc";
    p["vote_average.gte"] = "7.3";
    p["vote_count.gte"] = "300";
  } else if (list === "gems") {
    p.sort_by = "vote_average.desc";
    p["vote_average.gte"] = "7.2";
    p["vote_count.gte"] = "80";
    p["vote_count.lte"] = "1500";
  }
  return new URLSearchParams(p).toString();
}

// TMDB discover query se items [start, start+count) nikalta hai (20 per page)
async function fetchRange(kind, type, list, provider, lang, start, count) {
  const firstPage = Math.floor(start / 20) + 1;
  const lastPage = Math.floor((start + count - 1) / 20) + 1;
  const pages = [];
  for (let pg = firstPage; pg <= lastPage; pg++) {
    pages.push(
      tmdb(`/discover/${kind}?${buildQuery(type, list, provider, pg, lang)}`)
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

async function toMeta(item, type, checkOtt) {
  const kind = type === "movie" ? "movie" : "tv";
  try {
    const [ext, ok] = await Promise.all([
      tmdb(`/${kind}/${item.id}/external_ids?api_key=${KEY}`),
      checkOtt ? isOnOtt(kind, item.id) : Promise.resolve(true)
    ]);
    if (!ext.imdb_id || !ok) return null;
    const date = item.release_date || item.first_air_date || "";
    return {
      id: ext.imdb_id,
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

async function getCatalog(type, list, genre, skip) {
  const provider =
    genre && PROVIDERS[genre] ? String(PROVIDERS[genre]) : ALL_PROVIDERS;
  const kind = type === "movie" ? "movie" : "tv";
  const pageIndex = Math.floor(skip / PAGE_SIZE);

  const [hindi, english] = await Promise.all([
    fetchRange(kind, type, list, provider, "hi", pageIndex * HINDI_PER_PAGE, HINDI_PER_PAGE),
    fetchRange(kind, type, list, provider, "en", pageIndex * ENGLISH_PER_PAGE, ENGLISH_PER_PAGE)
  ]);

  const merged = dedupe([...hindi, ...english]);
  const metas = (await Promise.all(merged.map((i) => toMeta(i, type, false)))).filter(Boolean);
  return { metas };
}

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

  // Sort stable hai, isliye har group ke andar TMDB ka relevance order bana rehta hai
  const sorted = [...(data.results || [])].sort((a, b) => rank(a) - rank(b));

  const metas = (
    await Promise.all(sorted.map((i) => toMeta(i, type, ONLY_ON_OTT_IN_SEARCH)))
  ).filter(Boolean);
  return { metas };
}

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "*");
  res.setHeader("Content-Type", "application/json");

  const path = req.url.split("?")[0];

  if (path === "/manifest.json") {
    res.setHeader("Cache-Control", "public, max-age=3600");
    return res.status(200).send(JSON.stringify(manifest));
  }

  const m = path.match(/^\/catalog\/(movie|series)\/([^/]+?)(?:\/([^/]+?))?\.json$/);
  if (m) {
    const [, type, list, extraStr] = m;
    // extraStr abhi URL-encoded hai, jaise "search=dark%20knight&skip=20"
    const extra = Object.fromEntries(new URLSearchParams(extraStr || ""));
    const skip = parseInt(extra.skip || "0", 10) || 0;

    try {
      let data;
      if (list === "search") {
        if (!extra.search) return res.status(200).send(JSON.stringify({ metas: [] }));
        data = await getSearch(type, extra.search, skip);
        res.setHeader("Cache-Control", "public, s-maxage=600");
      } else if (LISTS[list]) {
        data = await getCatalog(type, list, extra.genre, skip);
        res.setHeader("Cache-Control", "public, s-maxage=3600, stale-while-revalidate=86400");
      } else {
        data = { metas: [] };
      }
      return res.status(200).send(JSON.stringify(data));
    } catch (e) {
      return res.status(200).send(JSON.stringify({ metas: [] }));
    }
  }

  res.status(404).send(JSON.stringify({ error: "not found" }));
};
