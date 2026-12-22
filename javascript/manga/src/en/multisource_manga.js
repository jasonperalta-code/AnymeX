const mangayomiSources = [{
  "id": 901002,
  "name": "MultiSource Manga",
  "lang": "en",
  "baseUrl": "https://mangadex.org",
  "apiUrl": "",
  "iconUrl": "https://raw.githubusercontent.com/RyanYuuki/AnymeX/main/logo.png",
  "typeSource": "single",
  "itemType": 0,
  "isManga": true,
  "isNsfw": false,
  "version": "0.4.12",
  "dateFormat": "",
  "dateFormatLocale": "",
  "pkgPath": "manga/src/en/multisource_manga.js",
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
const FRAG_KEY = "anymex_src=";

function encodeSourceLink(sourceId, rawUrl) {
  if (!rawUrl) return "";
  const str = String(rawUrl).trim();
  if (!str) return "";
  if (str.startsWith(LINK_PREFIX)) return str;
  if (/^https?:\/\//i.test(str)) {
    const clean = str.replace(/#anymex_src=[^#]*$/i, "");
    return `${clean}#${FRAG_KEY}${encodeURIComponent(sourceId)}`;
  }
  return `${LINK_PREFIX}${sourceId}::${str}`;
}

function decodeSourceLink(encoded) {
  let raw = String(encoded || "").trim();
  if (!raw) {
    return { sourceId: null, url: "" };
  }

  // 1. Standard https://...#anymex_src=<sourceId> format
  const fragMatch = raw.match(/#anymex_src=([^&#]+)$/i);
  if (fragMatch) {
    let sid = fragMatch[1];
    try {
      sid = decodeURIComponent(sid);
    } catch (_) {}
    let cleanUrl = raw.slice(0, fragMatch.index);
    const nestedHttp = cleanUrl.match(/^.+\/(https?:\/\/.+)$/i);
    if (nestedHttp) {
      cleanUrl = nestedHttp[1];
    } else if (/^\/+(https?:\/\/.+)$/i.test(cleanUrl)) {
      cleanUrl = cleanUrl.replace(/^\/+/, "");
    }
    return {
      sourceId: sid,
      url: cleanUrl,
    };
  }

  // 2. Legacy src::<sourceId>::<rawUrl> format (even if prefixed or URL-encoded)
  let idx = raw.indexOf(LINK_PREFIX);
  if (idx === -1 && /src%3a%3a/i.test(raw)) {
    try {
      raw = decodeURIComponent(raw);
      idx = raw.indexOf(LINK_PREFIX);
    } catch (_) {}
  }
  if (idx !== -1) {
    const rest = raw.slice(idx + LINK_PREFIX.length);
    const sep = rest.indexOf("::");
    if (sep !== -1) {
      return {
        sourceId: rest.slice(0, sep),
        url: rest.slice(sep + 2),
      };
    }
  }

  // 3. Mangled legacy link like ":animeheaven::https://..." where scheme was stripped
  const mangled = raw.match(/^:?([a-z0-9_-]+)::(https?:\/\/.+)$/i);
  if (mangled) {
    return { sourceId: mangled[1], url: mangled[2] };
  }

  // 4. Plain URL (possibly with a stray prefix before https://)
  const embeddedHttp = raw.match(/(https?:\/\/.+)$/i);
  if (embeddedHttp && !/^https?:\/\//i.test(raw)) {
    return { sourceId: null, url: embeddedHttp[1] };
  }

  return { sourceId: null, url: raw };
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
 * Strictly enforces HTTPS-only video URLs (plus local loopback / private LAN /
 * Tailscale / .local proxy URLs for optional iOS/iPadOS/desktop HLS proxies)
 * and rejects all public HTTP, P2P, magnet, BitTorrent (.torrent), and IRC/XDCC links.
 */
function isHttpsStreamUrl(rawUrl) {
  const u = String(rawUrl || "").trim();
  const isHttps = /^https:\/\//i.test(u);
  const isPrivateProxy =
    /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}|[a-z0-9-]+\.local)(?::\d+)?\//i.test(
      u
    );
  if (!isHttps && !isPrivateProxy) return false;
  if (/^(magnet|torrent|irc|xdcc|udp|ws|wss):/i.test(u)) return false;
  if (/\.torrent(?:[?#].*)?$/i.test(u)) return false;
  return true;
}

/**
 * Extracts a normalized vertical resolution (e.g. 2160, 1080, 720, 480, 360)
 * from a quality label, URL, or HLS attribute string.
 */
function extractResolution(text) {
  const s = String(text || "");
  const resAttr = s.match(/RESOLUTION=\d+x(\d{3,4})/i);
  if (resAttr) return parseInt(resAttr[1], 10);
  const pMatch = s.match(/(?:^|[^0-9])(2160|1440|1080|720|540|480|360|240)p?(?:[^0-9]|$)/i);
  if (pMatch) return parseInt(pMatch[1], 10);
  if (/\b4k\b/i.test(s)) return 2160;
  return 0;
}

/**
 * Parses an HLS master playlist (#EXT-X-STREAM-INF) into discrete HTTPS
 * quality variants (1080p, 720p, 480p, 360p, etc.), mirroring SubsPlease's
 * explicit per-resolution source selection without P2P or magnets.
 * Skips splitting when separate audio tracks (#EXT-X-MEDIA:TYPE=AUDIO) exist,
 * because playing a bare video variant would lose audio.
 */
function parseHlsMasterVariants(m3u8Text, masterUrl) {
  const text = String(m3u8Text || "");
  if (!text.includes("#EXT-X-STREAM-INF")) return [];
  if (/#EXT-X-MEDIA:[^\r\n]*TYPE=AUDIO/i.test(text)) return [];

  const lines = text.split(/\r?\n/);
  const variants = [];
  let pendingInfo = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("#EXT-X-STREAM-INF:")) {
      pendingInfo = line;
      continue;
    }
    if (line.startsWith("#")) continue;
    if (pendingInfo) {
      let resolved = "";
      if (/^https?:\/\//i.test(line)) {
        resolved = line;
      } else if (line.startsWith("//")) {
        resolved = `https:${line}`;
      } else if (line.startsWith("/")) {
        const originMatch = String(masterUrl || "").match(/^(https?:\/\/[^/]+)/i);
        resolved = originMatch ? `${originMatch[1]}${line}` : resolveUrl(masterUrl, line);
      } else {
        const baseDir = String(masterUrl || "").replace(/[?#].*$/, "").replace(/\/[^/]*$/, "");
        resolved = `${baseDir}/${line}`;
      }

      if (isHttpsStreamUrl(resolved)) {
        const res = extractResolution(pendingInfo) || extractResolution(resolved);
        const bwMatch = pendingInfo.match(/BANDWIDTH=(\d+)/i);
        const bandwidth = bwMatch ? parseInt(bwMatch[1], 10) : 0;
        let inferredRes = res;
        if (!inferredRes && bandwidth > 0) {
          if (bandwidth >= 3500000) inferredRes = 1080;
          else if (bandwidth >= 1500000) inferredRes = 720;
          else if (bandwidth >= 700000) inferredRes = 480;
          else inferredRes = 360;
        }
        variants.push({
          url: resolved,
          resolution: inferredRes,
          bandwidth,
        });
      }
      pendingInfo = null;
    }
  }

  return variants.sort((a, b) => b.resolution - a.resolution || b.bandwidth - a.bandwidth);
}

/**
 * Normalizes any anime source's video list into HTTPS-only, SubsPlease-style
 * discrete quality entries (1080p, 720p, 480p, 360p) sorted by user preference.
 */
async function normalizeAndSortHttpsVideos(ctx, videos, preferredQuality) {
  if (!Array.isArray(videos) || videos.length === 0) return [];

  const httpsOnly = videos.filter((v) => v && isHttpsStreamUrl(v.url));
  const expanded = [];
  const seenUrls = new Set();

  for (const v of httpsOnly) {
    const baseQuality = String(v.quality || "HTTPS").trim();
    const skipExpand = Boolean(v._skipHlsExpand) || /\/proxy\/m3u8\b/i.test(v.url);
    const isHls = !skipExpand && /\.m3u8(?:[?#]|$)/i.test(v.url);
    let variantsAdded = 0;

    if (isHls && ctx && ctx.client && typeof ctx.client.get === "function") {
      try {
        const res = await ctx.client.get(v.url, v.headers || {});
        const body = res && typeof res.body === "string" ? res.body : "";
        const variants = parseHlsMasterVariants(body, v.url);
        for (const variant of variants) {
          if (seenUrls.has(variant.url)) continue;
          seenUrls.add(variant.url);
          const resTag = variant.resolution ? `${variant.resolution}p` : "HLS";
          const hasResTag = new RegExp(`\\b${variant.resolution}p\\b`, "i").test(baseQuality);
          const cleanBase = baseQuality.replace(/\s*-\s*Auto(?:\s*\(HLS\))?/i, "").trim();
          const qualityLabel = hasResTag ? cleanBase : `${cleanBase} - ${resTag}`;
          expanded.push({
            ...v,
            url: variant.url,
            originalUrl: variant.url,
            quality: qualityLabel,
            _res: variant.resolution,
            _isAuto: false,
          });
          variantsAdded++;
        }
      } catch (_err) {
        // Master playlist fetch failed or not reachable; fall back to keeping the master URL directly.
      }
    }

    if (!seenUrls.has(v.url)) {
      seenUrls.add(v.url);
      const res = extractResolution(baseQuality) || extractResolution(v.url);
      const isAuto = variantsAdded > 0 && !res;
      expanded.push({
        ...v,
        originalUrl: v.originalUrl || v.url,
        quality: isAuto ? `${baseQuality} - Auto (HLS)` : baseQuality,
        _res: res,
        _isAuto: isAuto,
      });
    }
  }

  const prefNum = parseInt(String(preferredQuality || ""), 10) || 0;
  expanded.sort((a, b) => {
    if (prefNum > 0) {
      const aExact = a._res === prefNum ? 1 : 0;
      const bExact = b._res === prefNum ? 1 : 0;
      if (aExact !== bExact) return bExact - aExact;

      const aDist = a._res > 0 ? Math.abs(a._res - prefNum) : 99999;
      const bDist = b._res > 0 ? Math.abs(b._res - prefNum) : 99999;
      if (aDist !== bDist) return aDist - bDist;
    }
    if (a._isAuto !== b._isAuto) return a._isAuto ? 1 : -1;
    return (b._res || 0) - (a._res || 0);
  });

  return expanded.map(({ _res, _isAuto, _skipHlsExpand, ...clean }) => clean);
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

  getHeaders(url) {
    const u = String(url || "");
    if (/krussdomi\.com/i.test(u)) {
      return {
        Referer: "https://krussdomi.com/",
        Origin: "https://krussdomi.com",
      };
    }
    if (/kaa\.al/i.test(u)) {
      return {
        Referer: "https://kaa.al/",
      };
    }
    if (/mangapill\.com|readdetectiveconan\.com/i.test(u)) {
      return {
        Referer: "https://mangapill.com/",
      };
    }
    if (/baetoon\.com|poke-black-and-white\.net|red-and-blue\.net/i.test(u)) {
      return {
        Referer: "https://baetoon.com/",
      };
    }
    if (/mangadot\.net/i.test(u)) {
      return {
        Referer: "https://mangadot.net/",
      };
    }
    if (/mangadex\.(org|network)/i.test(u) || this.mediaKind === "manga") {
      return {
        Referer: "https://mangadex.org/",
        "User-Agent": "AnymeX-MultiSource/0.3",
      };
    }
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

    const enabledIds = this.safePrefGet(`${this.prefPrefix}_enabled_sources_v5`, null);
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
    const val = this.safePrefGet(`${this.prefPrefix}_tag_source_name`, false);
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
      ...(item._isExtra ? { _isExtra: true } : {}),
    }));
  }

  _normalizeTitleForMatch(title) {
    return String(title || "")
      .replace(/^\[[^\]]+\]\s*/, "")
      .replace(/[\u2018\u2019]/g, "'")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  _romanizationFold(normTitle) {
    return String(normTitle || "")
      .replace(/uu/g, "u")
      .replace(/ou/g, "o")
      .replace(/oo/g, "o");
  }

  _rankAndFilterAnimeSearch(query, items) {
    const rawQ = String(query || "").trim();
    if (!rawQ || !Array.isArray(items) || items.length <= 1) {
      return (items || []).map(({ _isExtra, ...clean }) => clean);
    }

    const qNorm = this._normalizeTitleForMatch(rawQ);
    const qFold = this._romanizationFold(qNorm);
    const qTokens = qFold.split(" ").filter((t) => t.length >= 2);
    const queryWantsExtra =
      /\b(?:movie|film|ova|ona|oad|specials?|recap|collab|gekijouban|picture\s*drama|summary|fan\s*letter|episode\s+of)\b/i.test(
        rawQ
      );

    const extraTitleRe =
      /\b(?:movie\s*\d*|the\s+movie|film(?:\s*[:\-]|\s*\d+|\s+red|\s+gold|\s+z)?|ova\s*\d*|oad|specials?|recap|collab|gekijouban|picture\s+drama|mini\s+anime|chibi\s+theater|sunny\s+side\s+battle|fan\s+letter|episode\s+of\s+)\b/i;

    const scored = items.map((item, idx) => {
      const cleanName = String(item.name || "").replace(/^\[[^\]]+\]\s*/, "");
      const cNorm = this._normalizeTitleForMatch(cleanName);
      const cFold = this._romanizationFold(cNorm);
      const isExtra = Boolean(item._isExtra) || extraTitleRe.test(cleanName);

      let score = 0;
      if (cNorm === qNorm) {
        score = 100;
      } else if (cFold === qFold) {
        score = 96;
      } else {
        const cTokens = new Set(cFold.split(" ").filter((t) => t.length >= 2));
        let overlap = 0;
        for (const t of qTokens) {
          if (cTokens.has(t)) overlap++;
        }
        if (qTokens.length > 0) {
          score += (overlap / qTokens.length) * 60;
        }
        if (cFold.startsWith(qFold) || qFold.startsWith(cFold)) {
          score += 15;
        }
        const extraChars = Math.abs(cFold.length - qFold.length);
        score += Math.max(0, 20 - extraChars * 0.6);
      }

      if (isExtra && !queryWantsExtra) {
        score -= 45;
      }

      return { item, idx, score, isExtra };
    });

    const hasStrongMainMatch =
      !queryWantsExtra && scored.some((entry) => !entry.isExtra && entry.score >= 55);

    const filtered = hasStrongMainMatch
      ? scored.filter((entry) => !entry.isExtra)
      : scored;

    filtered.sort((a, b) => b.score - a.score || a.idx - b.idx);
    return filtered.map(({ item }) => {
      const { _isExtra, ...clean } = item;
      return clean;
    });
  }

  async runAcrossSources(sources, fn) {
    const ctx = this.createContext();
    const combined = [];
    const errors = [];
    const diags = [];
    let hasNextPage = false;

    if (!sources || sources.length === 0) {
      throw new Error("No enabled sources selected");
    }

    for (const src of sources) {
      try {
        const res = await fn(src, ctx);
        if (res && Array.isArray(res.list) && res.list.length > 0) {
          combined.push(...this.tagItems(src, res.list));
        } else if (res && res._diag) {
          diags.push(`${src.id}: ${res._diag}`);
        } else {
          diags.push(`${src.id}: 0 items`);
        }
        if (res && res.hasNextPage) {
          hasNextPage = true;
        }
      } catch (err) {
        const msg = err && err.message ? err.message : String(err);
        errors.push(`${src.id}: ${msg}`);
        console.log(`[MultiSource:${this.mediaKind}] Source "${src.id}" failed: ${msg}`);
      }
    }

    if (combined.length === 0 && errors.length > 0) {
      throw new Error(`All sources failed (${errors.join(" | ")})`);
    }
    if (combined.length === 0 && diags.length > 0) {
      throw new Error(`No results (${diags.join(" | ")})`);
    }

    return { list: combined, hasNextPage };
  }

  async getPopular(page) {
    const sources = this.getBrowseSources();
    const res = await this.runAcrossSources(sources, (src, ctx) => src.getPopular(ctx, page));
    return {
      list: res.list.map(({ _isExtra, ...clean }) => clean),
      hasNextPage: res.hasNextPage,
    };
  }

  async getLatestUpdates(page) {
    const sources = this.getBrowseSources();
    const res = await this.runAcrossSources(sources, (src, ctx) => src.getLatestUpdates(ctx, page));
    return {
      list: res.list.map(({ _isExtra, ...clean }) => clean),
      hasNextPage: res.hasNextPage,
    };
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
    const res = await this.runAcrossSources(sources, (src, ctx) =>
      src.search(ctx, query, page, filters)
    );
    const list =
      this.mediaKind === "anime"
        ? this._rankAndFilterAnimeSearch(query, res.list)
        : res.list.map(({ _isExtra, ...clean }) => clean);
    return { list, hasNextPage: res.hasNextPage };
  }

  _resolveRoute(encodedUrl) {
    const { sourceId, url } = decodeSourceLink(encodedUrl);
    let src = sourceId ? this.getSourceById(sourceId) : null;
    if (!src) {
      const all = this.getAllSources();
      if (url && /^https?:\/\//i.test(url)) {
        src = all.find(
          (s) => s.baseUrl && url.toLowerCase().startsWith(s.baseUrl.replace(/\/+$/, "").toLowerCase())
        );
      }
      if (!src && url) {
        if (/anime\.php\?|gate\.php/i.test(url)) {
          src = all.find((s) => s.id === "animeheaven");
        } else if (/\/?series\/|-episode-\d+/i.test(url)) {
          src = all.find((s) => s.id === "animegg");
        } else if (/\/api\/v1\/anime\/|\/api\/flix\//i.test(url)) {
          src = all.find((s) => s.id === "reanime");
        } else if (/\/watch\/|anilist\.co\/anime\//i.test(url)) {
          src = all.find((s) => s.id === "anivexa");
        }
      }
      if (!src) {
        src = this.getSourceById(null);
      }
    }
    const safeUrl =
      url && !/^https?:\/\//i.test(url) && src && src.baseUrl
        ? resolveUrl(src.baseUrl, url)
        : url;
    return { src, url: safeUrl };
  }

  async getDetail(encodedUrl) {
    const trimmed = String(encodedUrl || "").trim();
    if (!trimmed || trimmed === "0") {
      throw new Error(
        "No matching title found for auto-match — tap 'Wrong Title?' to pick the anime manually."
      );
    }
    const { src, url } = this._resolveRoute(encodedUrl);
    const ctx = this.createContext();
    const detail = await src.getDetail(ctx, url);

    const chapters = (detail.chapters || []).map((ch) => ({
      name: ch.name,
      url: encodeSourceLink(src.id, ch.url),
      dateUpload: ch.dateUpload || "",
      scanlator: ch.scanlator || src.name,
    }));

    if (chapters.length === 0) {
      const diag = detail._diag ? ` | ${detail._diag}` : "";
      throw new Error(
        `[Bug Report] 0 chapters from "${src.id}" (url=${url}, title=${detail.name || "?"}${diag})`
      );
    }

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
    const { src, url } = this._resolveRoute(encodedUrl);
    if (!src.getPageList) return [];
    return src.getPageList(this.createContext(), url);
  }

  async getVideoList(encodedUrl) {
    const { src, url } = this._resolveRoute(encodedUrl);
    if (!src.getVideoList) return [];
    const ctx = this.createContext();
    const videos = await src.getVideoList(ctx, url);
    const preferredQuality = this.safePrefGet(`${this.prefPrefix}_preferred_quality`, "auto");
    return normalizeAndSortHttpsVideos(ctx, videos, preferredQuality);
  }

  async getHtmlContent(name, encodedUrl) {
    const { src, url } = this._resolveRoute(encodedUrl);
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

    const basePrefs = [
      {
        key: `${this.prefPrefix}_enabled_sources_v5`,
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
          summary: "Prefix titles with [Source Name] (keep off for better AnymeX auto-matching)",
          value: false,
        },
      },
    ];

    if (this.mediaKind === "anime") {
      basePrefs.push({
        key: `${this.prefPrefix}_preferred_quality`,
        listPreference: {
          title: "Preferred Video Quality (HTTPS)",
          summary: "SubsPlease-style quality priority for HTTPS streams (1080p, 720p, 480p, 360p)",
          valueIndex: 0,
          entries: ["Auto (Highest First)", "1080p", "720p", "480p", "360p"],
          entryValues: ["auto", "1080", "720", "480", "360"],
        },
      });
    }

    basePrefs.push({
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
    });

    return [
      ...basePrefs,
      ...all.flatMap((s) => (Array.isArray(s.extraPreferences) ? s.extraPreferences : [])),
    ];
  }
}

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

class DefaultExtension extends MultiSourceProvider {
  constructor() {
    super("manga", MANGA_SOURCES);
  }
}
