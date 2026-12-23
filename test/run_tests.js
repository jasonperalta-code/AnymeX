#!/usr/bin/env node
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");

/**
 * Minimal Mangayomi Document / Element mock for local testing of HTML scrapers.
 * Supports tag/class selectors like "article.anime-card", ".title", "a", "img", "video source".
 */
class MockElement {
  constructor(tag, attrs, innerHtml) {
    this.tag = tag.toLowerCase();
    this.attrs = attrs;
    this.innerHtml = innerHtml;
    this.outerHtml = `<${tag}>${innerHtml}</${tag}>`;
  }

  get text() {
    return this.innerHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  }

  attr(name) {
    return this.attrs[name] || "";
  }

  select(selector) {
    return new MockDocument(this.innerHtml).select(selector);
  }

  selectFirst(selector) {
    return this.select(selector)[0] || null;
  }
}

class MockDocument {
  constructor(html) {
    this.html = html || "";
  }

  select(selector) {
    // Handle descendant selectors by taking the last simple token for our mock fixtures
    const parts = selector.trim().split(/\s+/);
    const token = parts[parts.length - 1];
    const [tagPart, classPart] = token.split(".");
    const tagRegex = tagPart ? tagPart : "[a-zA-Z0-9]+";
    const re = new RegExp(
      `<(${tagRegex})([^>]*?)(?:\\/>|>([\\s\\S]*?)<\\/\\1>)`,
      "gi"
    );

    const results = [];
    let m;
    while ((m = re.exec(this.html)) !== null) {
      re.lastIndex = m.index + 1;
      const tag = m[1];
      const attrStr = m[2] || "";
      const inner = m[3] || "";
      const attrs = {};
      const attrRe = /([a-zA-Z0-9_-]+)=["']([^"']*)["']/g;
      let am;
      while ((am = attrRe.exec(attrStr)) !== null) {
        attrs[am[1]] = am[2];
      }
      if (classPart) {
        const classes = (attrs.class || "").split(/\s+/);
        if (!classes.includes(classPart)) continue;
      }
      results.push(new MockElement(tag, attrs, inner));
    }
    return results;
  }

  selectFirst(selector) {
    return this.select(selector)[0] || null;
  }
}

function loadExtensionBundle(relPath, mockResponses, initialPrefs) {
  const code = fs.readFileSync(path.join(ROOT, relPath), "utf8");
  const prefStore = Object.assign({}, initialPrefs || {});

  class MProvider {
    constructor() {
      this.source = {};
    }
  }

  class Client {
    async get(url) {
      if (!(url in mockResponses)) {
        throw new Error(`Unexpected GET ${url}`);
      }
      return { statusCode: 200, body: mockResponses[url] };
    }
    async post(url) {
      const postKey = `POST ${url}`;
      if (postKey in mockResponses) {
        return { statusCode: 200, body: mockResponses[postKey] };
      }
      if (url in mockResponses) {
        return { statusCode: 200, body: mockResponses[url] };
      }
      throw new Error(`Unexpected POST ${url}`);
    }
  }

  let extRef = null;
  let prefLookupDepth = 0;

  class SharedPreferences {
    get(key) {
      if (key in prefStore) return prefStore[key];
      prefLookupDepth += 1;
      if (prefLookupDepth > 2) {
        throw new Error(`Infinite recursion in SharedPreferences.get("${key}")`);
      }
      try {
        // Mirror AnymeX's getSourcePreferenceEntry(): uninitialized keys call getSourcePreferences()
        const defs = extRef.getSourcePreferences();
        const entry = defs.find((d) => d.key === key);
        if (!entry) return null;
        if (entry.listPreference) {
          return entry.listPreference.entryValues[entry.listPreference.valueIndex];
        }
        if (entry.switchPreferenceCompat) return entry.switchPreferenceCompat.value;
        if (entry.editTextPreference) return entry.editTextPreference.value;
        if (entry.multiSelectListPreference) return entry.multiSelectListPreference.values;
        return null;
      } finally {
        prefLookupDepth -= 1;
      }
    }
  }

  const sandbox = {
    MProvider,
    Client,
    Document: MockDocument,
    SharedPreferences,
    console,
    JSON,
    encodeURIComponent,
  };
  vm.createContext(sandbox);
  vm.runInContext(
    `${code}\n;globalThis.__ext = new DefaultExtension(); globalThis.__sources = mangayomiSources;`,
    sandbox
  );
  extRef = sandbox.__ext;

  return { ext: sandbox.__ext, meta: sandbox.__sources[0], prefStore, sandbox };
}

async function testAnimeBundle() {
  const mocks = {
    "https://kaa.al/api/show/popular?page=1": JSON.stringify({
      page_count: 1,
      result: [{ slug: "frieren-1", title_en: "Frieren", poster: { hq: "frieren-hq" } }],
    }),
    "https://animeheaven.me/popular.php": `
      <a href="anime.php?abc12"><img src="image.php?img1" alt="Sky Odyssey"></a>
    `,
    "https://www.animegg.org/popular-series": `
      <a href="/series/star-blade">Star Blade</a>
    `,
    "https://www.animegg.org/series/star-blade": `
      <h1>Star Blade</h1>
      <p class="ptext">Space opera</p>
      <li><a class="anm_det_pop" href="/star-blade-episode-1"><strong>Star Blade Episode 1</strong><i class="anititle">Episode 1</i><span class="btn-subbed">SUB</span></a></li>
    `,
    "https://www.animegg.org/star-blade-episode-1": `
      <a data-toggle="tab" data-id="9001" data-mirror="Animegg" data-version="subbed"></a>
    `,
    "https://www.animegg.org/embed/9001": `
      <script>var videoSources = [{file: "/play/9001/video.mp4", label: "1080p", isBk: false}];</script>
    `,
  };

  // 1. Stale invalid template IDs automatically fall back to default working sources (KAA + AnimeHeaven + AnimeGG)
  const { ext, meta, prefStore } = loadExtensionBundle(
    "javascript/anime/src/en/multisource_anime.js",
    mocks,
    {
      anymex_ms_anime_enabled_sources_v5: ["anime_html_template", "anime_json_template"],
    }
  );
  assert.strictEqual(meta.itemType, 1);

  const prefs = ext.getSourcePreferences();
  assert.strictEqual(prefs.length, 13);
  assert.ok(prefs[0].multiSelectListPreference);
  assert.ok(prefs.some((p) => p.key === "anymex_ms_anime_preferred_quality"));
  assert.ok(prefs.some((p) => p.key === "anymex_ms_anime_reanime_api_url"));
  assert.ok(prefs.some((p) => p.key === "anymex_ms_anime_anivexa_api_url"));
  assert.ok(prefs.some((p) => p.key === "anymex_ms_anime_kwik_cookie"));
  assert.ok(prefs.some((p) => p.key === "anymex_ms_anime_subsplease_resolver_url"));

  const popAll = await ext.getPopular(1);
  assert.strictEqual(popAll.list.length, 3);
  assert.strictEqual(popAll.list[0].name, "Frieren");
  assert.strictEqual(popAll.list[1].name, "Sky Odyssey");
  assert.strictEqual(popAll.list[2].name, "Star Blade");

  // 2. User disables AnimeHeaven via preferences -> only AnimeGG is scraped
  prefStore["anymex_ms_anime_enabled_sources_v5"] = ["animegg"];
  const popOne = await ext.getPopular(1);
  assert.strictEqual(popOne.list.length, 1);
  assert.strictEqual(popOne.list[0].name, "Star Blade");

  // 3. Detail & VideoList route automatically back to animegg
  const detail = await ext.getDetail(popOne.list[0].link);
  assert.strictEqual(detail.name, "Star Blade");
  assert.strictEqual(detail.chapters.length, 1);

  // Prefixed / relative URLs (e.g. if AnymeX prepends baseUrl or '/') still resolve cleanly
  const detailPrefixed = await ext.getDetail(
    `https://multisource.local/${popOne.list[0].link}`
  );
  assert.strictEqual(detailPrefixed.name, "Star Blade");
  const detailSlash = await ext.getDetail(`/${popOne.list[0].link}`);
  assert.strictEqual(detailSlash.name, "Star Blade");

  const videos = await ext.getVideoList(detail.chapters[0].url);
  assert.strictEqual(videos.length, 1);
  assert.strictEqual(videos[0].url, "https://www.animegg.org/play/9001/video.mp4");
  console.log("PASS: Anime multi-source bundle");
}

