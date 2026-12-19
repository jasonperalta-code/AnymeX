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
    id: "mangadex",
    name: "MangaDex",
    baseUrl: "https://mangadex.org",
    apiUrl: "https://api.mangadex.org",
    lang: "en",
    enabledByDefault: true,

    _headers() {
      return {
        Accept: "application/json",
        "User-Agent": "AnymeX-MultiSource/0.1 (iOS)",
      };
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
        `&order%5BfollowedCount%5D=desc` +
        `&contentRating%5B%5D=safe&contentRating%5B%5D=suggestive`;
      const res = await ctx.client.get(url, this._headers());
      return this._mapList(JSON.parse(res.body));
    },

    async getLatestUpdates(ctx, page) {
      const limit = 20;
      const offset = (Math.max(1, Number(page) || 1) - 1) * limit;
      const url =
        `${this.apiUrl}/manga?limit=${limit}&offset=${offset}` +
        `&includes%5B%5D=cover_art` +
        `&order%5BlatestUploadedChapter%5D=desc` +
        `&contentRating%5B%5D=safe&contentRating%5B%5D=suggestive`;
      const res = await ctx.client.get(url, this._headers());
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
        `&order%5Brelevance%5D=desc` +
        `&contentRating%5B%5D=safe&contentRating%5B%5D=suggestive`;
      const res = await ctx.client.get(url, this._headers());
      return this._mapList(JSON.parse(res.body));
    },

    async getDetail(ctx, url) {
      const id = url.split("/").pop().split("?")[0];
      const detailUrl =
        `${this.apiUrl}/manga/${id}` +
        `?includes%5B%5D=author&includes%5B%5D=artist&includes%5B%5D=cover_art`;
      const res = await ctx.client.get(detailUrl, this._headers());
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

      // Fetch chapters (paginated up to 500 chapters)
      const chapters = [];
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
          `&contentRating%5B%5D=safe&contentRating%5B%5D=suggestive`;
        const feedRes = await ctx.client.get(feedUrl, this._headers());
        const feed = JSON.parse(feedRes.body);
        total = Number(feed.total) || 0;
        const rows = Array.isArray(feed.data) ? feed.data : [];

        for (const ch of rows) {
          const ca = ch.attributes || {};
          // Skip external-only chapters with 0 hosted pages
          if (ca.externalUrl && (!ca.pages || ca.pages === 0)) continue;
          const vol = ca.volume ? `Vol.${ca.volume} ` : "";
          const chNum = ca.chapter ? `Ch.${ca.chapter}` : "Oneshot";
          const chTitle = ca.title ? ` - ${ca.title}` : "";
          const chRels = Array.isArray(ch.relationships) ? ch.relationships : [];
          const groupRel = chRels.find(
            (r) => r.type === "scanlation_group" && r.attributes && r.attributes.name
          );
          const dateUpload = ca.publishAt ? `${Date.parse(ca.publishAt) || ""}` : "";

          chapters.push({
            name: `${vol}${chNum}${chTitle}`.trim(),
            url: `${this.apiUrl}/at-home/server/${ch.id}`,
            dateUpload,
            scanlator: groupRel ? groupRel.attributes.name : "MangaDex",
          });
        }

        offset += limit;
        fetches += 1;
      }

      return {
        name: pickMangaDexTitle(attrs),
        imageUrl: pickMangaDexCover(manga),
        description,
        author: authors.join(", "),
        artist: artists.join(", "),
        status: mapMangaDexStatus(attrs.status),
        genre,
        chapters,
      };
    },

    async getPageList(ctx, url) {
      const res = await ctx.client.get(url, this._headers());
      const data = JSON.parse(res.body);
      const baseUrl = data.baseUrl || "";
      const chapter = data.chapter || {};
      const hash = chapter.hash || "";
      const files = Array.isArray(chapter.data) ? chapter.data : [];
      const headers = { Referer: `${this.baseUrl}/` };

      return files.map((file) => ({
        url: `${baseUrl}/data/${hash}/${file}`,
        headers,
      }));
    },
  },
  createDeclarativeAdapter({
    id: "manga_html_template",
    name: "Example HTML Manga Source",
    baseUrl: "https://example-manga.invalid",
    lang: "en",
    enabledByDefault: false,
    popularUrl: "/popular/{page}",
    latestUrl: "/latest/{page}",
    searchUrl: "/search?q={query}&page={page}",
    listSelectors: {
      item: "div.manga-item",
      title: "h3.title",
      link: "a",
      image: "img",
      nextPage: "a.next",
    },
    detailSelectors: {
      title: "h1.manga-title",
      description: ".description",
      author: ".author",
      image: ".cover img",
      genre: ".tags a",
      chapterItem: ".chapter-list a",
      chapterName: "",
      chapterLink: "",
    },
    pageSelectors: {
      image: ".reader-pages img",
      imageAttr: "src",
    },
  }),
  {
    id: "manga_json_template",
    name: "Example JSON API Manga Source",
    baseUrl: "https://api.example-manga.invalid",
    lang: "en",
    enabledByDefault: false,

    async getPopular(ctx, page) {
      const res = await ctx.client.get(`${this.baseUrl}/v1/manga?sort=popular&page=${page}`);
      const data = JSON.parse(res.body);
      return {
        list: (data.items || []).map((item) => ({
          name: item.title,
          link: `${this.baseUrl}/v1/manga/${item.id}`,
          imageUrl: item.cover || "",
        })),
        hasNextPage: Boolean(data.hasNextPage),
      };
    },

    async getLatestUpdates(ctx, page) {
      const res = await ctx.client.get(`${this.baseUrl}/v1/manga?sort=latest&page=${page}`);
      const data = JSON.parse(res.body);
      return {
        list: (data.items || []).map((item) => ({
          name: item.title,
          link: `${this.baseUrl}/v1/manga/${item.id}`,
          imageUrl: item.cover || "",
        })),
        hasNextPage: Boolean(data.hasNextPage),
      };
    },

    async search(ctx, query, page) {
      const res = await ctx.client.get(
        `${this.baseUrl}/v1/manga/search?q=${encodeURIComponent(query)}&page=${page}`
      );
      const data = JSON.parse(res.body);
      return {
        list: (data.items || []).map((item) => ({
          name: item.title,
          link: `${this.baseUrl}/v1/manga/${item.id}`,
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
        author: data.author || "",
        status: data.status ?? 5,
        genre: data.genres || [],
        chapters: (data.chapters || []).map((ch) => ({
          name: ch.title || `Chapter ${ch.number}`,
          url: `${this.baseUrl}/v1/chapters/${ch.id}/pages`,
          dateUpload: ch.publishedAt ? `${ch.publishedAt}` : "",
        })),
      };
    },

    async getPageList(ctx, url) {
      const res = await ctx.client.get(url);
      const data = JSON.parse(res.body);
      return (data.pages || []).map((pageUrl) => ({
        url: pageUrl,
        headers: { Referer: `${this.baseUrl}/` },
      }));
    },
  },
];
