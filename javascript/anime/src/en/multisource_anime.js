const mangayomiSources = [{
  "id": 901001,
  "name": "MultiSource Anime",
  "lang": "en",
  "baseUrl": "https://multisource.local",
  "apiUrl": "",
  "iconUrl": "https://raw.githubusercontent.com/RyanYuuki/AnymeX/main/logo.png",
  "typeSource": "single",
  "itemType": 1,
  "isManga": false,
  "isNsfw": false,
  "version": "0.1.2",
  "dateFormat": "",
  "dateFormatLocale": "",
  "pkgPath": "anime/src/en/multisource_anime.js",
  "appMinVerReq": "0.5.0"
}];

/**
 * Shared Multi-Source Engine for AnymeX / Mangayomi JS Extensions (iOS-native)
 *
 * Design:
 * - Each registered source implements a small adapter contract:
 *     { id, name, baseUrl, lang, enabledByDefault?, headers?,
 *       getPopular(ctx, page), getLatestUpdates(ctx, page),
 *       search(ctx, query, page, filters), getDetail(ctx, url),
 *       getVideoList?(ctx, url), getPageList?(ctx, url), getHtmlContent?(ctx, name, url) }
 * - Users choose active sources in AnymeX via:
 *     1) Extension Settings (getSourcePreferences -> MultiSelect + Primary Source + Custom JSON)
 *     2) Search Filter Sheet (getFilterList -> Source selector)
 * - Every returned media/chapter/episode link is namespaced as `src::<sourceId>::<rawUrl>`
 *   so getDetail / getVideoList / getPageList / getHtmlContent automatically route
 *   back to the exact source that produced the item.
 */

const LINK_PREFIX = "src::";

function encodeSourceLink(sourceId, rawUrl) {
  if (!rawUrl) return "";
  if (rawUrl.startsWith(LINK_PREFIX)) return rawUrl;
  return `${LINK_PREFIX}${sourceId}::${rawUrl}`;
}

function decodeSourceLink(encoded) {
  if (!encoded || !encoded.startsWith(LINK_PREFIX)) {
    return { sourceId: null, url: encoded || "" };
  }
  const rest = encoded.slice(LINK_PREFIX.length);
  const sep = rest.indexOf("::");
  if (sep === -1) {
    return { sourceId: null, url: encoded };
  }
  return {
    sourceId: rest.slice(0, sep),
    url: rest.slice(sep + 2),
  };
}

function resolveUrl(baseUrl, href) {
  if (!href) return "";
  if (href.startsWith("http://") || href.startsWith("https://")) return href;
  if (href.startsWith("//")) return `https:${href}`;
  const cleanBase = (baseUrl || "").replace(/\/+$/, "");
  const cleanHref = href.startsWith("/") ? href : `/${href}`;
  return `${cleanBase}${cleanHref}`;
}

/**
 * Builds a declarative CSS-selector scraper adapter from a JSON config.
 * Allows users to add custom sources directly inside AnymeX Extension Settings
 * without editing JavaScript!
 */