async function testMangaBundleAndCustomJsonSource() {
  const customSources = [
    {
      id: "my_custom_manga",
      name: "My Custom Manga Site",
      baseUrl: "https://custom-manga.test",
      popularUrl: "/hot?p={page}",
      listSelectors: {
        item: "div.card",
        title: ".name",
        link: "a",
        image: "img",
      },
      detailSelectors: {
        title: "h1.heading",
        description: ".desc",
        chapterItem: ".ch a",
      },
      pageSelectors: {
        image: ".pages img",
      },
    },
  ];

  const mocks = {
    "https://custom-manga.test/hot?p=1": `
      <div class="card"><a href="/m/99"><span class="name">Blade Runner Manga</span><img src="/c/99.png" /></a></div>
    `,
    "https://custom-manga.test/m/99": `
      <h1 class="heading">Blade Runner Manga</h1>
      <div class="desc">Cyberpunk story</div>
      <div class="ch"><a href="/m/99/ch-1">Chapter 1</a></div>
    `,
    "https://custom-manga.test/m/99/ch-1": `
      <div class="pages"><img src="/p/1.jpg" /><img src="/p/2.jpg" /></div>
    `,
  };

  const { ext, meta } = loadExtensionBundle(
    "javascript/manga/src/en/multisource_manga.js",
    mocks,
    {
      anymex_ms_manga_custom_sources: JSON.stringify(customSources),
      anymex_ms_manga_enabled_sources_v5: ["my_custom_manga"],
    }
  );
  assert.strictEqual(meta.itemType, 0);

  const pop = await ext.getPopular(1);
  assert.strictEqual(pop.list.length, 1);
  assert.strictEqual(pop.list[0].name, "Blade Runner Manga");

  const detail = await ext.getDetail(pop.list[0].link);
  assert.strictEqual(detail.name, "Blade Runner Manga");
  assert.strictEqual(detail.chapters.length, 1);

  const pages = await ext.getPageList(detail.chapters[0].url);
  assert.strictEqual(pages.length, 2);
  assert.strictEqual(pages[0].url, "https://custom-manga.test/p/1.jpg");
  console.log("PASS: Manga bundle + runtime Custom JSON source");
}

async function testNovelBundleAndFilterOverride() {
  const mocks = {
    "https://api.example-novel.invalid/v1/novels/search?q=dragon&page=1": JSON.stringify({
      items: [{ id: "n7", title: "Dragon Heir", cover: "" }],
      hasNextPage: false,
    }),
    "https://api.example-novel.invalid/v1/novels/n7": JSON.stringify({
      title: "Dragon Heir",
      description: "Fantasy novel",
      author: "A. Author",
      chapters: [{ id: "c1", number: 1, title: "Prologue" }],
    }),
    "https://api.example-novel.invalid/v1/chapters/c1": JSON.stringify({
      title: "Prologue",
      html: "<p>Once upon a time...</p>",
    }),
  };

  const { ext, meta } = loadExtensionBundle(
    "javascript/novel/src/en/multisource_novel.js",
    mocks,
    {}
  );
  assert.strictEqual(meta.itemType, 2);

  // Use Search Filter sheet to pick only novel_json_template
  const filters = ext.getFilterList();
  const jsonIdx = filters[0].values.findIndex((v) => v.value === "novel_json_template");
  assert.ok(jsonIdx > 0);
  filters[0].state = jsonIdx;

  const searchRes = await ext.search("dragon", 1, filters);
  assert.strictEqual(searchRes.list.length, 1);

  const detail = await ext.getDetail(searchRes.list[0].link);
  assert.strictEqual(detail.chapters.length, 1);

  const html = await ext.getHtmlContent("Prologue", detail.chapters[0].url);
  assert.ok(html.includes("<p>Once upon a time...</p>"));
  console.log("PASS: Novel bundle + Search filter source override");
}

async function testReanimeApiResolver() {
  const flixLink = "https://flixcloud.cc/e/abc123?v=2";
  const resolverBase = "https://my-reanime-api.example";
  const mocks = {
    "https://reanime.cz/api/flix/21/1?mal=21": JSON.stringify({
      success: true,
      servers: [{ serverName: "HD-2", dataLink: flixLink, dataType: "sub" }],
    }),
    [`${resolverBase}/stream/from-link?link=${encodeURIComponent(flixLink)}`]: JSON.stringify({
      url: "https://fetch1.flixcloud.cc/_v7/vid123/master.m3u8?token=xyz",
      subtitles: [
        { url: "https://fetch1.flixcloud.cc/subs/en.vtt", language: "English", default: true },
      ],
    }),
  };

  const { ext } = loadExtensionBundle(
    "javascript/anime/src/en/multisource_anime.js",
    mocks,
    {
      anymex_ms_anime_reanime_api_url: `${resolverBase}/`,
    }
  );

  const videos = await ext.getVideoList("src::reanime::https://reanime.cz/api/flix/21/1?mal=21");
  assert.strictEqual(videos.length, 1);
  assert.strictEqual(
    videos[0].url,
    "https://fetch1.flixcloud.cc/_v7/vid123/master.m3u8?token=xyz"
  );
  assert.strictEqual(videos[0].quality, "HD-2 (SUB)");
  assert.strictEqual(videos[0].subtitles.length, 1);
  assert.strictEqual(videos[0].subtitles[0].file, "https://fetch1.flixcloud.cc/subs/en.vtt");
  assert.strictEqual(videos[0].subtitles[0].label, "English");
  console.log("PASS: Re:ANIME self-hosted ReAnime.to-API resolver");
}

async function testFlixCloudEncryptedManifest() {
  const resolverBase = "https://reanime-api.test";
  const flixLink = "https://flixcloud.cc/e/enc123?v=2";
  const manifestUrl = "https://fetch1.flixcloud.cc/_v7/enc123/master.m3u8?token=abc";
  const rawKey = Buffer.from("secret-flix-key", "utf8");
  const playlistKey = rawKey.toString("base64");
  const plainM3u8 = [
    "#EXTM3U",
    "#EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=1280x720",
    "https://fetch1.flixcloud.cc/_v7/enc123/720p/index.m3u8",
    "#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1920x1080",
    "https://fetch1.flixcloud.cc/_v7/enc123/1080p/index.m3u8",
  ].join("\n");

  const plainBytes = Buffer.from(plainM3u8, "utf8");
  const encBytes = Buffer.alloc(plainBytes.length);
  for (let i = 0; i < plainBytes.length; i++) {
    encBytes[i] = plainBytes[i] ^ rawKey[i % rawKey.length];
  }

  const mocks = {
    "https://reanime.cz/api/flix/21/2?mal=21": JSON.stringify({
      success: true,
      servers: [{ serverName: "HD-2", dataLink: flixLink, dataType: "sub" }],
    }),
    [`${resolverBase}/stream/from-link?link=${encodeURIComponent(flixLink)}`]: JSON.stringify({
      url: manifestUrl,
      playlistKey,
      subtitles: [],
    }),
    [manifestUrl]: encBytes.toString("base64"),
  };

  const { ext } = loadExtensionBundle(
    "javascript/anime/src/en/multisource_anime.js",
    mocks,
    {
      anymex_ms_anime_reanime_api_url: resolverBase,
    }
  );

  const videos = await ext.getVideoList("src::reanime::https://reanime.cz/api/flix/21/2?mal=21");
  assert.strictEqual(videos.length, 2);
  assert.strictEqual(
    videos[0].url,
    "https://fetch1.flixcloud.cc/_v7/enc123/1080p/index.m3u8"
  );
  assert.strictEqual(
    videos[1].url,
    "https://fetch1.flixcloud.cc/_v7/enc123/720p/index.m3u8"
  );
  assert.strictEqual(videos[0].originalUrl, manifestUrl);
  console.log("PASS: Re:ANIME FlixCloud encrypted manifest decryption");
}

