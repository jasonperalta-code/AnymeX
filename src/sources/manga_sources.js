/**
 * Built-in Manga Source Adapters
 *
 * Add your own manga/comic sources here. Each adapter returns:
 *  - getPopular(ctx, page)            -> { list: [{ name, link, imageUrl }], hasNextPage }
 *  - getLatestUpdates(ctx, page)      -> { list: [{ name, link, imageUrl }], hasNextPage }
 *  - search(ctx, query, page, filters)-> { list: [{ name, link, imageUrl }], hasNextPage }
 *  - getDetail(ctx, url)              -> { name, imageUrl, description, author, status, genre, chapters: [{ name, url, dateUpload?, scanlator? }] }
 *  - getPageList(ctx, url)            -> [{ url, headers? }]
 */

function pickMangaDexTitle(attrs) {
  const titleObj = (attrs && attrs.title) || {};
  if (titleObj.en) return titleObj.en;
  if (Array.isArray(attrs && attrs.altTitles)) {
    for (const alt of attrs.altTitles) {
      if (alt && alt.en) return alt.en;
    }
  }
  const keys = Object.keys(titleObj);
  return keys.length > 0 ? titleObj[keys[0]] : "Untitled";
}

function pickMangaDexCover(manga) {
  const rels = Array.isArray(manga && manga.relationships) ? manga.relationships : [];
  const coverRel = rels.find((r) => r && r.type === "cover_art" && r.attributes && r.attributes.fileName);
  if (!coverRel) return "";
  return `https://uploads.mangadex.org/covers/${manga.id}/${coverRel.attributes.fileName}.512.jpg`;
}

function mapMangaDexStatus(status) {
  const s = (status || "").toLowerCase();
  if (s === "ongoing") return 0;
  if (s === "completed") return 1;
  if (s === "hiatus") return 2;
  if (s === "cancelled" || s === "canceled") return 3;
  return 5;
}