function createDeclarativeAdapter(cfg) {
  const baseUrl = (cfg.baseUrl || "").replace(/\/+$/, "");
  const defaultHeaders = Object.assign(
    {
      Referer: `${baseUrl}/`,
      "User-Agent":
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
    },
    cfg.headers || {}
  );

  function parseList(html, sel) {
    const doc = new Document(html);
    const cards = doc.select(sel.item);
    const list = [];
    for (const card of cards) {
      const titleEl = sel.title ? card.selectFirst(sel.title) : card;
      const linkEl = sel.link ? card.selectFirst(sel.link) : card;
      const imgEl = sel.image ? card.selectFirst(sel.image) : null;
      const name = titleEl ? titleEl.text.trim() : "";
      const rawLink = linkEl ? linkEl.attr(sel.linkAttr || "href") : "";
      const imageUrl = imgEl
        ? imgEl.attr(sel.imageAttr || "src") || imgEl.attr("data-src") || ""
        : "";
      if (name && rawLink) {
        list.push({
          name,
          link: resolveUrl(baseUrl, rawLink),
          imageUrl: imageUrl ? resolveUrl(baseUrl, imageUrl) : "",
        });
      }
    }
    const hasNextPage = sel.nextPage ? doc.select(sel.nextPage).length > 0 : false;
    return { list, hasNextPage };
  }

  return {
    id: cfg.id,
    name: cfg.name || cfg.id,
    baseUrl,
    lang: cfg.lang || "en",
    enabledByDefault: cfg.enabledByDefault !== false,
    headers: defaultHeaders,

    async getPopular(ctx, page) {
      if (!cfg.popularUrl || !cfg.listSelectors) return { list: [], hasNextPage: false };
      const url = resolveUrl(baseUrl, cfg.popularUrl.replace("{page}", `${page}`));
      const res = await ctx.client.get(url, defaultHeaders);
      return parseList(res.body, cfg.listSelectors);
    },

    async getLatestUpdates(ctx, page) {
      if (!cfg.latestUrl || !cfg.listSelectors) return { list: [], hasNextPage: false };
      const url = resolveUrl(baseUrl, cfg.latestUrl.replace("{page}", `${page}`));
      const res = await ctx.client.get(url, defaultHeaders);
      return parseList(res.body, cfg.listSelectors);
    },

    async search(ctx, query, page) {
      if (!cfg.searchUrl || !cfg.listSelectors) return { list: [], hasNextPage: false };
      const url = resolveUrl(
        baseUrl,
        cfg.searchUrl
          .replace("{query}", encodeURIComponent(query || ""))
          .replace("{page}", `${page}`)
      );
      const res = await ctx.client.get(url, defaultHeaders);
      return parseList(res.body, cfg.searchSelectors || cfg.listSelectors);
    },

    async getDetail(ctx, url) {
      const res = await ctx.client.get(url, defaultHeaders);
      const doc = new Document(res.body);
      const s = cfg.detailSelectors || {};
      const title = s.title ? (doc.selectFirst(s.title)?.text || "").trim() : "";
      const description = s.description
        ? (doc.selectFirst(s.description)?.text || "").trim()
        : "";
      const author = s.author ? (doc.selectFirst(s.author)?.text || "").trim() : "";
      const imageEl = s.image ? doc.selectFirst(s.image) : null;
      const imageUrl = imageEl
        ? resolveUrl(baseUrl, imageEl.attr(s.imageAttr || "src") || imageEl.attr("data-src") || "")
        : "";
      const genre = s.genre ? doc.select(s.genre).map((e) => e.text.trim()).filter(Boolean) : [];
      const chapters = [];
      if (s.chapterItem) {
        for (const ch of doc.select(s.chapterItem)) {
          const chNameEl = s.chapterName ? ch.selectFirst(s.chapterName) : ch;
          const chLinkEl = s.chapterLink ? ch.selectFirst(s.chapterLink) : ch;
          const chName = chNameEl ? chNameEl.text.trim() : "";
          const chUrl = chLinkEl ? chLinkEl.attr(s.chapterLinkAttr || "href") : "";
          if (chName && chUrl) {
            chapters.push({
              name: chName,
              url: resolveUrl(baseUrl, chUrl),
              scanlator: cfg.name || cfg.id,
            });
          }
        }
      }
      return {
        name: title,
        description,
        author,
        imageUrl,
        genre,
        status: 5,
        chapters,
      };
    },

    async getPageList(ctx, url) {
      const res = await ctx.client.get(url, defaultHeaders);
      const doc = new Document(res.body);
      const s = cfg.pageSelectors || {};
      if (!s.image) return [];
      return doc
        .select(s.image)
        .map((img) => {
          const src = img.attr(s.imageAttr || "src") || img.attr("data-src") || "";
          return src ? { url: resolveUrl(baseUrl, src.trim()), headers: defaultHeaders } : null;
        })
        .filter(Boolean);
    },

    async getVideoList(ctx, url) {
      const res = await ctx.client.get(url, defaultHeaders);
      const doc = new Document(res.body);
      const s = cfg.videoSelectors || {};
      if (!s.video) return [];
      return doc
        .select(s.video)
        .map((el, idx) => {
          const src = el.attr(s.videoAttr || "src") || "";
          if (!src) return null;
          const fullUrl = resolveUrl(baseUrl, src.trim());
          return {
            url: fullUrl,
            originalUrl: fullUrl,
            quality: `${cfg.name || cfg.id} - Stream ${idx + 1}`,
            headers: defaultHeaders,
          };
        })
        .filter(Boolean);
    },

    async getHtmlContent(ctx, _name, url) {
      const res = await ctx.client.get(url, defaultHeaders);
      const doc = new Document(res.body);
      const s = cfg.novelSelectors || {};
      const container = s.content ? doc.selectFirst(s.content) : doc.selectFirst("article, main, body");
      return container ? container.outerHtml || container.text : res.body;
    },
  };
}

