/**
 * Built-in Novel Source Adapters
 *
 * Add your own light novel / web novel sources here. Each adapter returns:
 *  - getPopular(ctx, page)              -> { list: [{ name, link, imageUrl }], hasNextPage }
 *  - getLatestUpdates(ctx, page)        -> { list: [{ name, link, imageUrl }], hasNextPage }
 *  - search(ctx, query, page, filters)  -> { list: [{ name, link, imageUrl }], hasNextPage }
 *  - getDetail(ctx, url)                -> { name, imageUrl, description, author, status, genre, chapters: [{ name, url, dateUpload?, scanlator? }] }
 *  - getHtmlContent(ctx, name, url)     -> string (HTML content rendered by AnymeX novel reader)
 */

const NOVEL_SOURCES = [
  createDeclarativeAdapter({
    id: "novel_html_template",
    name: "Example HTML Novel Source",
    baseUrl: "https://example-novel.invalid",
    lang: "en",
    enabledByDefault: true,
    popularUrl: "/popular?page={page}",
    latestUrl: "/latest?page={page}",
    searchUrl: "/search?q={query}&page={page}",
    listSelectors: {
      item: "article.novel-card",
      title: ".novel-title",
      link: "a",
      image: "img",
      nextPage: "a.next",
    },
    detailSelectors: {
      title: "h1.novel-title",
      description: ".novel-summary",
      author: ".novel-author",
      image: ".novel-cover img",
      genre: ".novel-genres a",
      chapterItem: ".chapter-list li a",
      chapterName: "",
      chapterLink: "",
    },
    novelSelectors: {
      content: ".chapter-content",
    },
  }),
  {
    id: "novel_json_template",
    name: "Example JSON API Novel Source",
    baseUrl: "https://api.example-novel.invalid",
    lang: "en",
    enabledByDefault: true,

    async getPopular(ctx, page) {
      const res = await ctx.client.get(`${this.baseUrl}/v1/novels?sort=popular&page=${page}`);
      const data = JSON.parse(res.body);
      return {
        list: (data.items || []).map((item) => ({
          name: item.title,
          link: `${this.baseUrl}/v1/novels/${item.id}`,
          imageUrl: item.cover || "",
        })),
        hasNextPage: Boolean(data.hasNextPage),
      };
    },

    async getLatestUpdates(ctx, page) {
      const res = await ctx.client.get(`${this.baseUrl}/v1/novels?sort=latest&page=${page}`);
      const data = JSON.parse(res.body);
      return {
        list: (data.items || []).map((item) => ({
          name: item.title,
          link: `${this.baseUrl}/v1/novels/${item.id}`,
          imageUrl: item.cover || "",
        })),
        hasNextPage: Boolean(data.hasNextPage),
      };
    },

    async search(ctx, query, page) {
      const res = await ctx.client.get(
        `${this.baseUrl}/v1/novels/search?q=${encodeURIComponent(query)}&page=${page}`
      );
      const data = JSON.parse(res.body);
      return {
        list: (data.items || []).map((item) => ({
          name: item.title,
          link: `${this.baseUrl}/v1/novels/${item.id}`,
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
          url: `${this.baseUrl}/v1/chapters/${ch.id}`,
          dateUpload: ch.publishedAt ? `${ch.publishedAt}` : "",
        })),
      };
    },

    async getHtmlContent(ctx, name, url) {
      const res = await ctx.client.get(url);
      const data = JSON.parse(res.body);
      return `<h2>${data.title || name}</h2>${data.html || `<p>${data.text || ""}</p>`}`;
    },
  },
];