const MANGA_SOURCES = [
  {
    id: "mangapill",
    name: "MangaPill",
    baseUrl: "https://mangapill.com",
    lang: "en",
    enabledByDefault: true,

    _headers(referer) {
      return {
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        Referer: referer || `${this.baseUrl}/`,
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      };
    },

    _decodeEntities(str) {
      return String(str || "")
        .replace(/&#x27;|&#39;|&#039;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/\s+/g, " ")
        .trim();
    },

    _parseList(html) {
      const list = [];
      const byHref = new Map();
      const raw = String(html || "");

      // Match all <a href="/manga/..."> blocks; first usually has the image, second has the title div
      const aRe = /<a\b[^>]*href=["'](\/manga\/[^"'?#]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
      let m;
      while ((m = aRe.exec(raw)) !== null) {
        const href = m[1];
        const inner = m[2];
        let entry = byHref.get(href);
        if (!entry) {
          entry = { name: "", link: `${this.baseUrl}${href}`, imageUrl: "" };
          byHref.set(href, entry);
          list.push(entry);
        }
        if (!entry.imageUrl) {
          const imgM = inner.match(/<img\b([^>]*)>/i);
          if (imgM) {
            const ds = imgM[1].match(/\bdata-src=["']([^"']+)["']/i);
            const src = imgM[1].match(/\bsrc=["']([^"']+)["']/i);
            entry.imageUrl = (ds && ds[1]) || (src && src[1]) || "";
          }
        }
        if (!entry.name) {
          const titleDiv = inner.match(/<div\b[^>]*class=["'][^"']*font-black[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
          const text = titleDiv
            ? this._decodeEntities(titleDiv[1].replace(/<[^>]+>/g, " "))
            : this._decodeEntities(inner.replace(/<[^>]+>/g, " "));
          if (text && text.length >= 2) {
            entry.name = text;
          }
        }
      }

      const cleaned = list.filter((it) => it.name);
      const hasNextPage = /href=["'][^"']*[?&]page=\d+["'][^>]*>\s*Next/i.test(raw);
      return { list: cleaned, hasNextPage };
    },

    async getPopular(ctx) {
      const res = await ctx.client.get(`${this.baseUrl}/`, this._headers());
      if (res && typeof res.statusCode === "number" && res.statusCode >= 400) {
        throw new Error(`MangaPill HTTP ${res.statusCode}`);
      }
      return this._parseList(res.body);
    },

    async getLatestUpdates(ctx) {
      const res = await ctx.client.get(`${this.baseUrl}/mangas/new`, this._headers());
      if (res && typeof res.statusCode === "number" && res.statusCode >= 400) {
        throw new Error(`MangaPill HTTP ${res.statusCode}`);
      }
      return this._parseList(res.body);
    },

    async search(ctx, query, page) {
      const p = Math.max(1, Number(page) || 1);
      const q = String(query || "").trim();
      const url = `${this.baseUrl}/search?q=${encodeURIComponent(q)}&page=${p}`;
      const res = await ctx.client.get(url, this._headers());
      if (res && typeof res.statusCode === "number" && res.statusCode >= 400) {
        throw new Error(`MangaPill HTTP ${res.statusCode}`);
      }
      return this._parseList(res.body);
    },

    async getDetail(ctx, url) {
      const res = await ctx.client.get(url, this._headers());
      if (res && typeof res.statusCode === "number" && res.statusCode >= 400) {
        throw new Error(`MangaPill detail HTTP ${res.statusCode}`);
      }
      const html = String(res.body || "");

      const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
      const name = h1Match
        ? this._decodeEntities(h1Match[1].replace(/<[^>]+>/g, " "))
        : "MangaPill";

      const descMatch = html.match(
        /<p\b[^>]*class=["'][^"']*text-sm\s+text--secondary[^"']*["'][^>]*>([\s\S]*?)<\/p>/i
      );
      const description = descMatch
        ? this._decodeEntities(descMatch[1].replace(/<[^>]+>/g, " "))
        : "";

      const imgMatch = html.match(/<img\b[^>]*data-src=["'](https?:\/\/[^"']+)["'][^>]*>/i);
      const imageUrl = imgMatch ? imgMatch[1] : "";

      const chapters = [];
      const seen = new Set();
      const chRe = /<a\b[^>]*href=["'](\/chapters\/[^"'?#]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
      let m;
      while ((m = chRe.exec(html)) !== null) {
        const href = m[1];
        if (seen.has(href)) continue;
        seen.add(href);
        const chName =
          this._decodeEntities(m[2].replace(/<[^>]+>/g, " ")) ||
          href.split("/").pop().replace(/-/g, " ");
        chapters.push({
          name: chName,
          url: `${this.baseUrl}${href}`,
          dateUpload: "",
          scanlator: "MangaPill",
        });
      }

      return {
        name,
        imageUrl,
        description,
        author: "",
        artist: "",
        status: 5,
        genre: [],
        chapters,
        _diag:
          chapters.length === 0
            ? `HTTP ${res && res.statusCode ? res.statusCode : "?"}, htmlLen=${html.length}`
            : "",
      };
    },

    async getPageList(ctx, url) {
      const res = await ctx.client.get(url, this._headers());
      if (res && typeof res.statusCode === "number" && res.statusCode >= 400) {
        throw new Error(`MangaPill chapter HTTP ${res.statusCode}`);
      }
      const html = String(res.body || "");
      const pages = [];
      const seen = new Set();
      const headers = { Referer: `${this.baseUrl}/` };

      const imgRe = /<img\b[^>]*data-src=["'](https?:\/\/[^"']+)["'][^>]*>/gi;
      let m;
      while ((m = imgRe.exec(html)) !== null) {
        const imgUrl = m[1];
        if (seen.has(imgUrl)) continue;
        seen.add(imgUrl);
        pages.push({ url: imgUrl, headers });
      }
      return pages;
    },
  },
  {
    id: "mangadex",
    name: "MangaDex",
    baseUrl: "https://mangadex.org",
    apiUrl: "https://api.mangadex.org",
    lang: "en",
    enabledByDefault: false,
    extraPreferences: [
      {
        key: "anymex_ms_manga_mangadex_datasaver",
        switchPreferenceCompat: {
          title: "MangaDex Data Saver",
          summary: "Load smaller compressed chapter images (faster on mobile)",
          value: false,
        },
      },
    ],

    _headers() {
      return {
        Accept: "application/json",
        Referer: "https://mangadex.org/",
        "User-Agent": "AnymeX-MultiSource/0.3",
      };
    },

    _contentRatings() {
      return "&contentRating%5B%5D=safe&contentRating%5B%5D=suggestive&contentRating%5B%5D=erotica";
    },

    _mapList(data) {
      const items = Array.isArray(data && data.data) ? data.data : [];
      const limit = Number(data && data.limit) || 20;
      const offset = Number(data && data.offset) || 0;
      const total = Number(data && data.total) || 0;
      return {
        list: items.map((manga) => ({
          name: pickMangaDexTitle(manga.attributes),
          link: `${this.apiUrl}/manga/${manga.id}`,
          imageUrl: pickMangaDexCover(manga),
        })),
        hasNextPage: offset + limit < total,
      };
    },

    async getPopular(ctx, page) {
      const limit = 20;
      const offset = (Math.max(1, Number(page) || 1) - 1) * limit;
      const url =
        `${this.apiUrl}/manga?limit=${limit}&offset=${offset}` +
        `&includes%5B%5D=cover_art` +
        `&availableTranslatedLanguage%5B%5D=en` +
        `&order%5BfollowedCount%5D=desc` +
        this._contentRatings();
      const res = await ctx.client.get(url, this._headers());
      if (res && typeof res.statusCode === "number" && res.statusCode >= 400) {
        throw new Error(`MangaDex HTTP ${res.statusCode}`);
      }
      return this._mapList(JSON.parse(res.body));
    },

    async getLatestUpdates(ctx, page) {
      const limit = 20;
      const offset = (Math.max(1, Number(page) || 1) - 1) * limit;
      const url =
        `${this.apiUrl}/manga?limit=${limit}&offset=${offset}` +
        `&includes%5B%5D=cover_art` +
        `&availableTranslatedLanguage%5B%5D=en` +
        `&order%5BlatestUploadedChapter%5D=desc` +
        this._contentRatings();
      const res = await ctx.client.get(url, this._headers());
      if (res && typeof res.statusCode === "number" && res.statusCode >= 400) {
        throw new Error(`MangaDex HTTP ${res.statusCode}`);
      }
      return this._mapList(JSON.parse(res.body));
    },

    async search(ctx, query, page) {
      const limit = 20;
      const offset = (Math.max(1, Number(page) || 1) - 1) * limit;
      const q = encodeURIComponent(query || "");
      const url =
        `${this.apiUrl}/manga?limit=${limit}&offset=${offset}` +
        `&title=${q}` +
        `&includes%5B%5D=cover_art` +
        `&availableTranslatedLanguage%5B%5D=en` +
        `&order%5Brelevance%5D=desc` +
        this._contentRatings();
      const res = await ctx.client.get(url, this._headers());
      if (res && typeof res.statusCode === "number" && res.statusCode >= 400) {
        throw new Error(`MangaDex HTTP ${res.statusCode}`);
      }
      return this._mapList(JSON.parse(res.body));
    },

    async getDetail(ctx, url) {
      const id = url.split("/").pop().split("?")[0];
      const detailUrl =
        `${this.apiUrl}/manga/${id}` +
        `?includes%5B%5D=author&includes%5B%5D=artist&includes%5B%5D=cover_art`;
      const res = await ctx.client.get(detailUrl, this._headers());
      if (res && typeof res.statusCode === "number" && res.statusCode >= 400) {
        throw new Error(`MangaDex HTTP ${res.statusCode}`);
      }
      const manga = JSON.parse(res.body).data;
      const attrs = (manga && manga.attributes) || {};
      const rels = Array.isArray(manga && manga.relationships) ? manga.relationships : [];

      const authors = rels
        .filter((r) => r.type === "author" && r.attributes && r.attributes.name)
        .map((r) => r.attributes.name);
      const artists = rels
        .filter((r) => r.type === "artist" && r.attributes && r.attributes.name)
        .map((r) => r.attributes.name);

      const descObj = attrs.description || {};
      const description = descObj.en || descObj[Object.keys(descObj)[0]] || "";

      const genre = Array.isArray(attrs.tags)
        ? attrs.tags
            .map((t) => t && t.attributes && t.attributes.name && t.attributes.name.en)
            .filter(Boolean)
        : [];

      // Fetch chapters (paginated up to 500 chapters) and deduplicate by chapter number
      const byChapterKey = new Map();
      let skippedExternal = 0;
      const limit = 100;
      let offset = 0;
      let total = 1;
      let fetches = 0;

      while (offset < total && fetches < 5) {
        const feedUrl =
          `${this.apiUrl}/manga/${id}/feed?limit=${limit}&offset=${offset}` +
          `&translatedLanguage%5B%5D=en` +
          `&order%5Bchapter%5D=desc` +
          `&includes%5B%5D=scanlation_group` +
          this._contentRatings();
        const feedRes = await ctx.client.get(feedUrl, this._headers());
        if (feedRes && typeof feedRes.statusCode === "number" && feedRes.statusCode >= 400) {
          throw new Error(`MangaDex feed HTTP ${feedRes.statusCode}`);
        }
        const feed = JSON.parse(feedRes.body);
        total = Number(feed.total) || 0;
        const rows = Array.isArray(feed.data) ? feed.data : [];

        for (const ch of rows) {
          const ca = ch.attributes || {};
          // Skip external-only chapters (e.g. MangaPlus 1-page redirect stubs)
          if (ca.externalUrl) {
            skippedExternal += 1;
            continue;
          }
          const pagesCount = Number(ca.pages) || 0;
          if (pagesCount === 0) continue;

          const vol = ca.volume ? `Vol.${ca.volume} ` : "";
          const chNum = ca.chapter ? `Ch.${ca.chapter}` : "Oneshot";
          const chTitle = ca.title ? ` - ${ca.title}` : "";
          const chRels = Array.isArray(ch.relationships) ? ch.relationships : [];
          const groupRel = chRels.find(
            (r) => r.type === "scanlation_group" && r.attributes && r.attributes.name
          );
          const dateUpload = ca.publishAt ? `${Date.parse(ca.publishAt) || ""}` : "";
          const num = ca.chapter !== null && ca.chapter !== undefined ? parseFloat(ca.chapter) : NaN;
          const dedupeKey = Number.isFinite(num)
            ? `num:${num}`
            : `id:${ch.id}`;

          const candidate = {
            num,
            pagesCount,
            name: `${vol}${chNum}${chTitle}`.trim(),
            url: `${this.apiUrl}/at-home/server/${ch.id}`,
            dateUpload,
            scanlator: groupRel ? groupRel.attributes.name : "MangaDex",
          };
          const existing = byChapterKey.get(dedupeKey);
          if (!existing || candidate.pagesCount > existing.pagesCount) {
            byChapterKey.set(dedupeKey, candidate);
          }
        }

        offset += limit;
        fetches += 1;
      }

      const chapters = Array.from(byChapterKey.values())
        .sort((a, b) => {
          if (Number.isFinite(a.num) && Number.isFinite(b.num)) return b.num - a.num;
          return 0;
        })
        .map(({ name: chName, url: chUrl, dateUpload, scanlator }) => ({
          name: chName,
          url: chUrl,
          dateUpload,
          scanlator,
        }));

      return {
        name: pickMangaDexTitle(attrs),
        imageUrl: pickMangaDexCover(manga),
        description,
        author: authors.join(", "),
        artist: artists.join(", "),
        status: mapMangaDexStatus(attrs.status),
        genre,
        chapters,
        _diag:
          chapters.length === 0
            ? `feedTotal=${total}, skippedExternal=${skippedExternal} (licensed external-only on MangaDex; tap 'Wrong Title?' and pick MangaPill/BaeToon)`
            : "",
      };
    },

    async getPageList(ctx, url) {
      const res = await ctx.client.get(url, this._headers());
      if (res && typeof res.statusCode === "number" && res.statusCode >= 400) {
        throw new Error(`MangaDex server HTTP ${res.statusCode}`);
      }
      const data = JSON.parse(res.body);
      const baseUrl = data.baseUrl || "";
      const chapter = data.chapter || {};
      const hash = chapter.hash || "";
      const useDataSaver = Boolean(
        ctx.safePrefGet ? ctx.safePrefGet("anymex_ms_manga_mangadex_datasaver", false) : false
      );
      const qualityPath =
        useDataSaver && Array.isArray(chapter.dataSaver) && chapter.dataSaver.length > 0
          ? "data-saver"
          : "data";
      const files =
        qualityPath === "data-saver"
          ? chapter.dataSaver
          : Array.isArray(chapter.data)
          ? chapter.data
          : [];
      const headers = {
        Referer: "https://mangadex.org/",
        "User-Agent": "AnymeX-MultiSource/0.3",
      };

      return files.map((file) => ({
        url: `${baseUrl}/${qualityPath}/${hash}/${file}`,
        headers,
      }));
    },
  },
  {
    id: "mangadot",
    name: "MangaDot",
    baseUrl: "https://mangadot.net",
    lang: "en",
    enabledByDefault: false,
    extraPreferences: [
      {
        key: "anymex_ms_manga_mangadot_nsfw",
        switchPreferenceCompat: {
          title: "MangaDot NSFW (18+) Content",
          summary: "Include adult (18+) titles in MangaDot browse and search",
          value: false,
        },
      },
    ],

    _headers() {
      return {
        Accept: "application/json, text/plain, */*",
        Referer: `${this.baseUrl}/`,
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      };
    },

    _adultParam(ctx) {
      const enabled = Boolean(
        ctx.safePrefGet ? ctx.safePrefGet("anymex_ms_manga_mangadot_nsfw", false) : false
      );
      return enabled ? "&adult=1" : "";
    },

    _absUrl(pathOrUrl) {
      if (!pathOrUrl) return "";
      if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
      if (pathOrUrl.startsWith("/")) return `${this.baseUrl}${pathOrUrl}`;
      return "";
    },

    _decodeRsc(rawBody, routeKey) {
      const flat = JSON.parse(rawBody);
      if (!Array.isArray(flat)) {
        return routeKey && flat && flat[routeKey] ? flat[routeKey] : flat;
      }
      const cache = new Array(flat.length);
      const NIL = {};
      const resolve = (idx) => {
        if (typeof idx !== "number" || idx < 0 || idx >= flat.length) return null;
        if (cache[idx] !== undefined) return cache[idx] === NIL ? null : cache[idx];
        const el = flat[idx];
        let out = null;
        if (el === null || el === undefined) {
          out = null;
        } else if (Array.isArray(el)) {
          out = el.map((childIdx) =>
            typeof childIdx === "number" ? resolve(childIdx) : childIdx
          );
        } else if (typeof el === "object") {
          out = {};
          for (const [k, v] of Object.entries(el)) {
            const keyIdx = k.startsWith("_") ? parseInt(k.slice(1), 10) : NaN;
            const realKey =
              !isNaN(keyIdx) && typeof flat[keyIdx] === "string" ? flat[keyIdx] : k;
            out[realKey] = typeof v === "number" ? resolve(v) : v;
          }
        } else {
          out = el;
        }
        cache[idx] = out === null ? NIL : out;
        return out;
      };
      const decoded = resolve(0);
      if (routeKey && decoded && typeof decoded === "object" && decoded[routeKey]) {
        return decoded[routeKey];
      }
      return decoded;
    },

    _mapMangaList(listObj) {
      const items = Array.isArray(listObj && (listObj.results || listObj.manga_list))
        ? listObj.results || listObj.manga_list
        : [];
      const pag = (listObj && listObj.pagination) || {};
      const current = Number(pag.current_page) || 1;
      const total = Number(pag.total_pages) || 1;
      return {
        list: items
          .filter((m) => m && m.id !== undefined && m.title)
          .map((m) => ({
            name: String(m.title),
            link: `${this.baseUrl}/manga/${m.id}`,
            imageUrl: this._absUrl(m.photo),
          })),
        hasNextPage: current < total,
      };
    },

    async getPopular(ctx, page) {
      const p = Math.max(1, Number(page) || 1);
      const url =
        `${this.baseUrl}/view-all/trending.data?_routes=pages/ViewAllPage` +
        (p > 1 ? `&page=${p}` : "") +
        this._adultParam(ctx);
      const res = await ctx.client.get(url, this._headers());
      if (res && typeof res.statusCode === "number" && res.statusCode >= 400) {
        throw new Error(`MangaDot HTTP ${res.statusCode}`);
      }
      const routeData = this._decodeRsc(res.body, "pages/ViewAllPage");
      const listObj = routeData && routeData.data && routeData.data.data;
      return this._mapMangaList(listObj);
    },

    async getLatestUpdates(ctx, page) {
      const p = Math.max(1, Number(page) || 1);
      const url =
        `${this.baseUrl}/view-all/latest-updates.data?_routes=pages/ViewAllPage` +
        (p > 1 ? `&page=${p}` : "") +
        this._adultParam(ctx);
      const res = await ctx.client.get(url, this._headers());
      if (res && typeof res.statusCode === "number" && res.statusCode >= 400) {
        throw new Error(`MangaDot HTTP ${res.statusCode}`);
      }
      const routeData = this._decodeRsc(res.body, "pages/ViewAllPage");
      const listObj = routeData && routeData.data && routeData.data.data;
      return this._mapMangaList(listObj);
    },

    async search(ctx, query, page) {
      const p = Math.max(1, Number(page) || 1);
      const q = String(query || "").trim();
      const url =
        `${this.baseUrl}/search.data?_routes=pages/SearchPage&page=${p}` +
        (q ? `&search=${encodeURIComponent(q)}` : "") +
        this._adultParam(ctx);
      const res = await ctx.client.get(url, this._headers());
      if (res && typeof res.statusCode === "number" && res.statusCode >= 400) {
        throw new Error(`MangaDot HTTP ${res.statusCode}`);
      }
      const routeData = this._decodeRsc(res.body, "pages/SearchPage");
      const listObj = routeData && routeData.data;
      return this._mapMangaList(listObj);
    },

    async getDetail(ctx, url) {
      const idMatch = String(url || "").match(/\/manga\/([^/?#]+)/i);
      const id = idMatch ? idMatch[1] : String(url || "").split("/").pop().split("?")[0];

      const detailUrl = `${this.baseUrl}/manga/${encodeURIComponent(id)}.data?_routes=pages/MangaDetailPage`;
      const detailRes = await ctx.client.get(detailUrl, this._headers());
      if (detailRes && typeof detailRes.statusCode === "number" && detailRes.statusCode >= 400) {
        throw new Error(`MangaDot detail HTTP ${detailRes.statusCode}`);
      }
      const routeData = this._decodeRsc(detailRes.body, "pages/MangaDetailPage");
      const manga =
        (routeData && routeData.data && routeData.data.mangaData && routeData.data.mangaData.manga) ||
        {};

      const genres = Array.isArray(manga.genres) ? manga.genres.map((g) => String(g).trim()).filter(Boolean) : [];
      let status = 5;
      if (genres.includes("One Shot")) status = 1;
      else if (manga.hiatus === "Yes") status = 2;
      else if (String(manga.status || "").toLowerCase() === "ongoing") status = 0;
      else if (String(manga.status || "").toLowerCase() === "completed") status = 1;

      const chUrl = `${this.baseUrl}/api/manga/${encodeURIComponent(id)}/chapters/list?lang=en`;
      const chRes = await ctx.client.get(chUrl, this._headers());
      if (chRes && typeof chRes.statusCode === "number" && chRes.statusCode >= 400) {
        throw new Error(`MangaDot chapters HTTP ${chRes.statusCode}`);
      }
      const rawChapters = JSON.parse(chRes.body);
      const chapters = (Array.isArray(rawChapters) ? rawChapters : [])
        .map((ch) => {
          const numStr = String(ch.chapter_number ?? "").replace(/\.0$/, "");
          const rawName = String(ch.chapter_title || "").trim();
          const name =
            numStr && !rawName.includes(numStr)
              ? rawName
                ? `Chapter ${numStr}: ${rawName}`
                : `Chapter ${numStr}`
              : rawName || `Chapter ${numStr}`;
          const seg = ch.source === "user" ? "uploads" : "chapters";
          const dateUpload = ch.date_added ? `${Date.parse(`${ch.date_added} UTC`) || ""}` : "";
          return {
            name,
            url: `${this.baseUrl}/api/${seg}/${encodeURIComponent(ch.id)}/images`,
            dateUpload,
            scanlator: (ch.group_name || ch.scanlator_name || "MangaDot").trim(),
          };
        })
        .reverse();

      return {
        name: manga.title || `MangaDot #${id}`,
        imageUrl: this._absUrl(manga.photo),
        description: String(manga.description || "").trim(),
        author: "",
        artist: "",
        status,
        genre: genres,
        chapters,
      };
    },

    async getPageList(ctx, url) {
      const res = await ctx.client.get(url, this._headers());
      if (res && typeof res.statusCode === "number" && res.statusCode >= 400) {
        throw new Error(`MangaDot pages HTTP ${res.statusCode}`);
      }
      const data = JSON.parse(res.body);
      const images = Array.isArray(data && data.images) ? data.images : [];
      const headers = { Referer: `${this.baseUrl}/` };
      return images
        .map((img) => this._absUrl(img && img.url))
        .filter(Boolean)
        .map((imgUrl) => ({ url: imgUrl, headers }));
    },
  },
  {
    id: "baetoon",
    name: "BaeToon (Manhwa)",
    baseUrl: "https://baetoon.com",
    lang: "en",
    enabledByDefault: true,

    _headers(referer) {
      return {
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        Referer: referer || `${this.baseUrl}/`,
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      };
    },

    _decodeEntities(str) {
      return String(str || "")
        .replace(/&#x27;|&#39;|&#039;/g, "'")
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/\s+/g, " ")
        .trim();
    },

    _parseTitleCards(html) {
      const list = [];
      const seen = new Set();
      const raw = String(html || "");

      // 1. Parse SSR HTML anchor cards (<a ... href="/title-detail/..."><img src="..." alt="... cover">)
      const cardRe =
        /<a\b[^>]*href=["'](\/title-detail\/[^"'?#]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
      let m;
      while ((m = cardRe.exec(raw)) !== null) {
        const href = m[1];
        if (seen.has(href)) continue;
        const inner = m[2];
        const imgMatch = inner.match(/<img\b([^>]*)>/i);
        const imgAttrs = imgMatch ? imgMatch[1] : "";
        const srcMatch = imgAttrs.match(/\bsrc=["']([^"']+)["']/i);
        const altMatch = imgAttrs.match(/\balt=["']([^"']+)["']/i);
        const rawTitle =
          (altMatch ? this._decodeEntities(altMatch[1]).replace(/\s+cover$/i, "").trim() : "") ||
          this._decodeEntities(inner.replace(/<[^>]+>/g, " "));
        if (!rawTitle || rawTitle.length < 2) continue;
        const imageUrl = srcMatch ? srcMatch[1] : "";
        seen.add(href);
        list.push({
          name: rawTitle,
          link: `${this.baseUrl}${href}`,
          imageUrl,
        });
      }

      // 2. Fallback to embedded Next.js JSON objects if HTML cards were sparse
      if (list.length === 0) {
        const unesc = raw.replace(/\\"/g, '"').replace(/\\\\/g, "\\");
        const jsonRe =
          /"href":"(\/title-detail\/[^"]+)","title":"([^"]+)","cover":"([^"]*)"/g;
        while ((m = jsonRe.exec(unesc)) !== null) {
          const href = m[1];
          if (seen.has(href)) continue;
          seen.add(href);
          list.push({
            name: this._decodeEntities(m[2]),
            link: `${this.baseUrl}${href}`,
            imageUrl: m[3] || "",
          });
        }
      }

      return list;
    },

    async getPopular(ctx, page) {
      const p = Math.max(1, Number(page) || 1);
      const url = p > 1 ? `${this.baseUrl}/latest-updates?page=${p}` : `${this.baseUrl}/`;
      const res = await ctx.client.get(url, this._headers());
      if (res && typeof res.statusCode === "number" && res.statusCode >= 400) {
        throw new Error(`BaeToon HTTP ${res.statusCode}`);
      }
      const list = this._parseTitleCards(res.body);
      return { list, hasNextPage: list.length >= 10 };
    },

    async getLatestUpdates(ctx, page) {
      const p = Math.max(1, Number(page) || 1);
      const res = await ctx.client.get(
        `${this.baseUrl}/latest-updates?page=${p}`,
        this._headers()
      );
      if (res && typeof res.statusCode === "number" && res.statusCode >= 400) {
        throw new Error(`BaeToon HTTP ${res.statusCode}`);
      }
      const list = this._parseTitleCards(res.body);
      return { list, hasNextPage: list.length >= 10 };
    },

    async search(ctx, query, page) {
      const p = Math.max(1, Number(page) || 1);
      const q = String(query || "").trim();
      const url = `${this.baseUrl}/search?q=${encodeURIComponent(q)}&page=${p}`;
      const res = await ctx.client.get(url, this._headers());
      if (res && typeof res.statusCode === "number" && res.statusCode >= 400) {
        throw new Error(`BaeToon HTTP ${res.statusCode}`);
      }
      const list = this._parseTitleCards(res.body);
      return { list, hasNextPage: list.length >= 15 };
    },

    async getDetail(ctx, url) {
      const res = await ctx.client.get(url, this._headers());
      if (res && typeof res.statusCode === "number" && res.statusCode >= 400) {
        throw new Error(`BaeToon detail HTTP ${res.statusCode}`);
      }
      const html = String(res.body || "");
      const unesc = html.replace(/\\"/g, '"').replace(/\\\\/g, "\\");

      const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
      const ogTitleMatch = html.match(
        /<meta\b[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["']/i
      );
      const name = this._decodeEntities(
        (h1Match ? h1Match[1].replace(/<[^>]+>/g, " ") : "") ||
          (ogTitleMatch ? ogTitleMatch[1].replace(/\s*[-|]\s*BaeToon.*$/i, "") : "") ||
          "BaeToon"
      );

      const ogDescMatch = html.match(
        /<meta\b[^>]*property=["']og:description["'][^>]*content=["']([^"']+)["']/i
      );
      const description = ogDescMatch ? this._decodeEntities(ogDescMatch[1]) : "";

      const ogImgMatch = html.match(
        /<meta\b[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["']/i
      );
      const imageUrl = ogImgMatch ? ogImgMatch[1] : "";

      const byChapterKey = new Map();
      const chRe =
        /\{"id":"([a-f0-9]+)","title":"([^"]+)","href":"(\/chapter-detail\/[a-f0-9]+)"[^}]*\}/g;
      let m;
      while ((m = chRe.exec(unesc)) !== null) {
        let obj;
        try {
          obj = JSON.parse(m[0]);
        } catch (_) {
          obj = { id: m[1], title: m[2], href: m[3] };
        }
        const lang = String(obj.lang || "EN").toUpperCase();
        if (lang && lang !== "EN" && lang !== "ENGLISH") continue;
        const pagesCount = Number(obj.pagesCount);
        if (Number.isFinite(pagesCount) && pagesCount === 0) continue;

        const chTitle = this._decodeEntities(obj.title || m[2]).replace(/^C\.\s*/i, "Chapter ");
        const numMatch = chTitle.match(/(\d+(?:\.\d+)?)/);
        const num = numMatch ? parseFloat(numMatch[1]) : NaN;
        const dedupeKey = Number.isFinite(num) ? `num:${num}` : `title:${chTitle.toLowerCase()}`;
        const dateUpload = obj.datetime ? `${Date.parse(obj.datetime) || ""}` : "";
        const scanlator = obj.sourceName ? `BaeToon (${obj.sourceName})` : "BaeToon";

        const candidate = {
          num,
          pagesCount: Number.isFinite(pagesCount) ? pagesCount : 0,
          name: chTitle,
          url: `${this.baseUrl}${obj.href || m[3]}`,
          dateUpload,
          scanlator,
        };

        const existing = byChapterKey.get(dedupeKey);
        if (!existing || candidate.pagesCount > existing.pagesCount) {
          byChapterKey.set(dedupeKey, candidate);
        }
      }

      const chapters = Array.from(byChapterKey.values())
        .sort((a, b) => {
          if (Number.isFinite(a.num) && Number.isFinite(b.num)) return b.num - a.num;
          if (Number.isFinite(a.num)) return -1;
          if (Number.isFinite(b.num)) return 1;
          return 0;
        })
        .map(({ name: chName, url: chUrl, dateUpload, scanlator }) => ({
          name: chName,
          url: chUrl,
          dateUpload,
          scanlator,
        }));

      return {
        name,
        imageUrl,
        description,
        author: "",
        artist: "",
        status: 5,
        genre: [],
        chapters,
        _diag:
          chapters.length === 0
            ? `HTTP ${res && res.statusCode ? res.statusCode : "?"}, htmlLen=${html.length}`
            : "",
      };
    },

    async getPageList(ctx, url) {
      const res = await ctx.client.get(url, this._headers());
      if (res && typeof res.statusCode === "number" && res.statusCode >= 400) {
        throw new Error(`BaeToon chapter HTTP ${res.statusCode}`);
      }
      const html = String(res.body || "");
      const unesc = html.replace(/\\"/g, '"').replace(/\\\\/g, "\\");
      const pages = [];
      const seen = new Set();
      const headers = { Referer: `${this.baseUrl}/` };

      // BaeToon SSR only renders the first ~2 <img> tags; all chapter pages live in __next_f JSON
      const storageRe =
        /(https?:\/\/[^"'\s\\<>]+\/(?:storage|chapters?)\/[^"'\s\\<>]+\.(?:webp|jpg|jpeg|png)(?:\?[^"'\s\\<>]*)?)/gi;
      let m;
      while ((m = storageRe.exec(unesc)) !== null) {
        const imgUrl = m[1];
        if (/\/covers?\//i.test(imgUrl)) continue;
        if (seen.has(imgUrl)) continue;
        seen.add(imgUrl);
        pages.push({ url: imgUrl, headers });
      }

      if (pages.length === 0) {
        const imgRe =
          /<img\b[^>]*src=["'](https?:\/\/[^"']+\.(?:webp|jpg|jpeg|png)(?:\?[^"']*)?)["'][^>]*>/gi;
        while ((m = imgRe.exec(html)) !== null) {
          const imgUrl = m[1];
          if (/cover|og_image|favicon|logo|avatar/i.test(imgUrl)) continue;
          if (seen.has(imgUrl)) continue;
          seen.add(imgUrl);
          pages.push({ url: imgUrl, headers });
        }
      }

      return pages;
    },
  },
];