/**
 * Base MProvider subclass that dispatches across user-selected sources.
 */
class MultiSourceProvider extends MProvider {
  constructor(mediaKind, builtInSources) {
    super();
    this.mediaKind = mediaKind; // 'anime' | 'manga' | 'novel'
    this.builtInSources = builtInSources;
    this._client = null;
    this._prefs = null;
  }

  get client() {
    if (!this._client) this._client = new Client();
    return this._client;
  }

  get prefs() {
    if (!this._prefs) this._prefs = new SharedPreferences();
    return this._prefs;
  }

  get prefPrefix() {
    return `anymex_ms_${this.mediaKind}`;
  }

  get supportsLatest() {
    return true;
  }

  getHeaders(_url) {
    return {};
  }

  safePrefGet(key, fallback) {
    try {
      const val = this.prefs.get(key);
      return val === null || val === undefined ? fallback : val;
    } catch (_err) {
      return fallback;
    }
  }

  getAllSources() {
    const sources = [...this.builtInSources];
    const customJson = this.safePrefGet(`${this.prefPrefix}_custom_sources`, "");
    if (customJson && typeof customJson === "string" && customJson.trim().length > 0) {
      try {
        const parsed = JSON.parse(customJson);
        const list = Array.isArray(parsed) ? parsed : [parsed];
        for (const item of list) {
          if (item && item.id && item.baseUrl) {
            sources.push(createDeclarativeAdapter(item));
          }
        }
      } catch (err) {
        console.log(`[MultiSource:${this.mediaKind}] Invalid custom_sources JSON: ${err}`);
      }
    }
    return sources;
  }

  getEnabledSources(filterSourceId) {
    const all = this.getAllSources();
    if (filterSourceId && filterSourceId !== "all") {
      const match = all.find((s) => s.id === filterSourceId);
      return match ? [match] : all;
    }

    const enabledIds = this.safePrefGet(`${this.prefPrefix}_enabled_sources`, null);
    if (Array.isArray(enabledIds) && enabledIds.length > 0) {
      const filtered = all.filter((s) => enabledIds.includes(s.id));
      if (filtered.length > 0) return filtered;
    }

    return all.filter((s) => s.enabledByDefault !== false);
  }

  getBrowseSources() {
    const enabled = this.getEnabledSources();
    const browseMode = this.safePrefGet(`${this.prefPrefix}_browse_source`, "all");
    if (browseMode && browseMode !== "all") {
      const match = enabled.find((s) => s.id === browseMode);
      if (match) return [match];
    }
    return enabled;
  }

  getTagPrefixEnabled() {
    const val = this.safePrefGet(`${this.prefPrefix}_tag_source_name`, true);
    return Boolean(val);
  }

  getSourceById(sourceId) {
    const all = this.getAllSources();
    return all.find((s) => s.id === sourceId) || all[0];
  }

  createContext() {
    return {
      client: this.client,
      prefs: this.prefs,
      safePrefGet: (key, fallback) => this.safePrefGet(key, fallback),
      resolveUrl,
    };
  }

  tagItems(source, items) {
    const showTag = this.getTagPrefixEnabled();
    return (items || []).map((item) => ({
      name: showTag ? `[${source.name}] ${item.name}` : item.name,
      link: encodeSourceLink(source.id, item.link || item.url),
      imageUrl: item.imageUrl || "",
    }));
  }

  async runAcrossSources(sources, fn) {
    const ctx = this.createContext();
    const combined = [];
    let hasNextPage = false;

    for (const src of sources) {
      try {
        const res = await fn(src, ctx);
        if (res && Array.isArray(res.list)) {
          combined.push(...this.tagItems(src, res.list));
        }
        if (res && res.hasNextPage) {
          hasNextPage = true;
        }
      } catch (err) {
        console.log(`[MultiSource:${this.mediaKind}] Source "${src.id}" failed: ${err}`);
      }
    }

    return { list: combined, hasNextPage };
  }

  async getPopular(page) {
    const sources = this.getBrowseSources();
    return this.runAcrossSources(sources, (src, ctx) => src.getPopular(ctx, page));
  }

  async getLatestUpdates(page) {
    const sources = this.getBrowseSources();
    return this.runAcrossSources(sources, (src, ctx) => src.getLatestUpdates(ctx, page));
  }