async function testAnivexaApiSource() {
  const anivexaBase = "https://anivexa-api.test";
  const mocks = {
    [`${anivexaBase}/episodes/anihq/reanime/21`]: JSON.stringify({
      title: "One Piece",
      episodes: [
        {
          number: 1,
          provider: "anihq",
          audio: "sub",
          watchUrl: "/watch/anihq/21/sub/anihq-1",
        },
        {
          number: 1,
          provider: "reanime",
          audio: "dub",
          watchUrl: "/watch/reanime/21/dub/reanime-1",
        },
      ],
    }),
    [`${anivexaBase}/watch/anihq/21/sub/anihq-1`]: JSON.stringify({
      sources: [
        {
          url: "https://cdn.anihq.test/1/master.m3u8",
          quality: "1080p",
          headers: { Referer: "https://anihq.test/" },
        },
      ],
      subtitles: [{ url: "https://cdn.anihq.test/1/en.vtt", language: "English" }],
    }),
  };

  const { ext } = loadExtensionBundle(
    "javascript/anime/src/en/multisource_anime.js",
    mocks,
    {
      anymex_ms_anime_enabled_sources_v5: ["anivexa"],
      anymex_ms_anime_anivexa_api_url: anivexaBase,
      anymex_ms_anime_anivexa_providers: "anihq, reanime",
    }
  );

  const detail = await ext.getDetail("src::anivexa::https://anilist.co/anime/21");
  assert.strictEqual(detail.name, "One Piece");
  assert.strictEqual(detail.chapters.length, 2);
  assert.strictEqual(detail.chapters[0].name, "Episode 1 [anihq] (SUB)");

  const videos = await ext.getVideoList(detail.chapters[0].url);
  assert.strictEqual(videos.length, 1);
  assert.strictEqual(videos[0].url, "https://cdn.anihq.test/1/master.m3u8");
  assert.strictEqual(videos[0].quality, "1080p");
  assert.strictEqual(videos[0].subtitles[0].file, "https://cdn.anihq.test/1/en.vtt");
  console.log("PASS: Anivexa API source (/episodes + /watch)");
}

async function testAnivexaNestedProvidersAndReanimeFallback() {
  const anivexaBase = "https://anivexa-real.test";
  const manifestUrl = "https://fetch1.flixcloud.cc/_v7/nested1/master.m3u8?token=tok";
  const rawKey = Buffer.from("nested-key-123", "utf8");
  const playlistKey = rawKey.toString("base64");
  const plainM3u8 = [
    "#EXTM3U",
    "#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1920x1080",
    "1080p/index.m3u8",
  ].join("\n");
  const plainBytes = Buffer.from(plainM3u8, "utf8");
  const encBytes = Buffer.alloc(plainBytes.length);
  for (let i = 0; i < plainBytes.length; i++) {
    encBytes[i] = plainBytes[i] ^ rawKey[i % rawKey.length];
  }

  const mocks = {
    [`${anivexaBase}/episodes/reanime/21`]: JSON.stringify({
      page: 1,
      type: "filtered",
      mappings: { anilist_id: 21 },
      reanime: {
        meta: { title: "One Piece", malId: 21, animeId: "one-piece" },
        episodes: {
          sub: [
            {
              id: "watch/reanime/21/sub/reanime-1",
              number: 1,
              title: "I'm Luffy!",
              audio: "sub",
            },
          ],
          dub: [],
        },
      },
    }),
    [`${anivexaBase}/watch/reanime/21/sub/reanime-1`]: JSON.stringify({
      anime: "One Piece",
      ep: 1,
      audio: "sub",
      server: "HD-2",
      stream_url: manifestUrl,
      streams: [
        {
          server: "HD-2",
          audio: "sub",
          url: manifestUrl,
          playlist_key: playlistKey,
          subtitles: [{ url: "https://fetch1.flixcloud.cc/subs/en.vtt", language: "English" }],
        },
      ],
    }),
    [manifestUrl]: encBytes.toString("base64"),
    "https://reanime.cz/api/flix/21/1?mal=21": JSON.stringify({
      success: true,
      servers: [
        { serverName: "HD-2", dataLink: "https://flixcloud.cc/e/xyz", dataType: "sub" },
      ],
    }),
  };

  // 1. Anivexa source parses nested provider.episodes.{sub,dub} + ep.id and decrypts FlixCloud relative manifest
  const { ext: anivexaExt } = loadExtensionBundle(
    "javascript/anime/src/en/multisource_anime.js",
    mocks,
    {
      anymex_ms_anime_enabled_sources_v5: ["anivexa"],
      anymex_ms_anime_anivexa_api_url: anivexaBase,
      anymex_ms_anime_anivexa_providers: "reanime",
    }
  );
  const detail = await anivexaExt.getDetail("src::anivexa::https://anilist.co/anime/21");
  assert.strictEqual(detail.name, "One Piece");
  assert.strictEqual(detail.chapters.length, 1);
  assert.strictEqual(
    detail.chapters[0].url,
    `${anivexaBase}/watch/reanime/21/sub/reanime-1#anymex_src=anivexa`
  );
  const videos = await anivexaExt.getVideoList(detail.chapters[0].url);
  assert.strictEqual(videos.length, 1);
  assert.strictEqual(
    videos[0].url,
    "https://fetch1.flixcloud.cc/_v7/nested1/1080p/index.m3u8"
  );
  assert.strictEqual(videos[0].headers.Referer, "https://flixcloud.cc/");

  // 2. Re:ANIME source configured with Anivexa URL falls back from 404 /stream/from-link to /watch/reanime/...
  const { ext: reanimeExt } = loadExtensionBundle(
    "javascript/anime/src/en/multisource_anime.js",
    mocks,
    {
      anymex_ms_anime_reanime_api_url: anivexaBase,
    }
  );
  const reanimeVideos = await reanimeExt.getVideoList(
    "src::reanime::https://reanime.cz/api/flix/21/1?mal=21"
  );
  assert.strictEqual(reanimeVideos.length, 1);
  assert.strictEqual(
    reanimeVideos[0].url,
    "https://fetch1.flixcloud.cc/_v7/nested1/1080p/index.m3u8"
  );
  assert.strictEqual(reanimeVideos[0].headers.Referer, "https://flixcloud.cc/");
  console.log("PASS: Anivexa nested providers + Re:ANIME /watch fallback");
}

