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