  async search(query, page, filters) {
    let filterSourceId = "all";
    if (Array.isArray(filters) && filters.length > 0) {
      const srcFilter = filters.find((f) => f && f.name === "Source");
      if (srcFilter && Array.isArray(srcFilter.values)) {
        const selected = srcFilter.values[srcFilter.state];
        if (selected && selected.value) {
          filterSourceId = selected.value;
        }
      }
    }

    const sources = this.getEnabledSources(filterSourceId);
    return this.runAcrossSources(sources, (src, ctx) =>
      src.search(ctx, query, page, filters)
    );
  }

  async getDetail(encodedUrl) {
    const { sourceId, url } = decodeSourceLink(encodedUrl);
    const src = this.getSourceById(sourceId);
    const ctx = this.createContext();
    const detail = await src.getDetail(ctx, url);

    const chapters = (detail.chapters || []).map((ch) => ({
      name: ch.name,
      url: encodeSourceLink(src.id, ch.url),
      dateUpload: ch.dateUpload || "",
      scanlator: ch.scanlator || src.name,
    }));

    return {
      name: detail.name || "",
      imageUrl: detail.imageUrl || "",
      description: detail.description || "",
      author: detail.author || "",
      artist: detail.artist || "",
      status: detail.status ?? 5,
      genre: detail.genre || [],
      chapters,
    };
  }

  async getPageList(encodedUrl) {
    const { sourceId, url } = decodeSourceLink(encodedUrl);
    const src = this.getSourceById(sourceId);
    if (!src.getPageList) return [];
    return src.getPageList(this.createContext(), url);
  }

  async getVideoList(encodedUrl) {
    const { sourceId, url } = decodeSourceLink(encodedUrl);
    const src = this.getSourceById(sourceId);
    if (!src.getVideoList) return [];
    return src.getVideoList(this.createContext(), url);
  }

  async getHtmlContent(name, encodedUrl) {
    const { sourceId, url } = decodeSourceLink(encodedUrl);
    const src = this.getSourceById(sourceId);
    if (!src.getHtmlContent) return "";
    return src.getHtmlContent(this.createContext(), name, url);
  }

  getFilterList() {
    const all = this.getAllSources();
    const options = [{ type_name: "SelectOption", name: "All Enabled Sources", value: "all" }];
    for (const src of all) {
      options.push({
        type_name: "SelectOption",
        name: src.name,
        value: src.id,
      });
    }
    return [
      {
        type_name: "SelectFilter",
        name: "Source",
        state: 0,
        values: options,
      },
    ];
  }

  getSourcePreferences() {
    // IMPORTANT: Never call SharedPreferences.get() inside getSourcePreferences().
    // AnymeX's JsPreferences resolves uninitialized keys by invoking getSourcePreferences(),
    // so calling prefs.get() here triggers infinite recursion and crashes on iOS.
    const all = this.builtInSources;
    const entries = all.map((s) => s.name);
    const entryValues = all.map((s) => s.id);
    const defaultEnabled = all
      .filter((s) => s.enabledByDefault !== false)
      .map((s) => s.id);

    return [
      {
        key: `${this.prefPrefix}_enabled_sources`,
        multiSelectListPreference: {
          title: "Enabled Sources",
          summary: "Choose which sources this extension scrapes",
          entries,
          entryValues,
          values: defaultEnabled,
        },
      },
      {
        key: `${this.prefPrefix}_browse_source`,
        listPreference: {
          title: "Browse / Popular Source",
          summary: "Aggregate all enabled sources or browse a single primary source",
          valueIndex: 0,
          entries: ["All Enabled Sources", ...entries],
          entryValues: ["all", ...entryValues],
        },
      },
      {
        key: `${this.prefPrefix}_tag_source_name`,
        switchPreferenceCompat: {
          title: "Show Source Tag on Titles",
          summary: "Prefix titles with [Source Name] to distinguish results",
          value: true,
        },
      },
      {
        key: `${this.prefPrefix}_custom_sources`,
        editTextPreference: {
          title: "Custom Sources (JSON)",
          summary: "Optional JSON array of declarative CSS-selector source configs",
          value: "",
          dialogTitle: "Custom Sources JSON",
          dialogMessage:
            'Paste a JSON array of source objects with id, name, baseUrl, popularUrl, searchUrl, listSelectors, detailSelectors.',
          text: "",
        },
      },
      ...all.flatMap((s) => (Array.isArray(s.extraPreferences) ? s.extraPreferences : [])),
    ];
  }
}