async function testFlixImageSegmentUnwrap() {
  const { sandbox } = loadExtensionBundle(
    "javascript/anime/src/en/multisource_anime.js",
    {},
    {}
  );
  const { unwrapFlixImageSegment, flixImageSegmentXorKey } = sandbox.__flixCloudHelpers;

  const tsPayload = Uint8Array.from([0x47, 0x40, 0x00, 0x10, 0xaa, 0xbb, 0xcc, 0xdd]);
  const xoredPayload = Uint8Array.from(
    tsPayload.map((b, i) => b ^ flixImageSegmentXorKey[i % flixImageSegmentXorKey.length])
  );

  // 1. WebP header + XORed TS payload
  const webpHeader = Uint8Array.from([
    0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
  ]);
  const webpWrapped = Buffer.concat([Buffer.from(webpHeader), Buffer.from(xoredPayload)]);
  const webpRes = unwrapFlixImageSegment(webpWrapped);
  assert.strictEqual(webpRes.unwrapped, true);
  assert.deepStrictEqual(Array.from(webpRes.body), Array.from(tsPayload));

  // 2. PNG header + XORed TS payload
  const pngHeader = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const pngWrapped = Buffer.concat([Buffer.from(pngHeader), Buffer.from(xoredPayload)]);
  const pngRes = unwrapFlixImageSegment(pngWrapped);
  assert.strictEqual(pngRes.unwrapped, true);
  assert.deepStrictEqual(Array.from(pngRes.body), Array.from(tsPayload));

  // 3. PNG header + plain (non-XORed) TS payload starting with 0x47
  const pngPlainWrapped = Buffer.concat([Buffer.from(pngHeader), Buffer.from(tsPayload)]);
  const pngPlainRes = unwrapFlixImageSegment(pngPlainWrapped);
  assert.strictEqual(pngPlainRes.unwrapped, true);
  assert.deepStrictEqual(Array.from(pngPlainRes.body), Array.from(tsPayload));

  // 4. Plain TS segment (no image header)
  const plainRes = unwrapFlixImageSegment(tsPayload);
  assert.strictEqual(plainRes.unwrapped, false);
  assert.deepStrictEqual(Array.from(plainRes.body), Array.from(tsPayload));

  console.log("PASS: FlixCloud image-wrapped segment unwrapping");
}

async function testMangaDotSource() {
  // React Router Turbo Stream flat array for pages/SearchPage
  const searchRsc = JSON.stringify([
    { _1: 2 },
    "pages/SearchPage",
    { _3: 4 },
    "data",
    { _5: 6, _7: 8 },
    "results",
    [9],
    "pagination",
    { _10: 11, _12: 13 },
    { _14: 15, _16: 17, _18: 19 },
    "current_page",
    1,
    "total_pages",
    2,
    "id",
    166,
    "title",
    "Solo Leveling",
    "photo",
    "/covers/166.jpg",
  ]);
  const detailRsc = JSON.stringify([
    { _1: 2 },
    "pages/MangaDetailPage",
    { _3: 4 },
    "data",
    { _5: 6 },
    "mangaData",
    { _7: 8 },
    "manga",
    { _9: 10, _11: 12, _13: 14, _15: 16 },
    "title",
    "Solo Leveling",
    "photo",
    "/covers/166.jpg",
    "description",
    "Weakest hunter rises.",
    "status",
    "Completed",
  ]);

  const mocks = {
    "https://mangadot.net/search.data?_routes=pages/SearchPage&page=1&search=Solo%20Leveling":
      searchRsc,
    "https://mangadot.net/manga/166.data?_routes=pages/MangaDetailPage": detailRsc,
    "https://mangadot.net/api/manga/166/chapters/list?lang=en": JSON.stringify([
      {
        id: "ch-1",
        source: "scraper",
        chapter_number: "1.0",
        chapter_title: "Prologue",
        group_name: "ScanGroup",
        date_added: "2026-01-01 00:00:00",
      },
      {
        id: "ch-2",
        source: "user",
        chapter_number: "2.0",
        chapter_title: "Chapter 2",
        scanlator_name: "UserUpload",
        date_added: "2026-01-02 00:00:00",
      },
    ]),
    "https://mangadot.net/api/uploads/ch-2/images": JSON.stringify({
      manga: { id: 166 },
      images: [{ url: "/img/1.webp" }, { url: "https://cdn.mangadot.net/2.webp" }],
    }),
  };

  const { ext } = loadExtensionBundle(
    "javascript/manga/src/en/multisource_manga.js",
    mocks,
    {
      anymex_ms_manga_enabled_sources_v5: ["mangadot"],
    }
  );

  const search = await ext.search("Solo Leveling", 1, []);
  assert.strictEqual(search.list.length, 1);
  assert.strictEqual(search.list[0].name, "Solo Leveling");
  assert.strictEqual(search.list[0].imageUrl, "https://mangadot.net/covers/166.jpg");
  assert.strictEqual(search.hasNextPage, true);

  const detail = await ext.getDetail(search.list[0].link);
  assert.strictEqual(detail.name, "Solo Leveling");
  assert.strictEqual(detail.status, 1);
  assert.strictEqual(detail.chapters.length, 2);
  assert.strictEqual(detail.chapters[0].name, "Chapter 2");

  const pages = await ext.getPageList(detail.chapters[0].url);
  assert.strictEqual(pages.length, 2);
  assert.strictEqual(pages[0].url, "https://mangadot.net/img/1.webp");
  assert.strictEqual(pages[1].url, "https://cdn.mangadot.net/2.webp");
  assert.strictEqual(pages[0].headers.Referer, "https://mangadot.net/");
  console.log("PASS: MangaDot source (RSC + chapters + pages)");
}

async function testAnimePaheSource() {
  const kwikPacked = `
    <script>
      eval(function(p,a,c,k,e,d){return p}('0 1=\\'2://3.4.5/6/7.8\\';',9,9,'const|source|https|vault-1|owocdn|top|stream|master|m3u8'.split('|'),0,{}))
    </script>
  `;
  const mocks = {
    "https://animepahe.pw/api?m=search&q=One%20Piece": JSON.stringify({
      data: [{ title: "One Piece", session: "sess-op", poster: "https://i.animepahe.pw/posters/op.jpg" }],
    }),
    "https://animepahe.pw/anime/sess-op": `
      <h1>One Piece</h1>
      <div class="anime-synopsis">Pirate adventure</div>
      <div class="anime-poster"><img data-src="https://i.animepahe.pw/posters/op.jpg" /></div>
    `,
    "https://animepahe.pw/api?m=release&id=sess-op&sort=episode_desc&page=1": JSON.stringify({
      last_page: 1,
      data: [{ episode: 1, session: "ep-1", title: "I'm Luffy!", audio: "jpn", created_at: "2026-01-01 00:00:00" }],
    }),
    "https://animepahe.pw/play/sess-op/ep-1": `
      <div id="resolutionMenu">
        <button data-src="https://kwik.cx/e/abc123" data-fansub="SubsPlease" data-resolution="1080" data-audio="jpn">1080p</button>
      </div>
    `,
    "https://kwik.cx/e/abc123": kwikPacked,
  };

  const { ext } = loadExtensionBundle(
    "javascript/anime/src/en/multisource_anime.js",
    mocks,
    {
      anymex_ms_anime_enabled_sources_v5: ["animepahe"],
      anymex_ms_anime_animepahe_cookie: "cf_clearance=pahe_tok",
      anymex_ms_anime_kwik_cookie: "cf_clearance=kwik_tok; kwik_session=sess; srv=s0",
    }
  );

  const search = await ext.search("One Piece", 1, []);
  assert.strictEqual(search.list.length, 1);
  assert.strictEqual(search.list[0].name, "One Piece");

  const detail = await ext.getDetail(search.list[0].link);
  assert.strictEqual(detail.name, "One Piece");
  assert.strictEqual(detail.chapters.length, 1);

  const videos = await ext.getVideoList(detail.chapters[0].url);
  assert.strictEqual(videos.length, 1);
  assert.strictEqual(videos[0].url, "https://vault-1.owocdn.top/stream/master.m3u8");
  assert.strictEqual(videos[0].quality, "SubsPlease · 1080p (JPN)");
  assert.strictEqual(videos[0].headers.Referer, "https://kwik.cx/");
  assert.strictEqual(
    videos[0].headers.Cookie,
    "cf_clearance=kwik_tok; kwik_session=sess; srv=s0"
  );

  // Without AnimePahe Cookie, fails immediately without making a network request (prevents Cloudflare loop)
  const { ext: noCookieExt } = loadExtensionBundle(
    "javascript/anime/src/en/multisource_anime.js",
    {},
    { anymex_ms_anime_enabled_sources_v5: ["animepahe"] }
  );
  let threwGuard = false;
  try {
    await noCookieExt.getPopular(1);
  } catch (err) {
    threwGuard = /Cloudflare verification loop/i.test(String(err.message));
  }
  assert.strictEqual(threwGuard, true);
  console.log("PASS: AnimePahe + Kwik source (search + detail + packer + cookies + CF-loop guard)");
}