/**
 * Built-in Anime Source Adapters
 *
 * Add your own anime sources here (either declarative CSS-selector configs via
 * createDeclarativeAdapter(...) or full custom JS adapter objects).
 *
 * Each adapter must return:
 *  - getPopular(ctx, page)            -> { list: [{ name, link, imageUrl }], hasNextPage }
 *  - getLatestUpdates(ctx, page)      -> { list: [{ name, link, imageUrl }], hasNextPage }
 *  - search(ctx, query, page, filters)-> { list: [{ name, link, imageUrl }], hasNextPage }
 *  - getDetail(ctx, url)              -> { name, imageUrl, description, author, status, genre, chapters: [{ name, url, dateUpload?, scanlator? }] }
 *  - getVideoList(ctx, url)           -> [{ url, originalUrl, quality, headers? }]
 */

function mapReanimeStatus(status) {
  const s = (status || "").toLowerCase();
  if (s === "releasing" || s === "ongoing") return 0;
  if (s === "finished" || s === "completed") return 1;
  if (s === "hiatus" || s === "on_hiatus") return 2;
  if (s === "cancelled" || s === "canceled") return 3;
  if (s === "not_yet_released" || s === "upcoming") return 4;
  return 5;
}

function pickReanimeTitle(titleObj) {
  if (!titleObj) return "Untitled";
  if (typeof titleObj === "string") return titleObj;
  return (
    titleObj.english ||
    titleObj.user_preferred ||
    titleObj.romaji ||
    titleObj.native ||
    "Untitled"
  );
}

function pickReanimeCover(coverObj) {
  if (!coverObj) return "";
  if (typeof coverObj === "string") return coverObj;
  return coverObj.extra_large || coverObj.large || coverObj.medium || "";
}