async function testSubsPleaseAndHttpsQualityPipeline() {
  const subsPleaseSearch = JSON.stringify({
    "Sousou no Frieren - 28": {
      show: "Sousou no Frieren",
      episode: "28",
      image_url: "/wp-content/uploads/2023/09/138006.jpg",
      page: "sousou-no-frieren",
      downloads: [
        { res: "480", magnet: "magnet:?xt=urn:btih:AAA480" },
        { res: "720", magnet: "magnet:?xt=urn:btih:BBB720" },
        { res: "1080", magnet: "magnet:?xt=urn:btih:CCC1080" },
      ],
    },
  });

  const subsPleaseShowApi = JSON.stringify({
    episode: {
      "Sousou no Frieren - 28": {
        show: "Sousou no Frieren",
        episode: "28",
        release_date: "Sun, 20 Dec 2026 11:22:53 -0400",
        downloads: [
          { res: "480", magnet: "magnet:?xt=urn:btih:AAA480", torrent: "https://nyaa.si/view/1/torrent" },
          { res: "720", magnet: "magnet:?xt=urn:btih:BBB720", torrent: "https://nyaa.si/view/2/torrent" },
          { res: "1080", magnet: "magnet:?xt=urn:btih:CCC1080", torrent: "https://nyaa.si/view/3/torrent" },
        ],
      },
    },
  });

  const masterM3u8 = [
    "#EXTM3U",
    "#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=854x480",
    "480p/index.m3u8",
    "#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720",
    "720p/index.m3u8",
    "#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080",
    "1080p/index.m3u8",
  ].join("\n");

  const mocks = {
    "https://subsplease.org/api/?f=search&tz=UTC&s=Frieren": subsPleaseSearch,
    "https://subsplease.org/shows/sousou-no-frieren/": `
      <h1 class="entry-title">Sousou no Frieren</h1>
      <div class="series-syn">After a ten-year journey.</div>
      <img class="img-responsive img-center" src="/wp-content/uploads/2023/09/138006.jpg" />
      <table id="show-release-table" sid="620"></table>
    `,
    "https://subsplease.org/api/?f=show&tz=UTC&sid=620": subsPleaseShowApi,
    // Custom HTTPS resolver returning 1080p/720p/480p + a decoy magnet that must be stripped
    "https://bridge.example/resolve?show=Sousou%20no%20Frieren&episode=28&res=1080&hash=CCC1080":
      JSON.stringify({
        streams: [
          { url: "https://cdn.example/frieren/28/master.m3u8", quality: "SubsPlease" },
          { url: "magnet:?xt=urn:btih:DECOY", quality: "P2P Decoy" },
          { url: "http://insecure.example/28.mp4", quality: "Insecure HTTP" },
        ],
      }),
    "https://bridge.example/resolve?show=Sousou%20no%20Frieren&episode=28&res=720&hash=BBB720":
      JSON.stringify({ url: "https://cdn.example/frieren/28/direct-720p.mp4", quality: "SubsPlease - 720p" }),
    "https://bridge.example/resolve?show=Sousou%20no%20Frieren&episode=28&res=480&hash=AAA480":
      JSON.stringify({ url: "https://cdn.example/frieren/28/direct-480p.mp4", quality: "SubsPlease - 480p" }),
    "https://cdn.example/frieren/28/master.m3u8": masterM3u8,
    // Zero-config fallback mocks (AnimeGG)
    "https://www.animegg.org/search/?q=Sousou%20no%20Frieren": `
      <a href="/series/sousou-no-frieren">Sousou no Frieren</a>
    `,
    "https://www.animegg.org/series/sousou-no-frieren": `
      <h1>Sousou no Frieren</h1>
      <li><a class="anm_det_pop" href="/sousou-no-frieren-episode-28"><strong>Sousou no Frieren Episode 28</strong><i class="anititle">Episode 28</i><span class="btn-subbed">SUB</span></a></li>
    `,
    "https://www.animegg.org/sousou-no-frieren-episode-28": `
      <a data-toggle="tab" data-id="2801" data-mirror="Animegg" data-version="subbed"></a>
    `,
    "https://www.animegg.org/embed/2801": `
      <script>var videoSources = [
        {file: "/play/2801/480.mp4", label: "480p", isBk: false},
        {file: "/play/2801/1080.mp4", label: "1080p", isBk: false}
      ];</script>
    `,
  };

  // 1. Test HTTPS resolver mode + HLS master variant expansion + Preferred Quality = 720p
  const { ext, prefStore } = loadExtensionBundle(
    "javascript/anime/src/en/multisource_anime.js",
    mocks,
    {
      anymex_ms_anime_enabled_sources_v5: ["subsplease"],
      anymex_ms_anime_subsplease_resolver_url: "https://bridge.example",
      anymex_ms_anime_preferred_quality: "720",
    }
  );

  const search = await ext.search("Frieren", 1, []);
  assert.strictEqual(search.list.length, 1);
  assert.strictEqual(search.list[0].name, "Sousou no Frieren");

  const detail = await ext.getDetail(search.list[0].link);
  assert.strictEqual(detail.name, "Sousou no Frieren");
  assert.strictEqual(detail.chapters.length, 1);
  assert.ok(detail.chapters[0].scanlator.includes("1080p / 720p / 480p"));

  const videos720 = await ext.getVideoList(detail.chapters[0].url);
  assert.ok(videos720.length >= 4);
  // Strictly HTTPS-only (no magnet, no .torrent, no http://)
  assert.ok(videos720.every((v) => v.url.startsWith("https://")));
  // Preferred quality 720p must be first
  assert.ok(videos720[0].quality.includes("720p"), `Expected 720p first, got ${videos720[0].quality}`);
  // Expanded HLS variants should include 1080p, 720p, 480p
  assert.ok(videos720.some((v) => v.url === "https://cdn.example/frieren/28/1080p/index.m3u8"));
  assert.ok(videos720.some((v) => v.url === "https://cdn.example/frieren/28/720p/index.m3u8"));
  assert.ok(videos720.some((v) => v.url === "https://cdn.example/frieren/28/480p/index.m3u8"));

  // 2. Auto (highest first) puts 1080p first
  prefStore["anymex_ms_anime_preferred_quality"] = "auto";
  const videosAuto = await ext.getVideoList(detail.chapters[0].url);
  assert.ok(videosAuto[0].quality.includes("1080p"), `Expected 1080p first, got ${videosAuto[0].quality}`);

  // 3. Zero-config mode (no custom resolver) falls back to direct HTTPS providers sorted 1080p -> 480p
  prefStore["anymex_ms_anime_subsplease_resolver_url"] = "";
  const videosFallback = await ext.getVideoList(detail.chapters[0].url);
  assert.strictEqual(videosFallback.length, 2);
  assert.ok(videosFallback.every((v) => v.url.startsWith("https://")));
  assert.strictEqual(videosFallback[0].url, "https://www.animegg.org/play/2801/1080.mp4");
  assert.strictEqual(videosFallback[1].url, "https://www.animegg.org/play/2801/480.mp4");
  console.log("PASS: SubsPlease (HTTPS) + multi-quality HLS expansion & preferred quality sorting");
}

async function testReanimeLocalProxyAndFallback() {
  const proxyMod = await import(
    require("url").pathToFileURL(path.resolve(__dirname, "..", "server", "reanime-proxy.mjs")).href
  );

  // 1. Test manifest rewriting (SUB vs DUB default audio + resolution filtering + key/segment proxy)
  const master = [
    "#EXTM3U",
    "#EXT-X-VERSION:3",
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",LANGUAGE="jpn",NAME="Native",DEFAULT=YES,AUTOSELECT=YES,URI="../vid/audio/native.m3u8"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",LANGUAGE="eng",NAME="English",DEFAULT=NO,AUTOSELECT=YES,URI="../vid/audio/english.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=5184,RESOLUTION=1920x1080,AUDIO="audio"',
    "../vid/video.m3u8",
    '#EXT-X-STREAM-INF:BANDWIDTH=1024,RESOLUTION=854x480,AUDIO="audio"',
    "../vid/video-480p.m3u8",
  ].join("\n");

  const rewrittenDub1080 = proxyMod.rewriteFlixManifest(
    master,
    "https://fetch8.flixcloud.cc/_v8/abc/master.m3u8",
    "http://127.0.0.1:8787",
    "a2V5",
    { audio: "dub", res: 1080 }
  );
  assert.ok(rewrittenDub1080.includes('NAME="English",DEFAULT=YES'));
  assert.ok(rewrittenDub1080.includes('NAME="Native",DEFAULT=NO'));
  assert.ok(rewrittenDub1080.includes("RESOLUTION=1920x1080"));
  assert.ok(!rewrittenDub1080.includes("RESOLUTION=854x480"));
  assert.ok(rewrittenDub1080.includes("http://127.0.0.1:8787/proxy/m3u8?"));

  // 2. Test live proxy HTTP server routes (/proxy/m3u8, /proxy/seg, /proxy/raw) with mocked upstream
  const rawKey = Buffer.from("proxy-test-key-32-bytes-padding!", "utf8");
  const keyB64 = rawKey.toString("base64");
  const mediaM3u8 = [
    "#EXTM3U",
    '#EXT-X-KEY:METHOD=AES-128,URI="key.bin",IV=0x01',
    "#EXTINF:6.0,",
    "https://cdn.flix.test/seg-0.png",
  ].join("\n");
  const encM3u8 = Buffer.alloc(Buffer.byteLength(mediaM3u8));
  const mediaBuf = Buffer.from(mediaM3u8, "utf8");
  for (let i = 0; i < mediaBuf.length; i++) encM3u8[i] = mediaBuf[i] ^ rawKey[i % rawKey.length];

  const xorKey = Uint8Array.from([
    157, 42, 241, 71, 179, 142, 92, 112, 166, 25, 228, 59, 216, 98, 15, 197,
  ]);
  const tsPayload = Buffer.from([0x47, 0x40, 0x11, 0x10, 0xaa, 0xbb, 0xcc, 0xdd]);
  const obfTs = Buffer.from(tsPayload);
  for (let i = 0; i < obfTs.length; i++) obfTs[i] ^= xorKey[i % xorKey.length];
  const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const wrappedPngSeg = Buffer.concat([pngHeader, obfTs]);

  const mockUpstream = {
    "https://fetch8.flixcloud.cc/_v8/vid/video.m3u8": {
      body: Buffer.from(encM3u8.toString("base64"), "utf8"),
      ct: "text/plain",
    },
    "https://fetch8.flixcloud.cc/_v8/vid/key.bin": {
      body: Buffer.from("0123456789abcdef"),
      ct: "application/octet-stream",
    },
    "https://cdn.flix.test/seg-0.png": {
      body: wrappedPngSeg,
      ct: "image/png",
    },
  };

  const srv = proxyMod.createReanimeProxyServer({
    fetchImpl: async (u) => {
      const hit = mockUpstream[u];
      if (!hit) return { ok: false, status: 404, headers: new Map(), arrayBuffer: async () => new ArrayBuffer(0) };
      return {
        ok: true,
        status: 200,
        headers: { get: (k) => (k.toLowerCase() === "content-type" ? hit.ct : null) },
        arrayBuffer: async () => hit.body.buffer.slice(hit.body.byteOffset, hit.body.byteOffset + hit.body.byteLength),
      };
    },
  });

  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const port = srv.address().port;
  const base = `http://127.0.0.1:${port}`;
  try {
    const mRes = await fetch(
      `${base}/proxy/m3u8?u=${encodeURIComponent("https://fetch8.flixcloud.cc/_v8/vid/video.m3u8")}&k=${encodeURIComponent(keyB64)}`
    );
    assert.strictEqual(mRes.status, 200);
    const mTxt = await mRes.text();
    assert.ok(mTxt.startsWith("#EXTM3U"));
    assert.ok(mTxt.includes(`${base}/proxy/raw?u=${encodeURIComponent("https://fetch8.flixcloud.cc/_v8/vid/key.bin")}`));
    assert.ok(mTxt.includes(`${base}/proxy/seg?u=${encodeURIComponent("https://cdn.flix.test/seg-0.png")}`));

    const segRes = await fetch(
      `${base}/proxy/seg?u=${encodeURIComponent("https://cdn.flix.test/seg-0.png")}`
    );
    assert.strictEqual(segRes.status, 200);
    const segBuf = Buffer.from(await segRes.arrayBuffer());
    assert.deepStrictEqual(segBuf, tsPayload);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }

  // 3. Test Re:ANIME extension: descending episodes + local http://127.0.0.1:8787 proxy + zero-config fallback
  const flixLink = "https://flixcloud.cc/e/frieren1?v=2";
  const mocks = {
    "https://reanime.cz/api/v1/anime/frieren-slug": JSON.stringify({
      anime_id: "frieren-slug",
      anilist_id: 154587,
      mal_id: 52991,
      title: { english: "Frieren" },
      status: "FINISHED",
    }),
    "https://reanime.cz/api/v1/anime/frieren-slug/episodes?limit=200&offset=0": JSON.stringify({
      totalPages: 1,
      data: [
        { episode_number: 1, title: "The Journey's End", subbed: true, dubbed: true },
        { episode_number: 2, title: "It Didn't Have to Be Magic...", subbed: true, dubbed: true },
      ],
    }),
    "https://reanime.cz/api/flix/154587/2?mal=52991&show=Frieren": JSON.stringify({
      success: true,
      servers: [
        { serverName: "HD-2", dataLink: flixLink, dataType: "sub" },
        { serverName: "HD-2", dataLink: flixLink, dataType: "dub" },
      ],
    }),
    [`http://127.0.0.1:8787/stream/from-link?link=${encodeURIComponent(flixLink)}`]: JSON.stringify({
      proxy: true,
      url: "http://127.0.0.1:8787/proxy/m3u8?u=x&audio=sub",
      streams: [
        { url: "http://127.0.0.1:8787/proxy/m3u8?u=x&audio=sub&res=1080", quality: "1080p", resolution: 1080 },
        { url: "http://127.0.0.1:8787/proxy/m3u8?u=x&audio=sub&res=480", quality: "480p", resolution: 480 },
      ],
      subtitles: [{ url: "http://127.0.0.1:8787/proxy/raw?u=sub.vtt", language: "English" }],
    }),
    [`http://127.0.0.1:8787/stream/from-link?link=${encodeURIComponent(flixLink)}&audio=dub`]: JSON.stringify({
      proxy: true,
      url: "http://127.0.0.1:8787/proxy/m3u8?u=x&audio=dub",
      streams: [
        { url: "http://127.0.0.1:8787/proxy/m3u8?u=x&audio=dub&res=1080", quality: "1080p", resolution: 1080 },
      ],
      subtitles: [],
    }),
    // Zero-config fallback mocks
    "https://www.animegg.org/search/?q=Frieren": `<a href="/series/frieren">Frieren</a>`,
    "https://www.animegg.org/series/frieren": `
      <h1>Frieren</h1>
      <li><a class="anm_det_pop" href="/frieren-episode-2"><strong>Frieren Episode 2</strong><i class="anititle">Episode 2</i><span class="btn-subbed">SUB</span></a></li>
    `,
    "https://www.animegg.org/frieren-episode-2": `<a data-toggle="tab" data-id="555" data-mirror="Animegg" data-version="subbed"></a>`,
    "https://www.animegg.org/embed/555": `<script>var videoSources = [{file: "/play/555/1080.mp4", label: "1080p", isBk: false}];</script>`,
  };

  const { ext, prefStore } = loadExtensionBundle(
    "javascript/anime/src/en/multisource_anime.js",
    mocks,
    {
      anymex_ms_anime_enabled_sources_v5: ["reanime"],
      anymex_ms_anime_reanime_api_url: "http://127.0.0.1:8787",
    }
  );

  const detail = await ext.getDetail("https://reanime.cz/api/v1/anime/frieren-slug#anymex_src=reanime");
  assert.strictEqual(detail.chapters.length, 2);
  // Descending order (Episode 2 before Episode 1) so AnymeX displays 1 -> 2 properly
  assert.ok(detail.chapters[0].name.startsWith("Ep. 2:"));
  assert.ok(detail.chapters[1].name.startsWith("Ep. 1:"));

  const videosProxy = await ext.getVideoList(detail.chapters[0].url);
  assert.strictEqual(videosProxy.length, 3);
  assert.strictEqual(videosProxy[0].quality, "Re:ANIME HD-2 (SUB) - 1080p");
  assert.strictEqual(videosProxy[0].subtitles[0].file, "http://127.0.0.1:8787/proxy/raw?u=sub.vtt");
  assert.ok(videosProxy.some((v) => v.quality === "Re:ANIME HD-2 (DUB) - 1080p"));

  // Zero-config fallback (blank resolver URL) resolves direct HTTPS instead of broken flixcloud HTML
  prefStore["anymex_ms_anime_reanime_api_url"] = "";
  const videosFallback = await ext.getVideoList(detail.chapters[0].url);
  assert.strictEqual(videosFallback.length, 1);
  assert.strictEqual(videosFallback[0].url, "https://www.animegg.org/play/555/1080.mp4");

  // Search filters out 0-episode Not Yet Released placeholders (e.g. Kouhen) and returns matching Romaji title (Zenpen)
  mocks[
    "https://reanime.cz/api/v1/search?q=Jujutsu%20Kaisen%3A%20Shimetsu%20Kaiyuu%20-%20Zenpen&limit=20&offset=0"
  ] = JSON.stringify({
    results: [
      {
        anime_id: "jjk-zenpen",
        title: {
          english: "JUJUTSU KAISEN Season 3: The Culling Game Part 1",
          romaji: "Jujutsu Kaisen: Shimetsu Kaiyuu - Zenpen",
        },
        status: "Finished",
        subbed: 12,
        dubbed: 12,
      },
      {
        anime_id: "jjk-kouhen",
        title: { english: null, romaji: "Jujutsu Kaisen: Shimetsu Kaiyuu - Kouhen" },
        status: "Not Yet Released",
        subbed: 0,
        dubbed: 0,
      },
    ],
  });
  const jjkSearch = await ext.search("Jujutsu Kaisen: Shimetsu Kaiyuu - Zenpen", 1, []);
  assert.strictEqual(jjkSearch.list.length, 1);
  assert.strictEqual(jjkSearch.list[0].name, "Jujutsu Kaisen: Shimetsu Kaiyuu - Zenpen");
  assert.ok(jjkSearch.list[0].link.includes("jjk-zenpen"));
  console.log("PASS: Re:ANIME local FlixCloud proxy + descending episodes + zero-config fallback");
}