const ANIME_SOURCES = [
  {
    id: "reanime",
    name: "Re:ANIME",
    baseUrl: "https://reanime.cz",
    lang: "en",
    enabledByDefault: true,
    extraPreferences: [
      {
        key: "anymex_ms_anime_reanime_api_url",
        editTextPreference: {
          title: "Re:ANIME Stream Resolver API URL",
          summary:
            "Optional self-hosted ReAnime.to-API URL (e.g. https://your-app.up.railway.app) to resolve flixcloud embeds to direct .m3u8 + subtitles",
          value: "",
          dialogTitle: "Re:ANIME Resolver API URL",
          dialogMessage:
            "Enter the base URL of your self-hosted ReAnime.to-API instance (without trailing slash).",
          text: "",
        },
      },
    ],

    _headers() {
      return {
        Referer: `${this.baseUrl}/`,
        Accept: "application/json",
        "User-Agent":
          "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
      };
    },

    _mapCard(item) {
      return {
        name: pickReanimeTitle(item.title),
        link: `${this.baseUrl}/api/v1/anime/${encodeURIComponent(item.anime_id)}`,
        imageUrl: pickReanimeCover(item.cover_image),
      };
    },

    async getPopular(ctx, page) {
      const p = Math.max(1, Number(page) || 1);
      if (p === 1) {
        const res = await ctx.client.get(`${this.baseUrl}/api/v1/home`, this._headers());
        const data = JSON.parse(res.body);
        const trending = Array.isArray(data.trending) ? data.trending : [];
        return {
          list: trending.map((item) => this._mapCard(item)),
          hasNextPage: true,
        };
      }
      const limit = 20;
      const offset = (p - 2) * limit;
      const res = await ctx.client.get(
        `${this.baseUrl}/api/v1/search?q=&limit=${limit}&offset=${offset}`,
        this._headers()
      );
      const data = JSON.parse(res.body);
      const results = Array.isArray(data.results) ? data.results : [];
      return {
        list: results.map((item) => this._mapCard(item)),
        hasNextPage: results.length === limit,
      };
    },

    async getLatestUpdates(ctx, page) {
      if ((Number(page) || 1) > 1) {
        return { list: [], hasNextPage: false };
      }
      const res = await ctx.client.get(`${this.baseUrl}/api/v1/home`, this._headers());
      const data = JSON.parse(res.body);
      const latest = Array.isArray(data.latest_aired) ? data.latest_aired : [];
      return {
        list: latest.map((item) => this._mapCard(item)),
        hasNextPage: false,
      };
    },

    async search(ctx, query, page) {
      const limit = 20;
      const offset = (Math.max(1, Number(page) || 1) - 1) * limit;
      const q = encodeURIComponent(query || "");
      const res = await ctx.client.get(
        `${this.baseUrl}/api/v1/search?q=${q}&limit=${limit}&offset=${offset}`,
        this._headers()
      );
      const data = JSON.parse(res.body);
      const results = Array.isArray(data.results) ? data.results : [];
      return {
        list: results.map((item) => this._mapCard(item)),
        hasNextPage: results.length === limit,
      };
    },

    async getDetail(ctx, url) {
      const res = await ctx.client.get(url, this._headers());
      const anime = JSON.parse(res.body);
      const slug = anime.anime_id;
      const anilistId = anime.anilist_id || 0;
      const malId = anime.mal_id || 0;
      const tmdbId = anime.themoviedb_id || 0;
      const tmdbSeason = anime.external_seasons?.tmdb ?? 1;

      // Fetch episodes via paginated REST endpoint
      const limit = 200;
      let offset = 0;
      let totalPages = 1;
      let pageNum = 0;
      const rawEpisodes = [];

      while (pageNum < totalPages && pageNum < 15) {
        const epRes = await ctx.client.get(
          `${this.baseUrl}/api/v1/anime/${encodeURIComponent(slug)}/episodes?limit=${limit}&offset=${offset}`,
          this._headers()
        );
        const epData = JSON.parse(epRes.body);
        if (Array.isArray(epData.data)) {
          rawEpisodes.push(...epData.data);
        }
        totalPages = Number(epData.totalPages) || 1;
        offset += limit;
        pageNum += 1;
      }

      const chapters = rawEpisodes.map((ep) => {
        const epNum = ep.episode_number ?? ep.number ?? 1;
        const epTitle = ep.title ? `Ep. ${epNum}: ${ep.title}` : `Episode ${epNum}`;
        const params = [];
        if (malId) params.push(`mal=${malId}`);
        if (!anilistId && tmdbId) {
          params.push(`tmdb=${tmdbId}`);
          params.push(`season=${tmdbSeason}`);
        }
        const qs = params.length ? `?${params.join("&")}` : "";
        const dateUpload = ep.aired ? `${Date.parse(ep.aired) || ""}` : "";
        const langTags = [ep.subbed ? "SUB" : "", ep.dubbed ? "DUB" : ""]
          .filter(Boolean)
          .join("/");

        return {
          name: epTitle,
          url: `${this.baseUrl}/api/flix/${anilistId}/${epNum}${qs}`,
          dateUpload,
          scanlator: langTags ? `Re:ANIME (${langTags})` : "Re:ANIME",
        };
      });

      const studioNames = Array.isArray(anime.studios)
        ? anime.studios.map((s) => s.name || s).filter(Boolean).join(", ")
        : "";

      const cleanDesc = (anime.description || "")
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<[^>]+>/g, "")
        .trim();

      return {
        name: pickReanimeTitle(anime.title),
        imageUrl: pickReanimeCover(anime.cover_image),
        description: cleanDesc,
        author: studioNames,
        status: mapReanimeStatus(anime.status),
        genre: Array.isArray(anime.genres) ? anime.genres : [],
        chapters,
      };
    },

    async getVideoList(ctx, url) {
      const res = await ctx.client.get(url, this._headers());
      const data = JSON.parse(res.body);
      const servers = Array.isArray(data.servers) ? data.servers : [];

      const resolverBase = (
        ctx.safePrefGet ? ctx.safePrefGet("anymex_ms_anime_reanime_api_url", "") : ""
      )
        .toString()
        .trim()
        .replace(/\/+$/, "");

      if (resolverBase) {
        const videos = [];
        for (const s of servers) {
          if (!s || !s.dataLink) continue;
          const audioType = (s.dataType || "sub").toUpperCase();
          const label = `${s.serverName || "Server"} (${audioType})`;
          try {
            const resolveUrl = `${resolverBase}/stream/from-link?link=${encodeURIComponent(
              s.dataLink
            )}`;
            const streamRes = await ctx.client.get(resolveUrl, {
              Accept: "application/json",
            });
            const streamData = JSON.parse(streamRes.body);
            if (streamData && streamData.url) {
              const subtitles = Array.isArray(streamData.subtitles)
                ? streamData.subtitles
                    .filter((sub) => sub && sub.url)
                    .map((sub) => ({
                      file: sub.url,
                      label: sub.language || "Subtitle",
                    }))
                : [];
              videos.push({
                url: streamData.url,
                originalUrl: streamData.url,
                quality: label,
                headers: {
                  Referer: `${this.baseUrl}/`,
                },
                subtitles,
              });
            }
          } catch (err) {
            console.log(`[Re:ANIME] Resolver failed for ${label}: ${err}`);
          }
        }
        if (videos.length > 0) return videos;
      }

      return servers
        .filter((s) => s && s.dataLink)
        .map((s) => {
          const audioType = (s.dataType || "sub").toUpperCase();
          return {
            url: s.dataLink,
            originalUrl: s.dataLink,
            quality: `${s.serverName || "Server"} (${audioType})`,
            headers: {
              Referer: `${this.baseUrl}/`,
            },
          };
        });
    },
  },
  createDeclarativeAdapter({
    id: "anime_html_template",
    name: "Example HTML Anime Source",
    baseUrl: "https://example-anime.invalid",
    lang: "en",
    enabledByDefault: false,
    popularUrl: "/popular?page={page}",
    latestUrl: "/latest?page={page}",
    searchUrl: "/search?q={query}&page={page}",
    listSelectors: {
      item: "article.anime-card",
      title: ".title",
      link: "a",
      image: "img",
      nextPage: "a.next-page",
    },
    detailSelectors: {
      title: "h1.anime-title",
      description: ".synopsis",
      image: ".poster img",
      genre: ".genres a",
      chapterItem: ".episode-list li a",
      chapterName: "",
      chapterLink: "",
    },
    videoSelectors: {
      video: "video source",
      videoAttr: "src",
    },
  }),
  {
    id: "anime_json_template",
    name: "Example JSON API Anime Source",
    baseUrl: "https://api.example-anime.invalid",
    lang: "en",
    enabledByDefault: false,

    async getPopular(ctx, page) {
      const res = await ctx.client.get(`${this.baseUrl}/v1/popular?page=${page}`);
      const data = JSON.parse(res.body);
      return {
        list: (data.items || []).map((item) => ({
          name: item.title,
          link: `${this.baseUrl}/v1/anime/${item.id}`,
          imageUrl: item.cover || "",
        })),
        hasNextPage: Boolean(data.hasNextPage),
      };
    },

    async getLatestUpdates(ctx, page) {
      const res = await ctx.client.get(`${this.baseUrl}/v1/latest?page=${page}`);
      const data = JSON.parse(res.body);
      return {
        list: (data.items || []).map((item) => ({
          name: item.title,
          link: `${this.baseUrl}/v1/anime/${item.id}`,
          imageUrl: item.cover || "",
        })),
        hasNextPage: Boolean(data.hasNextPage),
      };
    },

    async search(ctx, query, page) {
      const res = await ctx.client.get(
        `${this.baseUrl}/v1/search?q=${encodeURIComponent(query)}&page=${page}`
      );
      const data = JSON.parse(res.body);
      return {
        list: (data.items || []).map((item) => ({
          name: item.title,
          link: `${this.baseUrl}/v1/anime/${item.id}`,
          imageUrl: item.cover || "",
        })),
        hasNextPage: Boolean(data.hasNextPage),
      };
    },

    async getDetail(ctx, url) {
      const res = await ctx.client.get(url);
      const data = JSON.parse(res.body);
      return {
        name: data.title || "",
        imageUrl: data.cover || "",
        description: data.description || "",
        author: data.studio || "",
        status: data.status ?? 5,
        genre: data.genres || [],
        chapters: (data.episodes || []).map((ep) => ({
          name: ep.title || `Episode ${ep.number}`,
          url: `${this.baseUrl}/v1/episodes/${ep.id}/streams`,
          dateUpload: ep.releasedAt ? `${ep.releasedAt}` : "",
        })),
      };
    },

    async getVideoList(ctx, url) {
      const res = await ctx.client.get(url);
      const data = JSON.parse(res.body);
      return (data.streams || []).map((s) => ({
        url: s.url,
        originalUrl: s.url,
        quality: s.quality || "Default",
        headers: s.headers || { Referer: `${this.baseUrl}/` },
      }));
    },
  },
];

class DefaultExtension extends MultiSourceProvider {
  constructor() {
    super("anime", ANIME_SOURCES);
  }
}