async function testKickAssAnimeAndIosNativeFallback() {
  const kaaMaster = [
    "#EXTM3U",
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="stereo",NAME="Japanese",DEFAULT=YES,LANGUAGE="jpn",URI="jpn/playlist.m3u8"',
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="stereo",NAME="English",LANGUAGE="eng",URI="eng/playlist.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080,AUDIO="stereo"',
    "1080p/playlist.m3u8",
    '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720,AUDIO="stereo"',
    "720p/playlist.m3u8",
  ].join("\n");

  const playerHtml =
    '&quot;subtitles&quot;:[1,[[0,{&quot;language&quot;:[0,&quot;fr&quot;],&quot;name&quot;:[0,&quot;French&quot;],&quot;src&quot;:[0,&quot;https://subst.krussdomi.com/s5ep1/fr.vtt&quot;]}],[0,{&quot;language&quot;:[0,&quot;en&quot;],&quot;name&quot;:[0,&quot;English&quot;],&quot;src&quot;:[0,&quot;https://subst.krussdomi.com/s5ep1/en.vtt&quot;]}]]]';

  const mocks = {
    "POST https://kaa.al/api/fsearch": JSON.stringify({
      result: [
        { slug: "dungeon-s1", title_en: "Is It Wrong to Try to Pick Up Girls in a Dungeon?", poster: { hq: "dm1-hq" } },
        { slug: "dungeon-v", title_en: "Is It Wrong to Try to Pick Up Girls in a Dungeon? V", poster: { hq: "dm5-hq" } },
      ],
    }),
    "https://kaa.al/api/show/dungeon-v": JSON.stringify({
      slug: "dungeon-v",
      title_en: "Is It Wrong to Try to Pick Up Girls in a Dungeon? V",
      synopsis: "Season 5",
      locales: ["ja-JP", "en-US"],
      poster: { hq: "dm5-hq" },
      status: "finished_airing",
    }),
    "https://kaa.al/api/show/dungeon-v/episodes?ep=1&lang=ja-JP": JSON.stringify({
      pages: [{ eps: [1] }],
      result: [
        { episode_number: 1, episode_string: "1", slug: "ep1s5", title: "Syr" },
        { episode_number: 2, episode_string: "2", slug: "ep2s5", title: "Training" },
      ],
    }),
    "https://kaa.al/api/show/dungeon-v/episode/ep-1-ep1s5": JSON.stringify({
      servers: [
        { name: "VidStreaming", src: "https://krussdomi.com/cat-player/player?id=s5ep1&source=vidstream" },
        { name: "BirdStream", src: "https://krussdomi.com/cat-player/player?id=broken&type=dash" },
      ],
    }),
    "https://krussdomi.com/cat-player/player?id=s5ep1&source=vidstream": playerHtml,
    "https://hls.krussdomi.com/manifest/s5ep1/master.m3u8": kaaMaster,
    // Re:ANIME zero-config iOS fallback mock
    "https://reanime.cz/api/flix/170732/1?show=Is%20It%20Wrong%20to%20Try%20to%20Pick%20Up%20Girls%20in%20a%20Dungeon%3F%20V":
      JSON.stringify({ success: true, servers: [{ serverName: "HD-1", dataLink: "https://flixcloud.cc/e/dm5", dataType: "sub" }] }),
  };

  // 1. Direct KickAssAnime source on iOS/iPadOS
  const { ext, sandbox } = loadExtensionBundle(
    "javascript/anime/src/en/multisource_anime.js",
    mocks,
    {
      anymex_ms_anime_enabled_sources_v5: ["kaa"],
    }
  );

  const search = await ext.search("Dungeon", 1, []);
  assert.strictEqual(search.list.length, 2);
  const detail = await ext.getDetail(search.list[1].link);
  assert.strictEqual(detail.chapters.length, 2);
  // Descending order: Ep 2 first, Ep 1 second
  assert.ok(detail.chapters[0].name.startsWith("Ep. 2:"));
  assert.ok(detail.chapters[1].name.startsWith("Ep. 1:"));

  const vids = await ext.getVideoList(detail.chapters[1].url);
  assert.strictEqual(vids.length, 1);
  assert.strictEqual(vids[0].url, "https://hls.krussdomi.com/manifest/s5ep1/master.m3u8");
  assert.strictEqual(vids[0].quality, "VidStreaming 1080p (HLS)");
  assert.strictEqual(vids[0].headers.Referer, "https://krussdomi.com/");
  assert.strictEqual(vids[0].headers.Origin, "https://krussdomi.com");
  assert.strictEqual(vids[0].subtitles.length, 2);
  assert.strictEqual(vids[0].subtitles[0].label, "English");

  // 2. Re:ANIME zero-config iOS/iPadOS fallback picks Season V on KAA (not Season 1)
  const reanimeVids = await ext.getVideoList(
    "https://reanime.cz/api/flix/170732/1?show=Is%20It%20Wrong%20to%20Try%20to%20Pick%20Up%20Girls%20in%20a%20Dungeon%3F%20V#anymex_src=reanime"
  );
  assert.strictEqual(reanimeVids.length, 1);
  assert.strictEqual(reanimeVids[0].url, "https://hls.krussdomi.com/manifest/s5ep1/master.m3u8");
  assert.ok(reanimeVids[0].quality.includes("1080p"));
  assert.strictEqual(reanimeVids[0].subtitles[0].label, "English");

  // 3. Verify private LAN / Tailscale / .local proxy URLs are allowed for iOS/iPadOS while public HTTP & magnet are rejected
  assert.strictEqual(sandbox.isHttpsStreamUrl("https://cdn.example/video.m3u8"), true);
  assert.strictEqual(sandbox.isHttpsStreamUrl("http://192.168.1.50:8787/proxy/m3u8?u=x"), true);
  assert.strictEqual(sandbox.isHttpsStreamUrl("http://100.88.12.5:8787/proxy/m3u8?u=x"), true);
  assert.strictEqual(sandbox.isHttpsStreamUrl("http://macbook.local:8787/proxy/m3u8?u=x"), true);
  assert.strictEqual(sandbox.isHttpsStreamUrl("http://public-site.com/video.mp4"), false);
  assert.strictEqual(sandbox.isHttpsStreamUrl("magnet:?xt=urn:btih:ABC123"), false);
  // 4. Verify large franchise search ("Naruto: Shippuuden") filters out Movie/OVA/Special spin-offs so TV series wins
  const franchiseMocks = {
    "POST https://kaa.al/api/fsearch": JSON.stringify({
      result: [
        { slug: "naruto-shippuden-movie-1", title: "Naruto: Shippuuden Movie 1", type: "movie" },
        { slug: "naruto-shippuden-43fe", title: "Naruto: Shippuuden", title_en: "Naruto Shippuden", type: "tv" },
        { slug: "naruto-shippuden-collab", title: "PUBG Mobile x Naruto: Shippuuden Collab", type: "ona" },
      ],
    }),
    "https://www.animegg.org/search/?q=Naruto%3A%20Shippuuden": `
      <a class="mse" href="/series/naruto-shippuden"><h2>Naruto Shippuden</h2></a>
      <a class="mse" href="/series/naruto-shippuden-movie-1"><h2>Naruto: Shippuuden Movie 1</h2></a>
    `,
    "https://animeheaven.me/search.php?s=Naruto%3A%20Shippuuden": `<html></html>`,
    "https://animeheaven.me/search.php?s=Naruto%20Shippuden": `
      <a href="anime.php?ns500"><img src="image.php?ns" alt="Naruto Shippuden"></a>
    `,
  };
  const { ext: franchiseExt } = loadExtensionBundle(
    "javascript/anime/src/en/multisource_anime.js",
    franchiseMocks,
    { anymex_ms_anime_enabled_sources_v5: ["kaa", "animegg", "animeheaven"] }
  );
  const nsRes = await franchiseExt.search("Naruto: Shippuuden", 1, []);
  assert.strictEqual(nsRes.list.length, 3);
  assert.ok(nsRes.list.every((x) => !/movie|collab/i.test(x.name)));
  assert.strictEqual(nsRes.list[0].name, "Naruto: Shippuuden");

  // Explicit movie query keeps Movie 1 at the top
  const nsMovieRes = await franchiseExt.search("Naruto: Shippuuden Movie 1", 1, []);
  assert.ok(nsMovieRes.list.length >= 1);
  assert.strictEqual(nsMovieRes.list[0].name, "Naruto: Shippuuden Movie 1");

  // 5. Verify KAA CatStream (//bl.krussdomi.com/playlist/... + https:///subbl.krussdomi.com/...srt)
  const catProps = JSON.stringify({
    manifest: [0, "//bl.krussdomi.com/playlist/cat477/master.m3u8"],
    subtitles: [
      1,
      [
        [
          0,
          {
            name: [0, "English"],
            source: [0, "bilibili"],
            src: [0, "https:///subbl.krussdomi.com/cat477/en.srt"],
          },
        ],
      ],
    ],
  }).replace(/"/g, "&quot;");
  const catMocks = {
    "https://kaa.al/api/show/naruto-shippuden-43fe/episode/ep-477-0648af": JSON.stringify({
      title: "Naruto: Shippuuden",
      episode_number: 477,
      servers: [
        {
          name: "CatStream",
          src: "https://krussdomi.com/cat-player/player?id=base64token&type=hls&source=catstream",
        },
      ],
    }),
    "https://krussdomi.com/cat-player/player?id=base64token&type=hls&source=catstream": `<astro-island props="${catProps}"></astro-island>`,
    "https://bl.krussdomi.com/playlist/cat477/master.m3u8": kaaMaster,
  };
  const { ext: catExt } = loadExtensionBundle(
    "javascript/anime/src/en/multisource_anime.js",
    catMocks,
    { anymex_ms_anime_enabled_sources_v5: ["kaa"] }
  );
  const catVids = await catExt.getVideoList(
    "https://kaa.al/api/show/naruto-shippuden-43fe/episode/ep-477-0648af#anymex_src=kaa"
  );
  assert.strictEqual(catVids.length, 1);
  assert.strictEqual(catVids[0].url, "https://bl.krussdomi.com/playlist/cat477/master.m3u8");
  assert.strictEqual(catVids[0].quality, "CatStream 1080p (HLS)");
  assert.strictEqual(catVids[0].subtitles[0].file, "https://subbl.krussdomi.com/cat477/en.srt");

  // 6. Verify KAA filters out 0-stream catalog stubs (locales: []) and supports en-US-only shows
  const stubMocks = {
    "POST https://kaa.al/api/fsearch": JSON.stringify({
      result: [
        { slug: "hero-note-stub", title: "Boku no Hero Academia: Hero Note", locales: [], type: "special" },
        { slug: "hero-dub-only", title: "Hero Dub Special", locales: ["en-US"], type: "special" },
      ],
    }),
    "https://kaa.al/api/show/hero-dub-only": JSON.stringify({
      slug: "hero-dub-only",
      title: "Hero Dub Special",
      locales: ["en-US"],
      status: "finished_airing",
    }),
    "https://kaa.al/api/show/hero-dub-only/episodes?ep=1&lang=en-US": JSON.stringify({
      pages: [{ eps: [1] }],
      result: [{ episode_number: 1, episode_string: "1", slug: "ep1en", title: "Special" }],
    }),
  };
  const { ext: stubExt } = loadExtensionBundle(
    "javascript/anime/src/en/multisource_anime.js",
    stubMocks,
    { anymex_ms_anime_enabled_sources_v5: ["kaa"] }
  );
  const stubSearch = await stubExt.search("Hero", 1, []);
  assert.strictEqual(stubSearch.list.length, 1);
  assert.strictEqual(stubSearch.list[0].name, "Hero Dub Special");
  const stubDetail = await stubExt.getDetail(stubSearch.list[0].link);
  assert.strictEqual(stubDetail.chapters.length, 1);
  console.log("PASS: KickAssAnime (VidStreaming + CatStream 1080p HLS + subs) & iOS/iPadOS fallback");
}

(async () => {
  await testAnimeBundle();
  await testReanimeApiResolver();
  await testFlixCloudEncryptedManifest();
  await testAnivexaApiSource();
  await testAnivexaNestedProvidersAndReanimeFallback();
  await testFlixImageSegmentUnwrap();
  await testAnimePaheSource();
  await testSubsPleaseAndHttpsQualityPipeline();
  await testReanimeLocalProxyAndFallback();
  await testKickAssAnimeAndIosNativeFallback();
  await testMangaBundleAndCustomJsonSource();
  await testMangaDotSource();
  await testNovelBundleAndFilterOverride();
  console.log("\nAll multi-source Mangayomi JS tests passed!");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
