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
  "version": "0.4.14",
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

function base64ToBytes(b64) {
  const clean = String(b64 || "").replace(/[^A-Za-z0-9+/=]/g, "");
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(clean, "base64"));
  }
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const out = [];
  for (let i = 0; i < clean.length; i += 4) {
    const c1 = chars.indexOf(clean[i]);
    const c2 = chars.indexOf(clean[i + 1]);
    const c3 = clean[i + 2] === "=" ? -1 : chars.indexOf(clean[i + 2]);
    const c4 = clean[i + 3] === "=" ? -1 : chars.indexOf(clean[i + 3]);
    if (c1 < 0 || c2 < 0) break;
    out.push((c1 << 2) | (c2 >> 4));
    if (c3 >= 0) out.push(((c2 & 15) << 4) | (c3 >> 2));
    if (c4 >= 0) out.push(((c3 & 3) << 6) | c4);
  }
  return new Uint8Array(out);
}

function bytesToUtf8(bytes) {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("utf8");
  }
  if (typeof TextDecoder !== "undefined") {
    return new TextDecoder("utf-8").decode(bytes);
  }
  let str = "";
  for (let i = 0; i < bytes.length; i++) {
    const b1 = bytes[i];
    if (b1 < 0x80) {
      str += String.fromCharCode(b1);
    } else if ((b1 & 0xe0) === 0xc0 && i + 1 < bytes.length) {
      const b2 = bytes[++i];
      str += String.fromCharCode(((b1 & 0x1f) << 6) | (b2 & 0x3f));
    } else if ((b1 & 0xf0) === 0xe0 && i + 2 < bytes.length) {
      const b2 = bytes[++i];
      const b3 = bytes[++i];
      str += String.fromCharCode(((b1 & 0x0f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f));
    } else if ((b1 & 0xf8) === 0xf0 && i + 3 < bytes.length) {
      const b2 = bytes[++i];
      const b3 = bytes[++i];
      const b4 = bytes[++i];
      const cp =
        (((b1 & 0x07) << 18) | ((b2 & 0x3f) << 12) | ((b3 & 0x3f) << 6) | (b4 & 0x3f)) -
        0x10000;
      str += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    }
  }
  return str;
}

function decryptFlixManifest(bodyBuffer, playlistKey) {
  let trimmed;
  if (typeof bodyBuffer === "string") {
    trimmed = bodyBuffer.trim();
  } else if (typeof Buffer !== "undefined" && Buffer.isBuffer(bodyBuffer)) {
    trimmed = bodyBuffer.toString("utf8").trim();
  } else if (bodyBuffer instanceof ArrayBuffer) {
    trimmed = bytesToUtf8(new Uint8Array(bodyBuffer)).trim();
  } else if (ArrayBuffer.isView(bodyBuffer)) {
    trimmed = bytesToUtf8(
      new Uint8Array(bodyBuffer.buffer, bodyBuffer.byteOffset, bodyBuffer.byteLength)
    ).trim();
  } else {
    trimmed = String(bodyBuffer || "").trim();
  }

  if (trimmed.startsWith("#EXTM3U")) return trimmed;

  const key = base64ToBytes(playlistKey);
  if (!key.length) throw new Error("FlixCloud manifest decrypt failed");
  const payload = base64ToBytes(trimmed);
  const out = new Uint8Array(payload.length);

  for (let i = 0; i < payload.length; i++) {
    out[i] = payload[i] ^ key[i % key.length];
  }

  const text = bytesToUtf8(out).trim();
  if (!text.startsWith("#EXTM3U")) throw new Error("FlixCloud manifest decrypt failed");
  return text;
}

function resolveManifestUrl(line, baseUrl) {
  if (!baseUrl || /^https?:\/\//i.test(line)) return line;
  try {
    return new URL(line, baseUrl).toString();
  } catch {
    if (line.startsWith("/")) {
      const originMatch = String(baseUrl).match(/^(https?:\/\/[^/]+)/i);
      return originMatch ? `${originMatch[1]}${line}` : line;
    }
    const dir = String(baseUrl).replace(/[?#].*$/, "").replace(/\/[^/]*$/, "/");
    return `${dir}${line}`;
  }
}

function getManifestUrls(m3u8Text, baseUrl) {
  return String(m3u8Text || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => resolveManifestUrl(line, baseUrl));
}

async function fetchAndDecryptFlixManifest(manifestUrl, playlistKey, client) {
  const headers = {
    "User-Agent": "Mozilla/5.0",
    Referer: "https://flixcloud.cc/",
    Origin: "https://flixcloud.cc",
  };

  if (client && typeof client.get === "function") {
    const res = await client.get(manifestUrl, headers);
    if (res && typeof res.statusCode === "number" && res.statusCode >= 400) {
      throw new Error(`manifest HTTP ${res.statusCode}`);
    }
    return decryptFlixManifest(res ? res.body : "", playlistKey);
  }

  const res = await fetch(manifestUrl, { headers });
  if (!res.ok) throw new Error(`manifest HTTP ${res.status}`);
  const body = await res.arrayBuffer();
  return decryptFlixManifest(body, playlistKey);
}

const flixImageSegmentXorKey = Uint8Array.from([
  157, 42, 241, 71, 179, 142, 92, 112,
  166, 25, 228, 59, 216, 98, 15, 197,
]);

function toByteArray(bodyBuffer) {
  if (typeof Buffer !== "undefined" && Buffer.isBuffer(bodyBuffer)) {
    return bodyBuffer;
  }
  if (bodyBuffer instanceof Uint8Array) {
    return bodyBuffer;
  }
  if (bodyBuffer instanceof ArrayBuffer) {
    return new Uint8Array(bodyBuffer);
  }
  if (ArrayBuffer.isView(bodyBuffer)) {
    return new Uint8Array(bodyBuffer.buffer, bodyBuffer.byteOffset, bodyBuffer.byteLength);
  }
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bodyBuffer);
  }
  return new Uint8Array(bodyBuffer || []);
}

function unwrapFlixImageSegment(bodyBuffer) {
  const body = toByteArray(bodyBuffer);
  let offset = 0;
  let needsXor = false;

  const isWebp =
    body.length > 12 &&
    body[0] === 0x52 &&
    body[1] === 0x49 &&
    body[2] === 0x46 &&
    body[3] === 0x46 &&
    body[8] === 0x57 &&
    body[9] === 0x45 &&
    body[10] === 0x42 &&
    body[11] === 0x50;

  const isPng =
    body.length > 8 &&
    body[0] === 0x89 &&
    body[1] === 0x50 &&
    body[2] === 0x4e &&
    body[3] === 0x47 &&
    body[4] === 0x0d &&
    body[5] === 0x0a &&
    body[6] === 0x1a &&
    body[7] === 0x0a;

  if (isWebp) {
    offset = 12;
    needsXor = body[offset] !== 0x47;
  } else if (isPng) {
    offset = 8;
    needsXor = body[offset] !== 0x47;
  }

  if (!offset) return { body, unwrapped: false };

  const slice = body.subarray(offset);
  const out =
    typeof Buffer !== "undefined" ? Buffer.from(slice) : new Uint8Array(slice);
  if (needsXor) {
    for (let i = 0; i < out.length; i++) {
      out[i] ^= flixImageSegmentXorKey[i % flixImageSegmentXorKey.length];
    }
  }

  return { body: out, unwrapped: true };
}

if (typeof globalThis !== "undefined") {
  globalThis.__flixCloudHelpers = {
    decryptFlixManifest,
    getManifestUrls,
    fetchAndDecryptFlixManifest,
    flixImageSegmentXorKey,
    unwrapFlixImageSegment,
  };
}

async function extractAnivexaVideos(data, requestUrl, client, qualityPrefix) {
  if (!data || typeof data !== "object") return [];
  const topSubtitles = Array.isArray(data.subtitles || data.tracks)
    ? (data.subtitles || data.tracks)
        .filter((sub) => sub && (sub.url || sub.file))
        .map((sub) => ({
          file: resolveManifestUrl(sub.url || sub.file, requestUrl),
          label: sub.language || sub.label || sub.lang || "Subtitle",
        }))
    : [];

  const rawSources = Array.isArray(data.sources)
    ? data.sources
    : Array.isArray(data.streams)
    ? data.streams
    : data.stream && data.stream.url
    ? [data.stream]
    : data.stream_url
    ? [{ url: data.stream_url, server: data.server, audio: data.audio, playlist_key: data.playlist_key || data.key }]
    : data.url
    ? [data]
    : [];

  const videos = [];
  for (const src of rawSources) {
    if (!src || !src.url) continue;
    const absUrl = resolveManifestUrl(src.url, requestUrl);
    const subtitles = Array.isArray(src.subtitles || src.tracks)
      ? (src.subtitles || src.tracks)
          .filter((sub) => sub && (sub.url || sub.file))
          .map((sub) => ({
            file: resolveManifestUrl(sub.url || sub.file, requestUrl),
            label: sub.language || sub.label || sub.lang || "Subtitle",
          }))
      : topSubtitles;
    const pKey =
      src.playlistKey ||
      src.playlist_key ||
      src.key ||
      data.playlistKey ||
      data.playlist_key ||
      data.key;
    let resolvedUrls = [absUrl];
    if (pKey) {
      try {
        const m3u8Text = await fetchAndDecryptFlixManifest(absUrl, pKey, client);
        const isMaster = /#EXT-X-STREAM-INF/i.test(m3u8Text);
        const manifestUrls = isMaster ? getManifestUrls(m3u8Text, absUrl) : [];
        if (manifestUrls.length > 0) {
          resolvedUrls = manifestUrls;
        }
      } catch (decryptErr) {
        console.log(`[Anivexa] Manifest decrypt failed: ${decryptErr}`);
      }
    }
    const baseHeaders = src.headers || data.headers || null;
    const serverLabel = src.quality || src.label || src.server || src.name || "Auto";
    const audioTag = src.audio ? ` (${String(src.audio).toUpperCase()})` : "";
    const quality = qualityPrefix
      ? `${qualityPrefix}${serverLabel}${audioTag}`
      : `${serverLabel}${audioTag}`;

    for (const streamUrl of resolvedUrls) {
      const isFlix = /flixcloud\.cc/i.test(streamUrl) || !!pKey;
      const headers =
        baseHeaders && Object.keys(baseHeaders).length > 0
          ? baseHeaders
          : isFlix
          ? {
              Referer: "https://flixcloud.cc/",
              Origin: "https://flixcloud.cc",
            }
          : {};
      videos.push({
        url: streamUrl,
        originalUrl: absUrl,
        quality,
        headers,
        subtitles,
      });
    }
  }
  return videos;
}

const DIRECT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

function stripHtmlTags(html) {
  return String(html || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function getHtmlAttr(tag, name) {
  const m = String(tag || "").match(
    new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i")
  );
  return m ? stripHtmlTags(m[1] !== undefined ? m[1] : m[2] || "") : "";
}

function extractSeasonMarker(title) {
  const s = String(title || "").trim();
  const m1 = s.match(/\bseason\s*(\d+)\b/i);
  if (m1) return parseInt(m1[1], 10);
  const m2 = s.match(/\b(\d+)(?:st|nd|rd|th)\s+season\b/i);
  if (m2) return parseInt(m2[1], 10);
  const m3 = s.match(/\bs(\d+)\b/i);
  if (m3) return parseInt(m3[1], 10);
  const romanMap = { II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8 };
  const m4 = s.match(/(?:^|[\s:?!-])(VIII|VII|VI|IV|III|II|V)(?:$|[\s:?!-])/);
  if (m4 && romanMap[m4[1]]) return romanMap[m4[1]];
  return 1;
}

function buildTitleQueryVariants(title) {
  const q = String(title || "")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .trim();
  const variants = [];
  const add = (s) => {
    const v = String(s || "").replace(/\s+/g, " ").trim();
    if (v && v.length >= 2 && !variants.includes(v)) variants.push(v);
  };
  add(q);
  add(q.replace(/\bS(\d+)\b/i, "Season $1"));
  add(q.split(/[:–—]| - /)[0]);
  const stripped = q
    .replace(/\b(?:season\s*\d+|\d+(?:st|nd|rd|th)\s+season|part\s*\d+|cour\s*\d+|s\d+)\b/gi, "")
    .replace(/(?:^|[\s:?!-])(VIII|VII|VI|IV|III|II|V)(?:$|[\s:?!-])/g, " ")
    .replace(/\([^)]*\)/g, "");
  add(stripped);
  add(stripped.split(/[:–—]| - /)[0]);
  const words = stripped.replace(/[^\w\s-]/g, " ").trim().split(/\s+/).filter(Boolean);
  if (words.length >= 3) add(words.slice(0, 2).join(" "));
  if (words.length >= 2 && words[0].length >= 4) add(words[0]);
  return variants;
}

function scoreTitleMatch(queryTitle, candidateTitle) {
  const norm = (s) =>
    String(s || "")
      .replace(/[\u2018\u2019]/g, "'")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  const qNorm = norm(queryTitle);
  const cNorm = norm(candidateTitle);
  if (!qNorm || !cNorm) return 0;
  if (qNorm === cNorm) return 100;

  const qTokens = new Set(qNorm.split(" ").filter((t) => t.length >= 2));
  const cTokens = new Set(cNorm.split(" ").filter((t) => t.length >= 2));
  let overlap = 0;
  for (const t of qTokens) {
    if (cTokens.has(t)) overlap++;
  }
  const tokenScore = qTokens.size > 0 ? (overlap / qTokens.size) * 60 : 0;

  const qSeason = extractSeasonMarker(queryTitle);
  const cSeason = extractSeasonMarker(candidateTitle);
  const seasonScore = qSeason === cSeason ? 25 : -15;

  const qPart = (String(queryTitle).match(/\bpart\s*(\d+)\b/i) || [])[1] || "";
  const cPart = (String(candidateTitle).match(/\bpart\s*(\d+)\b/i) || [])[1] || "";
  const partScore = qPart && cPart ? (qPart === cPart ? 15 : -20) : 0;

  return tokenScore + seasonScore + partScore;
}

function extractChapterEpNum(chapterName) {
  const m = String(chapterName || "").match(/(?:episode|ep\.?)\s*(\d+(?:\.\d+)?)/i);
  return m ? parseFloat(m[1]) : NaN;
}

/**
 * Resolves playable HTTPS-only streams (native iOS/iPadOS/desktop compatible,
 * zero local proxy required) in parallel across built-in direct HTTPS providers:
 *   1. KickAssAnime (1080p/720p/360p standard HLS + multi-audio + English VTT subtitles)
 *   2. AnimeGG (direct 1080p/720p/480p MP4)
 *   3. AnimeHeaven (direct MP4)
 */
async function resolveDirectHttpsFallback(ctx, showName, epNum, labelPrefix, excludeIds) {
  const targetEpNum = parseFloat(String(epNum || "").trim());
  const cleanShow = String(showName || "")
    .replace(/[\u2018\u2019]/g, "'")
    .trim();
  if (!cleanShow || Number.isNaN(targetEpNum)) return [];

  const queries = buildTitleQueryVariants(cleanShow);
  const lowerShow = cleanShow.toLowerCase();
  const excluded = new Set(Array.isArray(excludeIds) ? excludeIds : []);
  const providerIds = ["kaa", "animegg", "animeheaven"].filter((id) => !excluded.has(id));

  const results = await Promise.all(
    providerIds.map(async (pid) => {
      const provider = ANIME_SOURCES.find((s) => s.id === pid);
      if (!provider || !provider.search || !provider.getDetail || !provider.getVideoList) return [];
      try {
        let candidates = [];
        for (const q of queries) {
          const searchRes = await provider.search(ctx, q, 1);
          if (searchRes && Array.isArray(searchRes.list) && searchRes.list.length > 0) {
            candidates = searchRes.list;
            break;
          }
        }
        if (candidates.length === 0) return [];

        const filtered = candidates.filter((c) => {
          const n = String(c && c.name ? c.name : "").toLowerCase();
          if (!n || !c.link) return false;
          if (!lowerShow.includes("korean") && /\bkorean\s+dub\b/.test(n)) return false;
          if (!lowerShow.includes("chinese") && /\bchinese\s+dub\b/.test(n)) return false;
          if (!lowerShow.includes("movie") && /\bmovie\b/.test(n)) return false;
          if (!lowerShow.includes("ova") && /\bova\b/.test(n)) return false;
          return true;
        });

        const pool = filtered.length > 0 ? filtered : candidates;
        const maxCands = targetEpNum > 13 ? 3 : 2;
        const scored = pool
          .map((c) => ({
            ...c,
            _score: scoreTitleMatch(cleanShow, c.name),
            _season: extractSeasonMarker(c.name),
          }))
          .sort((a, b) => b._score - a._score)
          .slice(0, maxCands);

        let matchedChapter = null;
        const details = [];

        for (const cand of scored) {
          const det = await provider.getDetail(ctx, cand.link);
          const chapters = det && Array.isArray(det.chapters) ? det.chapters : [];
          const exact = chapters.find((ch) => extractChapterEpNum(ch.name) === targetEpNum);
          if (exact && exact.url) {
            matchedChapter = exact;
            break;
          }
          details.push({ cand, chapters });
        }

        // Multi-season continuous episode numbering fallback (e.g., Ep 25 -> Season 2 Ep 13)
        if (!matchedChapter && details.length > 1) {
          const bySeason = details.slice().sort((a, b) => a.cand._season - b.cand._season);
          let offset = 0;
          for (const { chapters } of bySeason) {
            const epNums = chapters
              .map((ch) => extractChapterEpNum(ch.name))
              .filter((n) => !Number.isNaN(n) && Number.isInteger(n) && n > 0);
            const maxEp = epNums.length > 0 ? Math.max(...epNums) : 0;
            const localTarget = targetEpNum - offset;
            if (localTarget > 0) {
              const found = chapters.find((ch) => extractChapterEpNum(ch.name) === localTarget);
              if (found && found.url) {
                matchedChapter = found;
                break;
              }
            }
            offset += maxEp;
          }
        }

        if (!matchedChapter || !matchedChapter.url) return [];
        const providerVideos = await provider.getVideoList(ctx, matchedChapter.url);
        const out = [];
        for (const v of providerVideos || []) {
          if (!v || !/^https:\/\//i.test(String(v.url || ""))) continue;
          out.push({
            ...v,
            quality: `${labelPrefix} (${provider.name}) · ${v.quality || "Direct"}`,
          });
        }
        return out;
      } catch (_err) {
        return [];
      }
    })
  );

  return results.flat();
}

const ANIME_SOURCES = [
  {
    id: "kaa",
    name: "KickAssAnime",
    baseUrl: "https://kaa.al",
    lang: "en",
    enabledByDefault: true,
    _headers() {
      return {
        "User-Agent": DIRECT_UA,
        Accept: "application/json",
        Referer: `${this.baseUrl}/`,
      };
    },
    _posterUrl(poster) {
      if (!poster || typeof poster !== "object") return "";
      const key = poster.hq || poster.sm || "";
      if (!key) return "";
      return /^https?:\/\//i.test(key) ? key : `${this.baseUrl}/image/poster/${key}.jpg`;
    },
    _mapCard(item, query) {
      const en = String(item.title_en || "").trim();
      const romaji = String(item.title || "").trim();
      let name = en || romaji || String(item.slug || "").trim();
      if (query && en && romaji && en !== romaji) {
        if (scoreTitleMatch(query, romaji) > scoreTitleMatch(query, en)) {
          name = romaji;
        }
      }
      const isExtra = /^(?:movie|ova|ona|special|music)$/i.test(String(item.type || "").trim());
      return {
        name,
        link: `${this.baseUrl}/api/show/${encodeURIComponent(item.slug)}`,
        imageUrl: this._posterUrl(item.poster),
        ...(isExtra ? { _isExtra: true } : {}),
      };
    },
    async getPopular(ctx, page) {
      const p = Math.max(1, Number(page) || 1);
      const res = await ctx.client.get(`${this.baseUrl}/api/show/popular?page=${p}`, this._headers());
      const data = JSON.parse(res.body || "{}");
      const rows = Array.isArray(data.result) ? data.result : [];
      return {
        list: rows.filter((r) => r && r.slug).map((r) => this._mapCard(r)),
        hasNextPage: p < (Number(data.page_count) || 1),
      };
    },
    async getLatestUpdates(ctx, page) {
      const p = Math.max(1, Number(page) || 1);
      const res = await ctx.client.get(`${this.baseUrl}/api/show/recent?page=${p}`, this._headers());
      const data = JSON.parse(res.body || "{}");
      const rows = Array.isArray(data.result) ? data.result : [];
      const seen = new Set();
      const list = [];
      for (const r of rows) {
        if (!r || !r.slug || seen.has(r.slug)) continue;
        seen.add(r.slug);
        list.push(this._mapCard(r));
      }
      return {
        list,
        hasNextPage: rows.length >= 10,
      };
    },
    async _fsearch(ctx, query, page) {
      const res = await ctx.client.post(
        `${this.baseUrl}/api/fsearch`,
        {
          ...this._headers(),
          "Content-Type": "application/json",
          Origin: this.baseUrl,
        },
        { page: Math.max(1, Number(page) || 1), query }
      );
      const data = JSON.parse(res.body || "{}");
      return Array.isArray(data.result) ? data.result : [];
    },
    async search(ctx, query, page) {
      const q = String(query || "").trim();
      if (!q) return this.getPopular(ctx, page);
      const p = Math.max(1, Number(page) || 1);
      let rows = await this._fsearch(ctx, q, p);
      if (rows.length === 0 && p === 1) {
        for (const variant of buildTitleQueryVariants(q).slice(1, 4)) {
          rows = await this._fsearch(ctx, variant, 1);
          if (rows.length > 0) break;
        }
      }
      const playable = rows.filter((r) => {
        if (!r || !r.slug) return false;
        if (/not[\s_-]*yet[\s_-]*(?:aired|released)/i.test(String(r.status || ""))) return false;
        if (Array.isArray(r.locales) && r.locales.length === 0) return false;
        return true;
      });
      return {
        list: playable.map((r) => this._mapCard(r, q)),
        hasNextPage: rows.length >= 15,
      };
    },
    async getDetail(ctx, url) {
      const cleanUrl = String(url || "").split("#")[0].split("?")[0];
      const slugMatch = cleanUrl.match(/\/api\/show\/([^/?#]+)/);
      const slug = slugMatch ? decodeURIComponent(slugMatch[1]) : "";
      const res = await ctx.client.get(cleanUrl, this._headers());
      const info = JSON.parse(res.body || "{}");
      const showSlug = info.slug || slug;

      const locales = Array.isArray(info.locales) ? info.locales : [];
      const langTags = [];
      if (locales.includes("ja-JP")) langTags.push("SUB");
      if (locales.includes("en-US")) langTags.push("DUB");
      if (langTags.length === 0 && locales.length > 0) langTags.push(locales[0]);
      const scanlator = langTags.length ? `KickAssAnime (${langTags.join("/")})` : "KickAssAnime";
      const epLang = locales.includes("ja-JP") ? "ja-JP" : locales[0] || "ja-JP";

      const rawEps = [];
      if (String(info.type || "").toLowerCase() === "movie" && info.watch_uri) {
        const m = String(info.watch_uri).match(/\/(ep-(\d+(?:\.\d+)?)-([a-f0-9]+))$/i);
        if (m) {
          rawEps.push({
            num: parseFloat(m[2]) || 1,
            name: `Movie`,
            url: `${this.baseUrl}/api/show/${encodeURIComponent(showSlug)}/episode/${m[1]}`,
            scanlator,
          });
        }
      }

      if (rawEps.length === 0 && showSlug) {
        const firstRes = await ctx.client.get(
          `${this.baseUrl}/api/show/${encodeURIComponent(showSlug)}/episodes?ep=1&lang=${encodeURIComponent(epLang)}`,
          this._headers()
        );
        const firstData = JSON.parse(firstRes.body || "{}");
        const all = Array.isArray(firstData.result) ? [...firstData.result] : [];
        const pages = Array.isArray(firstData.pages) ? firstData.pages.slice(1, 30) : [];
        if (pages.length > 0) {
          const restBatches = await Promise.all(
            pages.map(async (pg) => {
              const startEp = pg && Array.isArray(pg.eps) ? pg.eps[0] : null;
              if (!startEp) return [];
              try {
                const pRes = await ctx.client.get(
                  `${this.baseUrl}/api/show/${encodeURIComponent(showSlug)}/episodes?ep=${encodeURIComponent(startEp)}&lang=${encodeURIComponent(epLang)}`,
                  this._headers()
                );
                const pData = JSON.parse(pRes.body || "{}");
                return Array.isArray(pData.result) ? pData.result : [];
              } catch (_err) {
                return [];
              }
            })
          );
          for (const batch of restBatches) all.push(...batch);
        }
        const seenNums = new Set();
        for (const e of all) {
          if (!e || !e.slug) continue;
          const num = Number(e.episode_number);
          if (!Number.isFinite(num) || seenNums.has(num)) continue;
          seenNums.add(num);
          const epSlug = `ep-${e.episode_string || num}-${e.slug}`;
          const epTitle = e.title ? `Ep. ${num}: ${e.title}` : `Episode ${num}`;
          rawEps.push({
            num,
            name: epTitle,
            url: `${this.baseUrl}/api/show/${encodeURIComponent(showSlug)}/episode/${encodeURIComponent(epSlug)}`,
            scanlator,
          });
        }
      }

      // Sort newest-first so AnymeX displays Episode 1 -> N in ascending order
      rawEps.sort((a, b) => b.num - a.num);

      return {
        name: String(info.title_en || info.title || showSlug).trim(),
        imageUrl: this._posterUrl(info.poster),
        description: String(info.synopsis || "").trim(),
        genre: Array.isArray(info.genres) ? info.genres : [],
        status: String(info.status || "").toLowerCase().includes("finish") ? 1 : 0,
        chapters: rawEps.map(({ name, url: chUrl, scanlator: sc }) => ({
          name,
          url: chUrl,
          scanlator: sc,
        })),
        _diag:
          rawEps.length === 0
            ? `No streams uploaded on KickAssAnime (locales=[${locales.join(",")}])`
            : "",
      };
    },
    _normalizeKaaUrl(raw) {
      let u = String(raw || "").trim();
      if (!u) return "";
      u = u.replace(/^(https?:)\/{3,}/i, "$1//");
      if (u.startsWith("//")) u = `https:${u}`;
      return u;
    },
    _extractPlayerData(html) {
      const raw = String(html || "");
      let manifestUrl = "";
      const subs = [];
      const seenSubs = new Set();

      const addSub = (file, label) => {
        const cleanUrl = this._normalizeKaaUrl(file);
        if (!cleanUrl || !/^https:\/\//i.test(cleanUrl) || seenSubs.has(cleanUrl)) return;
        seenSubs.add(cleanUrl);
        subs.push({ file: cleanUrl, label: String(label || "Subtitle").trim() });
      };

      // 1. Parse Astro props="..." JSON (handles CatStream //bl.krussdomi.com/playlist/... and VidStreaming)
      const propsMatch = raw.match(/\bprops="([^"]+)"/i);
      if (propsMatch) {
        try {
          const decoded = propsMatch[1]
            .replace(/&quot;/g, '"')
            .replace(/&amp;/g, "&")
            .replace(/&#39;|&#039;/g, "'")
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">");
          const props = JSON.parse(decoded);
          if (props && Array.isArray(props.manifest) && typeof props.manifest[1] === "string") {
            manifestUrl = this._normalizeKaaUrl(props.manifest[1]);
          }
          const subTuple = props && Array.isArray(props.subtitles) ? props.subtitles[1] : null;
          if (Array.isArray(subTuple)) {
            for (const item of subTuple) {
              const obj = Array.isArray(item) ? item[1] : item;
              if (!obj || typeof obj !== "object") continue;
              const srcVal = Array.isArray(obj.src) ? obj.src[1] : obj.src;
              const nameVal = Array.isArray(obj.name) ? obj.name[1] : obj.name;
              const langVal = Array.isArray(obj.language) ? obj.language[1] : obj.language;
              if (srcVal) addSub(srcVal, nameVal || langVal || "Subtitle");
            }
          }
        } catch (_err) {
          // Fall back to regex extraction below
        }
      }

      // 2. Regex fallback for manifest and subtitles (handles simplified/partial HTML)
      if (!manifestUrl) {
        const mMatch = raw.match(
          /(?:&quot;|")manifest(?:&quot;|"):\[0,(?:&quot;|")([^"&]+\.m3u8[^"&]*)(?:&quot;|")\]/i
        );
        if (mMatch) manifestUrl = this._normalizeKaaUrl(mMatch[1]);
      }

      if (subs.length === 0) {
        const re =
          /&quot;name&quot;:\[0,&quot;([^&]+)&quot;\][\s\S]{0,160}?&quot;src&quot;:\[0,&quot;((?:https?:\/+|\/\/)[^&]+\.(?:vtt|ass|srt))&quot;\]/gi;
        let m;
        while ((m = re.exec(raw)) !== null) {
          addSub(m[2], m[1]);
        }
      }

      // Put English subtitles first
      subs.sort((a, b) => {
        const aEn = /^english$/i.test(a.label) ? 0 : /english/i.test(a.label) ? 1 : 2;
        const bEn = /^english$/i.test(b.label) ? 0 : /english/i.test(b.label) ? 1 : 2;
        return aEn - bEn;
      });
      return { manifestUrl, subtitles: subs };
    },
    async getVideoList(ctx, url) {
      const res = await ctx.client.get(url, this._headers());
      const data = JSON.parse(res.body || "{}");
      const servers = Array.isArray(data.servers) ? data.servers : [];
      const videos = [];

      for (const s of servers) {
        if (!s || !s.src) continue;
        if (/[?&]type=dash\b/i.test(s.src)) continue;
        const idMatch = String(s.src).match(/[?&]id=([^&]+)/);
        const streamId = idMatch ? idMatch[1] : "";

        const hlsHeaders = {
          Referer: "https://krussdomi.com/",
          Origin: "https://krussdomi.com",
          "User-Agent": DIRECT_UA,
        };

        let masterUrl = "";
        let subtitles = [];
        try {
          const pRes = await ctx.client.get(s.src, {
            Referer: `${this.baseUrl}/`,
            "User-Agent": DIRECT_UA,
          });
          const parsed = this._extractPlayerData(pRes.body);
          masterUrl = parsed.manifestUrl;
          subtitles = parsed.subtitles;
        } catch (_err) {
          // Fall back to default manifest URL below
        }

        if (!masterUrl && streamId) {
          masterUrl = `https://hls.krussdomi.com/manifest/${streamId}/master.m3u8`;
        }
        if (!masterUrl) continue;

        let maxRes = 0;
        try {
          const mRes = await ctx.client.get(masterUrl, hlsHeaders);
          if (mRes && typeof mRes.statusCode === "number" && mRes.statusCode >= 400) continue;
          const mTxt = String(mRes.body || "");
          if (!mTxt.startsWith("#EXTM3U")) continue;
          const resMatches = mTxt.matchAll(/RESOLUTION=\d+x(\d{3,4})/gi);
          for (const rm of resMatches) {
            const r = parseInt(rm[1], 10);
            if (r > maxRes) maxRes = r;
          }
        } catch (_err) {
          // Keep master URL even if verification request fails
        }

        const resLabel = maxRes > 0 ? `${maxRes}p` : "Auto";
        videos.push({
          url: masterUrl,
          originalUrl: masterUrl,
          quality: `${s.name || "KickAssAnime"} ${resLabel} (HLS)`,
          headers: hlsHeaders,
          subtitles,
        });
      }

      if (videos.length === 0 && (data.title_en || data.title) && data.episode_number) {
        const fallback = await resolveDirectHttpsFallback(
          ctx,
          data.title_en || data.title,
          data.episode_number,
          "KickAssAnime Fallback",
          ["kaa"]
        );
        videos.push(...fallback);
      }

      return videos;
    },
  },
  {
    id: "animeheaven",
    name: "AnimeHeaven",
    baseUrl: "https://animeheaven.me",
    lang: "en",
    enabledByDefault: true,
    _headers(referer) {
      return {
        "User-Agent": DIRECT_UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        Referer: referer || `${this.baseUrl}/`,
      };
    },
    _parseList(html) {
      const list = [];
      const seen = new Set();
      const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
      let m;
      while ((m = re.exec(html)) !== null) {
        const href = getHtmlAttr(m[1], "href");
        const idMatch = href.match(/anime\.php\?([a-zA-Z0-9_-]+)/i);
        if (!idMatch) continue;
        const id = idMatch[1];
        if (seen.has(id)) continue;
        const inner = m[2];
        const fastMatch = inner.match(
          /<([a-z][a-z0-9]*)\b[^>]*class=["'][^"']*\bfastname\b[^"']*["'][^>]*>([\s\S]*?)<\/\1>/i
        );
        const imgTag = (inner.match(/<img\b[^>]*>/i) || [""])[0];
        const rawTitle =
          (fastMatch ? stripHtmlTags(fastMatch[2]) : "") ||
          getHtmlAttr(imgTag, "alt") ||
          stripHtmlTags(inner);
        const title = rawTitle.replace(/\s+Banner$/i, "").trim();
        if (!title || title.length < 2) continue;
        const imgSrc = getHtmlAttr(imgTag, "src");
        const imageUrl = imgSrc
          ? imgSrc.startsWith("http")
            ? imgSrc
            : `${this.baseUrl}/${imgSrc.replace(/^\/+/, "")}`
          : "";
        seen.add(id);
        list.push({
          name: title,
          link: `${this.baseUrl}/anime.php?${id}`,
          imageUrl,
        });
      }
      return { list, hasNextPage: false };
    },
    async getPopular(ctx) {
      const res = await ctx.client.get(`${this.baseUrl}/popular.php`, this._headers());
      if (res && typeof res.statusCode === "number" && res.statusCode >= 400) {
        throw new Error(`HTTP ${res.statusCode}`);
      }
      return this._parseList(res.body || "");
    },
    async getLatestUpdates(ctx) {
      const res = await ctx.client.get(`${this.baseUrl}/new.php`, this._headers());
      if (res && typeof res.statusCode === "number" && res.statusCode >= 400) {
        throw new Error(`HTTP ${res.statusCode}`);
      }
      return this._parseList(res.body || "");
    },
    async search(ctx, query) {
      const q = String(query || "").trim();
      let res = await ctx.client.get(
        `${this.baseUrl}/search.php?s=${encodeURIComponent(q)}`,
        this._headers()
      );
      if (res && typeof res.statusCode === "number" && res.statusCode >= 400) {
        throw new Error(`HTTP ${res.statusCode}`);
      }
      let parsed = this._parseList(res.body || "");
      if (parsed.list.length === 0 && q) {
        const folded = q
          .replace(/[:;!?.,–—-]+/g, " ")
          .replace(/uu/gi, "u")
          .replace(/ou/gi, "o")
          .replace(/\s+/g, " ")
          .trim();
        if (folded && folded.toLowerCase() !== q.toLowerCase()) {
          try {
            const retryRes = await ctx.client.get(
              `${this.baseUrl}/search.php?s=${encodeURIComponent(folded)}`,
              this._headers()
            );
            if (retryRes && (!retryRes.statusCode || retryRes.statusCode < 400)) {
              const retryParsed = this._parseList(retryRes.body || "");
              if (retryParsed.list.length > 0) {
                res = retryRes;
                parsed = retryParsed;
              }
            }
          } catch (_err) {
            // Keep original empty result
          }
        }
      }
      const qCompact = q.toLowerCase().replace(/[^a-z0-9]/g, "");
      if (qCompact && parsed.list.length > 1) {
        parsed.list.sort((a, b) => {
          const ac = String(a.name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
          const bc = String(b.name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
          const score = (s) => (s === qCompact ? 3 : s.startsWith(qCompact) ? 2 : s.includes(qCompact) ? 1 : 0);
          return score(bc) - score(ac);
        });
      }
      if (parsed.list.length === 0) {
        const body = res.body || "";
        const tm = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        parsed._diag = `HTTP ${res.statusCode || "?"}, len=${body.length}, title=${tm ? stripHtmlTags(tm[1]).slice(0, 50) : "none"}`;
      }
      return parsed;
    },
    async getDetail(ctx, url) {
      const res = await ctx.client.get(url, this._headers());
      const html = res.body || "";
      const idMatch = String(url).match(/anime\.php\?([a-zA-Z0-9_-]+)/i);
      const animeId = idMatch ? idMatch[1] : "";

      const titleMatch =
        html.match(/<div\b[^>]*class=["'][^"']*\binfotitle\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i) ||
        html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const name = titleMatch
        ? stripHtmlTags(titleMatch[1]).replace(/\s*[-|]\s*AnimeHeaven.*$/i, "").trim()
        : `AnimeHeaven #${animeId}`;

      const descMatch = html.match(
        /<div\b[^>]*class=["'][^"']*\binfodes\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i
      );
      const description = descMatch ? stripHtmlTags(descMatch[1]) : "";

      const posterMatch = html.match(
        /<img\b[^>]*class=["'][^"']*\bposterimg\b[^"']*["'][^>]*>/i
      );
      const posterSrc = posterMatch ? getHtmlAttr(posterMatch[0], "src") : "";
      const imageUrl = posterSrc
        ? posterSrc.startsWith("http")
          ? posterSrc
          : `${this.baseUrl}/${posterSrc.replace(/^\/+/, "")}`
        : "";

      const episodes = [];
      const seenKeys = new Set();
      const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
      let m;
      while ((m = re.exec(html)) !== null) {
        const attrsStr = [
          getHtmlAttr(m[1], "onmouseover"),
          getHtmlAttr(m[1], "onclick"),
          getHtmlAttr(m[1], "href"),
        ].join(" ");
        const inner = m[2];
        const text = stripHtmlTags(inner);
        if (!/(?:gate[ha]\s*\(|gate\.php|episode)/i.test(`${attrsStr} ${text}`)) continue;

        const keyMatch =
          attrsStr.match(/gate[ha]\s*\(\s*["']([^"']+)["']/i) ||
          attrsStr.match(/gate[ha]\s*\(\s*([^,)\s]+)/i) ||
          getHtmlAttr(m[1], "href").match(/[?&](?:key|id)=([^&#]+)/i);
        const key = keyMatch ? keyMatch[1].trim() : "";
        if (!key || seenKeys.has(key)) continue;

        const w2 = inner.match(
          /<[^>]*class=["'][^"']*\bwatch2\b[^"']*["'][^>]*>([\s\S]*?)<\/[^>]+>/i
        );
        const rawNum =
          (w2 ? stripHtmlTags(w2[1]) : "") ||
          (text.match(/episode\s*([0-9]+(?:\.[0-9]+)?)/i) || [])[1] ||
          (text.match(/^([0-9]+(?:\.[0-9]+)?)$/) || [])[1] ||
          "";
        if (!rawNum) continue;
        const num = Number(rawNum.replace(/^0+(\d)/, "$1"));
        if (!Number.isFinite(num)) continue;

        seenKeys.add(key);
        episodes.push({
          num,
          name: `Episode ${num}`,
          url: `${this.baseUrl}/gate.php?key=${encodeURIComponent(key)}&anime=${encodeURIComponent(
            animeId
          )}`,
          scanlator: "AnimeHeaven (SUB)",
        });
      }

      // Mangayomi/AnymeX expects newest episode first (AnymeX reverses chapters on display)
      episodes.sort((a, b) => b.num - a.num);
      if (res && typeof res.statusCode === "number" && res.statusCode >= 400) {
        throw new Error(`[animeheaven] HTTP ${res.statusCode} for ${url}`);
      }
      if (episodes.length === 0) {
        throw new Error(
          `[animeheaven] 0 episodes (HTTP ${res && res.statusCode ? res.statusCode : "?"}, len=${html.length}, url=${url}, title=${name})`
        );
      }
      return {
        name,
        imageUrl,
        description,
        chapters: episodes.map(({ name: chName, url: chUrl, scanlator }) => ({
          name: chName,
          url: chUrl,
          scanlator,
        })),
      };
    },
    async getVideoList(ctx, url) {
      const keyMatch = String(url).match(/[?&]key=([^&#]+)/i);
      const animeMatch = String(url).match(/[?&]anime=([^&#]+)/i);
      const key = keyMatch ? decodeURIComponent(keyMatch[1]) : "";
      const animeId = animeMatch ? decodeURIComponent(animeMatch[1]) : "";
      if (!key) return [];

      const referer = animeId ? `${this.baseUrl}/anime.php?${animeId}` : `${this.baseUrl}/`;
      const res = await ctx.client.get(`${this.baseUrl}/gate.php`, {
        ...this._headers(referer),
        Origin: this.baseUrl,
        Cookie: `key=${key}`,
      });
      const html = res.body || "";

      // Prefer sources inside <video id="vid"> (skips decoy <video> elements)
      const vidMatch = html.match(/<video\b[^>]*\bid=["']vid["'][^>]*>[\s\S]*?<\/video>/i);
      const scanHtml = vidMatch ? vidMatch[0] : html;

      const rawItems = [];
      const seen = new Set();
      const srcRe = /<source\b([^>]*)>/gi;
      let m;
      while ((m = srcRe.exec(scanHtml)) !== null) {
        const attrs = m[1];
        let src = getHtmlAttr(attrs, "src").trim();
        if (src.startsWith("//")) src = `https:${src}`;
        if (!/^https?:\/\//i.test(src)) continue;
        if (/[?&](?:bot|error\d*)(?:$|&)/i.test(src)) continue;
        if (seen.has(src)) continue;
        seen.add(src);
        const rawRes =
          getHtmlAttr(attrs, "size") ||
          getHtmlAttr(attrs, "label") ||
          getHtmlAttr(attrs, "data-res") ||
          "";
        const resMatch = `${rawRes} ${src}`.match(/\b(2160|1440|1080|720|540|480|360)p?\b/i);
        rawItems.push({ url: src, res: resMatch ? `${resMatch[1]}p` : "" });
      }

      return rawItems.map((item, i) => {
        const resTag = item.res ? `${item.res} MP4` : "Direct MP4";
        return {
          url: item.url,
          originalUrl: item.url,
          quality:
            rawItems.length === 1
              ? `AnimeHeaven (${resTag})`
              : `AnimeHeaven Server ${i + 1} (${resTag})`,
          headers: {
            Referer: `${this.baseUrl}/`,
            Origin: this.baseUrl,
            "User-Agent": DIRECT_UA,
          },
        };
      });
    },
  },
  {
    id: "animegg",
    name: "AnimeGG",
    baseUrl: "https://www.animegg.org",
    lang: "en",
    enabledByDefault: true,
    _headers(referer) {
      return {
        "User-Agent": DIRECT_UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        Referer: referer || `${this.baseUrl}/`,
      };
    },
    _parseSeriesList(html) {
      const list = [];
      const seen = new Set();

      // Search results (<a class="mse" href="/series/...">)
      const mseRe = /<a\b[^>]*class=["'][^"']*\bmse\b[^"']*["'][^>]*>[\s\S]*?<\/a>/gi;
      let m;
      while ((m = mseRe.exec(html)) !== null) {
        const tag = (m[0].match(/<a\b[^>]*>/i) || [""])[0];
        const href = getHtmlAttr(tag, "href");
        const slugMatch = href.match(/^\/series\/([^/?#]+)/);
        if (!slugMatch || seen.has(slugMatch[1])) continue;
        const heading =
          m[0].match(/<h2[^>]*>([\s\S]*?)<\/h2>/i) ||
          m[0].match(/<strong[^>]*>([\s\S]*?)<\/strong>/i);
        const title = heading ? stripHtmlTags(heading[1]) : slugMatch[1].replace(/-/g, " ");
        const imgTag = (m[0].match(/<img\b[^>]*>/i) || [""])[0];
        const imgSrc = getHtmlAttr(imgTag, "src");
        const imageUrl = imgSrc
          ? imgSrc.startsWith("http")
            ? imgSrc
            : `${this.baseUrl}${imgSrc.startsWith("/") ? "" : "/"}${imgSrc}`
          : "";
        seen.add(slugMatch[1]);
        list.push({
          name: title,
          link: `${this.baseUrl}/series/${slugMatch[1]}`,
          imageUrl,
        });
      }
      if (list.length > 0) return { list, hasNextPage: false };

      // Popular / releases cards
      const aRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
      while ((m = aRe.exec(html)) !== null) {
        const href = getHtmlAttr(m[1], "href");
        const slugMatch = href.match(/^\/series\/([^/?#]+)/);
        if (!slugMatch || seen.has(slugMatch[1])) continue;
        const text = stripHtmlTags(m[2]);
        if (!text || /^(?:watch anime|\d+\s+episodes?|ongoing|completed)$/i.test(text)) continue;
        seen.add(slugMatch[1]);
        list.push({
          name: text,
          link: `${this.baseUrl}/series/${slugMatch[1]}`,
          imageUrl: "",
        });
      }
      return { list, hasNextPage: false };
    },
    async getPopular(ctx, page) {
      const p = page > 1 ? `?page=${page}` : "";
      const res = await ctx.client.get(`${this.baseUrl}/popular-series${p}`, this._headers());
      if (res && typeof res.statusCode === "number" && res.statusCode >= 400) {
        throw new Error(`HTTP ${res.statusCode}`);
      }
      return this._parseSeriesList(res.body || "");
    },
    async getLatestUpdates(ctx) {
      const res = await ctx.client.get(`${this.baseUrl}/releases`, this._headers());
      if (res && typeof res.statusCode === "number" && res.statusCode >= 400) {
        throw new Error(`HTTP ${res.statusCode}`);
      }
      return this._parseSeriesList(res.body || "");
    },
    async search(ctx, query) {
      const q = String(query || "").trim();
      const res = await ctx.client.get(
        `${this.baseUrl}/search/?q=${encodeURIComponent(q)}`,
        this._headers()
      );
      if (res && typeof res.statusCode === "number" && res.statusCode >= 400) {
        throw new Error(`HTTP ${res.statusCode}`);
      }
      const parsed = this._parseSeriesList(res.body || "");
      if (parsed.list.length === 0 && /\s+/.test(q)) {
        const compact = q.replace(/\s+/g, "");
        const retryRes = await ctx.client.get(
          `${this.baseUrl}/search/?q=${encodeURIComponent(compact)}`,
          this._headers()
        );
        if (!retryRes.statusCode || retryRes.statusCode < 400) {
          const retryParsed = this._parseSeriesList(retryRes.body || "");
          if (retryParsed.list.length > 0) return retryParsed;
        }
      }
      if (parsed.list.length === 0) {
        const body = res.body || "";
        const tm = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
        parsed._diag = `HTTP ${res.statusCode || "?"}, len=${body.length}, title=${tm ? stripHtmlTags(tm[1]).slice(0, 50) : "none"}`;
      }
      return parsed;
    },
    async getDetail(ctx, url) {
      const res = await ctx.client.get(url, this._headers());
      const html = res.body || "";

      const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
      const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const rawTitle =
        (h1Match ? stripHtmlTags(h1Match[1]) : "") ||
        (titleMatch ? stripHtmlTags(titleMatch[1]) : "");
      const name = rawTitle.replace(/\s*[-|]\s*AnimeGG.*$/i, "").trim() || "AnimeGG";

      const descMatch = html.match(
        /<p\b[^>]*class=["'][^"']*\bptext\b[^"']*["'][^>]*>([\s\S]*?)<\/p>/i
      );
      const description = descMatch ? stripHtmlTags(descMatch[1]) : "";

      const episodes = [];
      const seenNums = new Set();
      const liRe = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;
      let m;
      while ((m = liRe.exec(html)) !== null) {
        const block = m[1];
        if (!/\banm_det_pop\b/.test(block)) continue;
        const linkTag =
          (block.match(/<a\b[^>]*class=["'][^"']*anm_det_pop[^"']*["'][^>]*>/i) || [""])[0];
        const href = getHtmlAttr(linkTag, "href").replace(/#.*$/, "").replace(/^\//, "");
        const strongMatch = block.match(/<strong[^>]*>([\s\S]*?)<\/strong>/i);
        const strong = strongMatch ? stripHtmlTags(strongMatch[1]) : "";
        const numMatch = strong.match(/(\d+)-(\d+)\s*$/) || strong.match(/(\d+)\s*$/);
        if (!numMatch || !href) continue;
        const num = parseInt(numMatch[1], 10);
        if (seenNums.has(num)) continue;
        seenNums.add(num);

        const subTitleMatch = block.match(
          /<i\b[^>]*class=["'][^"']*\banititle\b[^"']*["'][^>]*>([\s\S]*?)<\/i>/i
        );
        const epTitle = (subTitleMatch ? stripHtmlTags(subTitleMatch[1]) : "") || strong;
        const tags = [];
        if (/\bbtn-subbed\b/.test(block)) tags.push("SUB");
        if (/\bbtn-dubbed\b/.test(block)) tags.push("DUB");

        episodes.push({
          num,
          name: `Ep. ${num}: ${epTitle}`,
          url: `${this.baseUrl}/${href}`,
          scanlator: tags.length ? `AnimeGG (${tags.join("/")})` : "AnimeGG",
        });
      }

      // Mangayomi/AnymeX expects newest episode first (AnymeX reverses chapters on display)
      episodes.sort((a, b) => b.num - a.num);
      if (res && typeof res.statusCode === "number" && res.statusCode >= 400) {
        throw new Error(`[animegg] HTTP ${res.statusCode} for ${url}`);
      }
      if (episodes.length === 0) {
        throw new Error(
          `[animegg] 0 episodes (HTTP ${res && res.statusCode ? res.statusCode : "?"}, len=${html.length}, url=${url}, title=${name})`
        );
      }
      return {
        name,
        imageUrl: "",
        description,
        chapters: episodes.map(({ name: chName, url: chUrl, scanlator }) => ({
          name: chName,
          url: chUrl,
          scanlator,
        })),
      };
    },
    async getVideoList(ctx, url) {
      const res = await ctx.client.get(url, this._headers());
      const html = res.body || "";

      const tabs = [];
      const tabRe = /<a\b[^>]*data-toggle=["']tab["'][^>]*>/gi;
      let m;
      while ((m = tabRe.exec(html)) !== null) {
        const tag = m[0];
        const embedId = getHtmlAttr(tag, "data-id");
        if (!embedId) continue;
        const server = getHtmlAttr(tag, "data-mirror") || "AnimeGG";
        const version = getHtmlAttr(tag, "data-version") || "subbed";
        const audio = version.toLowerCase().startsWith("dub") ? "DUB" : "SUB";
        tabs.push({ embedId, server, audio });
      }

      const videos = [];
      for (const tab of tabs) {
        try {
          const embedUrl = `${this.baseUrl}/embed/${tab.embedId}`;
          const embedRes = await ctx.client.get(embedUrl, this._headers(url));
          const vm = (embedRes.body || "").match(/var\s+videoSources\s*=\s*(\[[\s\S]*?\]);/);
          if (!vm) continue;
          const asJson = vm[1]
            .replace(/([{,]\s*)([a-zA-Z_][a-zA-Z0-9_]*)\s*:/g, '$1"$2":')
            .replace(/:\s*'([^']*)'/g, ': "$1"');
          const parsed = JSON.parse(asJson);
          // Highest quality first, primary before backup mirrors
          parsed.sort(
            (a, b) =>
              parseInt(b.label || "0", 10) - parseInt(a.label || "0", 10) ||
              (a.isBk ? 1 : 0) - (b.isBk ? 1 : 0)
          );
          for (const s of parsed) {
            if (!s || !s.file) continue;
            const fileUrl = s.file.startsWith("http")
              ? s.file
              : `${this.baseUrl}${s.file.startsWith("/") ? "" : "/"}${s.file}`;
            const bkSuffix = s.isBk ? " [Backup]" : "";
            videos.push({
              url: fileUrl,
              originalUrl: fileUrl,
              quality: `${tab.server} ${s.label || "Auto"} (${tab.audio})${bkSuffix}`,
              headers: {
                Referer: `${this.baseUrl}/`,
                "User-Agent": DIRECT_UA,
              },
            });
          }
        } catch (err) {
          console.log(`[AnimeGG] Embed ${tab.embedId} failed: ${err}`);
        }
      }
      return videos;
    },
  },
  {
    id: "reanime",
    name: "Re:ANIME",
    baseUrl: "https://reanime.cz",
    lang: "en",
    enabledByDefault: false,
    extraPreferences: [
      {
        key: "anymex_ms_anime_reanime_api_url",
        editTextPreference: {
          title: "Re:ANIME FlixCloud Proxy / Resolver URL",
          summary:
            "URL of your local FlixCloud decrypting proxy (run `npm run proxy` -> http://127.0.0.1:8787) or self-hosted ReAnime.to-API for native 1080p dual-audio HLS + subtitles. Leave blank for direct HTTPS fallback.",
          value: "",
          dialogTitle: "Re:ANIME Proxy / Resolver URL",
          dialogMessage:
            "Enter http://127.0.0.1:8787 (when running `npm run proxy` on this computer) or your self-hosted proxy/API URL without trailing slash.",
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

    _hasPlayableEpisodes(item) {
      if (!item || typeof item !== "object" || !item.anime_id) return false;
      if (/not[\s_-]*yet[\s_-]*(?:released|aired)/i.test(String(item.status || ""))) return false;
      const hasSub = typeof item.subbed === "number";
      const hasDub = typeof item.dubbed === "number";
      if (hasSub || hasDub) {
        return (item.subbed || 0) > 0 || (item.dubbed || 0) > 0;
      }
      return true;
    },

    _mapCard(item, query) {
      let name = pickReanimeTitle(item.title);
      if (query && item.title && typeof item.title === "object") {
        const en = String(item.title.english || "").trim();
        const romaji = String(item.title.romaji || "").trim();
        if (en && romaji && en !== romaji) {
          if (scoreTitleMatch(query, romaji) > scoreTitleMatch(query, en)) {
            name = romaji;
          }
        }
      }
      const isExtra = /^(?:movie|ova|ona|special|music)$/i.test(String(item.format || "").trim());
      return {
        name,
        link: `${this.baseUrl}/api/v1/anime/${encodeURIComponent(item.anime_id)}`,
        imageUrl: pickReanimeCover(item.cover_image),
        ...(isExtra ? { _isExtra: true } : {}),
      };
    },

    async getPopular(ctx, page) {
      const p = Math.max(1, Number(page) || 1);
      if (p === 1) {
        const res = await ctx.client.get(`${this.baseUrl}/api/v1/home`, this._headers());
        const data = JSON.parse(res.body);
        const trending = Array.isArray(data.trending) ? data.trending : [];
        const playable = trending.filter((item) => this._hasPlayableEpisodes(item));
        return {
          list: (playable.length > 0 ? playable : trending).map((item) => this._mapCard(item)),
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
      const playable = results.filter((item) => this._hasPlayableEpisodes(item));
      return {
        list: (playable.length > 0 ? playable : results).map((item) => this._mapCard(item)),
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
      const playable = latest.filter((item) => this._hasPlayableEpisodes(item));
      return {
        list: (playable.length > 0 ? playable : latest).map((item) => this._mapCard(item)),
        hasNextPage: false,
      };
    },

    async search(ctx, query, page) {
      const limit = 20;
      const offset = (Math.max(1, Number(page) || 1) - 1) * limit;
      const rawQ = String(query || "").trim();
      const q = encodeURIComponent(rawQ);
      const res = await ctx.client.get(
        `${this.baseUrl}/api/v1/search?q=${q}&limit=${limit}&offset=${offset}`,
        this._headers()
      );
      const data = JSON.parse(res.body);
      const results = Array.isArray(data.results) ? data.results : [];
      const playable = results.filter((item) => this._hasPlayableEpisodes(item));
      return {
        list: playable.map((item) => this._mapCard(item, rawQ)),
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

      const showTitle = pickReanimeTitle(anime.title);
      const sortedEpisodes = rawEpisodes
        .slice()
        .sort(
          (a, b) =>
            (Number(b.episode_number ?? b.number) || 0) -
            (Number(a.episode_number ?? a.number) || 0)
        );

      const chapters = sortedEpisodes.map((ep) => {
        const epNum = ep.episode_number ?? ep.number ?? 1;
        const epTitle = ep.title ? `Ep. ${epNum}: ${ep.title}` : `Episode ${epNum}`;
        const params = [];
        if (malId) params.push(`mal=${malId}`);
        if (!anilistId && tmdbId) {
          params.push(`tmdb=${tmdbId}`);
          params.push(`season=${tmdbSeason}`);
        }
        if (showTitle) params.push(`show=${encodeURIComponent(showTitle)}`);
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
        name: showTitle,
        imageUrl: pickReanimeCover(anime.cover_image),
        description: cleanDesc,
        author: studioNames,
        status: mapReanimeStatus(anime.status),
        genre: Array.isArray(anime.genres) ? anime.genres : [],
        chapters,
      };
    },

    async getVideoList(ctx, url) {
      const resolverBase = (
        ctx.safePrefGet ? ctx.safePrefGet("anymex_ms_anime_reanime_api_url", "") : ""
      )
        .toString()
        .trim()
        .replace(/\/+$/, "");

      const anivexaBase = (
        ctx.safePrefGet ? ctx.safePrefGet("anymex_ms_anime_anivexa_api_url", "") : ""
      )
        .toString()
        .trim()
        .replace(/\/+$/, "");

      let servers = [];
      if (resolverBase || anivexaBase) {
        try {
          const res = await ctx.client.get(url, this._headers());
          if (!res.statusCode || res.statusCode < 400) {
            const data = JSON.parse(res.body);
            servers = Array.isArray(data.servers) ? data.servers : [];
          }
        } catch (err) {
          console.log(`[Re:ANIME] /api/flix lookup failed: ${err}`);
        }
      }

      const flixMatch = String(url || "").match(/\/api\/flix\/(\d+)\/(\d+(?:\.\d+)?)/);
      const anilistId = flixMatch ? flixMatch[1] : "";
      const epNum = flixMatch ? flixMatch[2] : "";
      const showMatch = String(url || "").match(/[?&]show=([^&#]+)/i);
      const showName = showMatch ? decodeURIComponent(showMatch[1]) : "";

      const tryAnivexaWatch = async (baseUrl) => {
        if (!baseUrl || !anilistId || !epNum) return [];
        const audioSet = new Set();
        for (const s of servers) {
          const t = String((s && s.dataType) || "").toLowerCase();
          if (t.includes("dub")) audioSet.add("dub");
          else if (t) audioSet.add("sub");
        }
        if (audioSet.size === 0) {
          audioSet.add("sub");
          audioSet.add("dub");
        }
        const collected = [];
        for (const audio of audioSet) {
          const watchUrl = `${baseUrl}/watch/reanime/${anilistId}/${audio}/reanime-${epNum}`;
          try {
            const wRes = await ctx.client.get(watchUrl, {
              Accept: "application/json",
            });
            if (wRes && typeof wRes.statusCode === "number" && wRes.statusCode >= 400) {
              continue;
            }
            const wData = JSON.parse(wRes.body);
            const vids = await extractAnivexaVideos(wData, watchUrl, ctx.client);
            collected.push(...vids);
          } catch (err) {
            console.log(`[Re:ANIME] Anivexa watch failed (${audio}): ${err}`);
          }
        }
        return collected;
      };

      // 1. If a Re:ANIME FlixCloud proxy (server/reanime-proxy.mjs) or ReAnime.to-API resolver is configured
      if (resolverBase && servers.length > 0) {
        const videos = [];
        const seenKeys = new Set();
        for (const s of servers) {
          if (!s || !s.dataLink) continue;
          const audioLower = String(s.dataType || "sub").toLowerCase().includes("dub") ? "dub" : "sub";
          const audioType = audioLower.toUpperCase();
          const dedupeKey = `${s.dataLink}|${audioLower}`;
          if (seenKeys.has(dedupeKey)) continue;
          seenKeys.add(dedupeKey);

          const label = `${s.serverName || "Server"} (${audioType})`;
          try {
            const audioParam = audioLower === "dub" ? "&audio=dub" : "";
            const resolveUrl = `${resolverBase}/stream/from-link?link=${encodeURIComponent(
              s.dataLink
            )}${audioParam}`;
            const streamRes = await ctx.client.get(resolveUrl, {
              Accept: "application/json",
            });
            if (streamRes && typeof streamRes.statusCode === "number" && streamRes.statusCode >= 400) {
              throw new Error(`HTTP ${streamRes.statusCode}`);
            }
            const streamData = JSON.parse(streamRes.body);
            const subtitles = Array.isArray(streamData && streamData.subtitles)
              ? streamData.subtitles
                  .filter((sub) => sub && sub.url)
                  .map((sub) => ({
                    file: sub.url,
                    label: sub.language || sub.label || "Subtitle",
                  }))
              : [];

            // Native FlixCloud decrypting proxy response (discrete per-resolution master playlists with audio)
            if (streamData && streamData.proxy) {
              const proxyStreams =
                Array.isArray(streamData.streams) && streamData.streams.length > 0
                  ? streamData.streams
                  : streamData.url
                  ? [{ url: streamData.url, quality: "Auto" }]
                  : [];
              for (const ps of proxyStreams) {
                if (!ps || !ps.url) continue;
                const qSuffix = ps.quality && ps.quality !== "Auto" ? ` - ${ps.quality}` : "";
                videos.push({
                  url: ps.url,
                  originalUrl: ps.url,
                  quality: `Re:ANIME ${label}${qSuffix}`,
                  headers: {},
                  subtitles,
                  _skipHlsExpand: true,
                });
              }
              continue;
            }

            if (streamData && streamData.url) {
              let resolvedUrls = [streamData.url];
              const pKey =
                streamData.playlistKey || streamData.playlist_key || streamData.key;
              if (pKey) {
                try {
                  const m3u8Text = await fetchAndDecryptFlixManifest(
                    streamData.url,
                    pKey,
                    ctx.client
                  );
                  const isMaster = /#EXT-X-STREAM-INF/i.test(m3u8Text);
                  const hasSeparateAudio = /#EXT-X-MEDIA:[^\r\n]*TYPE=AUDIO/i.test(m3u8Text);
                  const manifestUrls =
                    isMaster && !hasSeparateAudio
                      ? getManifestUrls(m3u8Text, streamData.url)
                      : [];
                  if (manifestUrls.length > 0) {
                    resolvedUrls = manifestUrls;
                  }
                } catch (decryptErr) {
                  console.log(`[Re:ANIME] Manifest decrypt failed for ${label}: ${decryptErr}`);
                }
              }
              for (const streamUrl of resolvedUrls) {
                const isFlix = /flixcloud\.cc/i.test(streamUrl) || !!pKey;
                videos.push({
                  url: streamUrl,
                  originalUrl: streamData.url,
                  quality: label,
                  headers: isFlix
                    ? {
                        Referer: "https://flixcloud.cc/",
                        Origin: "https://flixcloud.cc",
                      }
                    : {
                        Referer: `${this.baseUrl}/`,
                      },
                  subtitles,
                });
              }
            }
          } catch (err) {
            console.log(`[Re:ANIME] Resolver failed for ${label}: ${err}`);
          }
        }
        if (videos.length > 0) return videos;
      }

      // 2. Fallback to Anivexa API (/watch/reanime/:id/:audio/reanime-:ep) using either Anivexa URL or resolverBase
      const anivexaCandidates = [anivexaBase, resolverBase].filter(Boolean);
      const triedBases = new Set();
      for (const base of anivexaCandidates) {
        if (triedBases.has(base)) continue;
        triedBases.add(base);
        const vids = await tryAnivexaWatch(base);
        if (vids.length > 0) return vids;
      }

      // 3. Zero-config iOS/iPadOS-native HTTPS fallback when no FlixCloud proxy is configured:
      //    Resolves directly via KickAssAnime (1080p HLS + subs) -> AnimeGG -> AnimeHeaven.
      const fallbackVideos = await resolveDirectHttpsFallback(ctx, showName, epNum, "Re:ANIME HTTPS");
      if (fallbackVideos.length > 0) return fallbackVideos;

      throw new Error(
        "Re:ANIME FlixCloud streams require the local decrypting proxy (`npm run proxy` -> set Re:ANIME Proxy URL to http://127.0.0.1:8787 in Settings)."
      );
    },
  },
  {
    id: "anivexa",
    name: "Anivexa API",
    baseUrl: "https://anivexa.invalid",
    lang: "en",
    enabledByDefault: false,
    extraPreferences: [
      {
        key: "anymex_ms_anime_anivexa_api_url",
        editTextPreference: {
          title: "Anivexa API Base URL",
          summary:
            "Base URL of your Anivexa API worker (e.g. https://anivexa.your-domain.workers.dev)",
          value: "",
          dialogTitle: "Anivexa API Base URL",
          dialogMessage: "Enter your Anivexa API base URL (no trailing slash):",
          text: "",
        },
      },
      {
        key: "anymex_ms_anime_anivexa_providers",
        editTextPreference: {
          title: "Anivexa Providers (optional)",
          summary:
            "Comma-separated provider filter (e.g. anihq,reanime,anikoto,anizone)",
          value: "",
          dialogTitle: "Anivexa Providers",
          dialogMessage:
            "Leave empty for all providers, or enter comma-separated provider names:",
          text: "",
        },
      },
    ],
    _getApiBase(ctx) {
      return (
        ctx.safePrefGet ? ctx.safePrefGet("anymex_ms_anime_anivexa_api_url", "") : ""
      )
        .toString()
        .trim()
        .replace(/\/+$/, "");
    },
    async _anilistSearch(ctx, sort, searchQuery, page) {
      const gql = `query ($page: Int, $perPage: Int, $search: String, $sort: [MediaSort]) {
        Page(page: $page, perPage: $perPage) {
          pageInfo { hasNextPage }
          media(type: ANIME, search: $search, sort: $sort, isAdult: false) {
            id
            title { english romaji native }
            coverImage { extraLarge large medium }
          }
        }
      }`;
      const variables = { page, perPage: 20, sort };
      if (searchQuery) variables.search = searchQuery;
      const res = await ctx.client.post(
        "https://graphql.anilist.co",
        { "Content-Type": "application/json", Accept: "application/json" },
        { query: gql, variables }
      );
      const data = JSON.parse(res.body);
      const pageData = (data.data && data.data.Page) || {};
      const list = (pageData.media || []).map((m) => ({
        name: pickAniTitle(m.title),
        link: `https://anilist.co/anime/${m.id}`,
        imageUrl: pickAniCover(m.coverImage),
      }));
      return {
        list,
        hasNextPage: !!(pageData.pageInfo && pageData.pageInfo.hasNextPage),
      };
    },
    async getPopular(ctx, page) {
      return this._anilistSearch(ctx, ["POPULARITY_DESC"], null, page);
    },
    async getLatestUpdates(ctx, page) {
      return this._anilistSearch(ctx, ["TRENDING_DESC"], null, page);
    },
    async search(ctx, query, page) {
      return this._anilistSearch(ctx, ["SEARCH_MATCH"], query, page);
    },
    async getDetail(ctx, url) {
      const apiBase = this._getApiBase(ctx);
      const idMatch = String(url || "").match(/\/(\d+)(?:\/?$|\?)/);
      const anilistId = idMatch ? idMatch[1] : "";
      if (!apiBase || !anilistId) {
        return { name: "Anivexa API", chapters: [] };
      }

      const rawProviders = (
        ctx.safePrefGet ? ctx.safePrefGet("anymex_ms_anime_anivexa_providers", "") : ""
      )
        .toString()
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean);

      const epUrl =
        rawProviders.length > 0
          ? `${apiBase}/episodes/${rawProviders.join("/")}/${anilistId}`
          : `${apiBase}/episodes/${anilistId}`;

      const res = await ctx.client.get(epUrl, { Accept: "application/json" });
      const data = JSON.parse(res.body);

      const chapters = [];
      let detectedTitle = data.title || "";
      const pushEp = (ep, providerHint, audioHint) => {
        if (!ep) return;
        let watchPath = ep.watchUrl || ep.url || ep.path || "";
        if (!watchPath && typeof ep.id === "string" && ep.id.trim()) {
          const rawId = ep.id.trim();
          if (/^\/?watch\//i.test(rawId) || /^https?:\/\//i.test(rawId)) {
            watchPath = rawId;
          } else if (providerHint) {
            const epAudio = ep.audio || audioHint || "sub";
            watchPath = `/watch/${providerHint}/${anilistId}/${epAudio}/${rawId}`;
          }
        }
        if (!watchPath) return;
        const fullUrl = watchPath.startsWith("http")
          ? watchPath
          : `${apiBase}${watchPath.startsWith("/") ? "" : "/"}${watchPath}`;
        const epNum = ep.number ?? ep.episode ?? ep.ep ?? "";
        const audio = ep.audio || ep.dataType || audioHint || "";
        const prov = ep.provider || providerHint || "";
        const labelParts = [
          epNum ? `Episode ${epNum}` : ep.title || "Episode",
          prov ? `[${prov}]` : "",
          audio ? `(${String(audio).toUpperCase()})` : "",
        ].filter(Boolean);
        chapters.push({
          name: labelParts.join(" "),
          url: fullUrl,
        });
      };

      if (Array.isArray(data.episodes)) {
        for (const ep of data.episodes) pushEp(ep);
      } else if (Array.isArray(data.data)) {
        for (const ep of data.data) pushEp(ep);
      } else if (data && typeof data === "object") {
        for (const [key, val] of Object.entries(data)) {
          if (key === "mappings" || key === "page" || key === "type" || key.startsWith("_")) {
            continue;
          }
          if (Array.isArray(val)) {
            for (const ep of val) pushEp(ep, key);
          } else if (val && typeof val === "object" && !val.error) {
            if (!detectedTitle && val.meta && val.meta.title) {
              detectedTitle = val.meta.title;
            }
            const provEps = val.episodes;
            if (Array.isArray(provEps)) {
              for (const ep of provEps) pushEp(ep, key);
            } else if (provEps && typeof provEps === "object") {
              for (const [audioKey, list] of Object.entries(provEps)) {
                if (Array.isArray(list)) {
                  for (const ep of list) pushEp(ep, key, audioKey);
                }
              }
            }
          }
        }
      }

      return {
        name: detectedTitle || `AniList #${anilistId}`,
        imageUrl: data.coverImage || data.image || "",
        description: data.description || "",
        chapters,
      };
    },
    async getVideoList(ctx, url) {
      const res = await ctx.client.get(url, { Accept: "application/json" });
      if (res && typeof res.statusCode === "number" && res.statusCode >= 400) {
        return [];
      }
      const data = JSON.parse(res.body);
      return extractAnivexaVideos(data, url, ctx.client);
    },
  },
  {
    id: "animepahe",
    name: "AnimePahe",
    baseUrl: "https://animepahe.pw",
    lang: "en",
    enabledByDefault: false,
    extraPreferences: [
      {
        key: "anymex_ms_anime_animepahe_base_url",
        editTextPreference: {
          title: "AnimePahe Base URL",
          summary: "AnimePahe domain (default: https://animepahe.pw)",
          value: "https://animepahe.pw",
          dialogTitle: "AnimePahe Base URL",
          dialogMessage: "Enter AnimePahe base URL (no trailing slash):",
          text: "https://animepahe.pw",
        },
      },
      {
        key: "anymex_ms_anime_animepahe_cookie",
        editTextPreference: {
          title: "AnimePahe Cookie",
          summary: "Cookie header for animepahe.pw (e.g. cf_clearance=...; __ddg1_=...)",
          value: "",
          dialogTitle: "AnimePahe Cookie",
          dialogMessage: "Paste your animepahe.pw Cookie header string:",
          text: "",
        },
      },
      {
        key: "anymex_ms_anime_kwik_cookie",
        editTextPreference: {
          title: "Kwik Cookie (kwik.cx)",
          summary: "Cookie header for kwik.cx (e.g. cf_clearance=...; kwik_session=...; srv=s0)",
          value: "",
          dialogTitle: "Kwik Cookie",
          dialogMessage: "Paste your kwik.cx Cookie header string:",
          text: "",
        },
      },
      {
        key: "anymex_ms_anime_animepahe_ua",
        editTextPreference: {
          title: "AnimePahe / Kwik User-Agent",
          summary: "Exact browser User-Agent used to obtain cf_clearance cookies",
          value: DIRECT_UA,
          dialogTitle: "AnimePahe / Kwik User-Agent",
          dialogMessage: "Paste the exact User-Agent from your browser:",
          text: DIRECT_UA,
        },
      },
    ],
    _getBase(ctx) {
      const val = (
        ctx.safePrefGet ? ctx.safePrefGet("anymex_ms_anime_animepahe_base_url", this.baseUrl) : this.baseUrl
      )
        .toString()
        .trim()
        .replace(/\/+$/, "");
      return val || this.baseUrl;
    },
    _getUa(ctx) {
      const val = (
        ctx.safePrefGet ? ctx.safePrefGet("anymex_ms_anime_animepahe_ua", DIRECT_UA) : DIRECT_UA
      )
        .toString()
        .trim();
      return val || DIRECT_UA;
    },
    _paheHeaders(ctx, referer) {
      const base = this._getBase(ctx);
      const cookie = (
        ctx.safePrefGet ? ctx.safePrefGet("anymex_ms_anime_animepahe_cookie", "") : ""
      )
        .toString()
        .trim();
      const headers = {
        "User-Agent": this._getUa(ctx),
        Accept: "application/json, text/html, */*",
        Referer: referer || `${base}/`,
      };
      if (cookie) headers.Cookie = cookie;
      return headers;
    },
    _kwikHeaders(ctx, referer) {
      const base = this._getBase(ctx);
      const cookie = (
        ctx.safePrefGet ? ctx.safePrefGet("anymex_ms_anime_kwik_cookie", "") : ""
      )
        .toString()
        .trim();
      const headers = {
        "User-Agent": this._getUa(ctx),
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        Referer: referer || `${base}/`,
      };
      if (cookie) headers.Cookie = cookie;
      return headers;
    },
    _unpackKwik(html) {
      const raw = String(html || "");
      const direct = raw.match(/https?:\/\/[^"'\s\\]+\.m3u8(?:\?[^"'\s\\]*)?/i);
      if (direct) return direct[0];

      const packRe =
        /eval\(function\(p,a,c,k,e,d\)\{[\s\S]*?\}\('((?:\\'|[^'])*)',\s*(\d+),\s*(\d+),\s*'((?:\\'|[^'])*)'\.split\('\|'\)/gi;
      let m;
      while ((m = packRe.exec(raw)) !== null) {
        const payload = m[1].replace(/\\'/g, "'").replace(/\\\\/g, "\\");
        const radix = parseInt(m[2], 10);
        const count = parseInt(m[3], 10);
        const symtab = m[4].split("|");
        const chars = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
        const encodeBase = (num) => {
          if (num === 0) return "0";
          let s = "";
          let n = num;
          while (n > 0) {
            s = chars[n % radix] + s;
            n = Math.floor(n / radix);
          }
          return s;
        };
        const dict = {};
        for (let i = 0; i < count; i++) {
          const key = encodeBase(i);
          dict[key] = symtab[i] || key;
        }
        const unpacked = payload.replace(/\b[0-9a-zA-Z]+\b/g, (tok) =>
          Object.prototype.hasOwnProperty.call(dict, tok) ? dict[tok] : tok
        );
        const m3u8 = unpacked.match(/https?:\/\/[^"'\s\\]+\.m3u8(?:\?[^"'\s\\]*)?/i);
        if (m3u8) return m3u8[0];
      }
      return "";
    },
    _requireCookie(ctx) {
      const cookie = (
        ctx.safePrefGet ? ctx.safePrefGet("anymex_ms_anime_animepahe_cookie", "") : ""
      )
        .toString()
        .trim();
      if (!cookie) {
        throw new Error(
          "AnimePahe skipped (no AnimePahe Cookie in Settings — disabled to prevent Cloudflare verification loop)"
        );
      }
      return cookie;
    },
    async getPopular(ctx, page) {
      return this.getLatestUpdates(ctx, page);
    },
    async getLatestUpdates(ctx, page) {
      this._requireCookie(ctx);
      const base = this._getBase(ctx);
      const p = Math.max(1, Number(page) || 1);
      const res = await ctx.client.get(
        `${base}/api?m=airing&page=${p}`,
        this._paheHeaders(ctx)
      );
      if (res && typeof res.statusCode === "number" && res.statusCode >= 400) {
        throw new Error(`AnimePahe HTTP ${res.statusCode} (update AnimePahe Cookie / UA in Settings)`);
      }
      const data = JSON.parse(res.body);
      const rows = Array.isArray(data && data.data) ? data.data : [];
      const seen = new Set();
      const list = [];
      for (const item of rows) {
        if (!item || !item.anime_session || seen.has(item.anime_session)) continue;
        seen.add(item.anime_session);
        list.push({
          name: item.anime_title || "Untitled",
          link: `${base}/anime/${item.anime_session}`,
          imageUrl: item.snapshot || "",
        });
      }
      return {
        list,
        hasNextPage: Number(data.current_page || 1) < Number(data.last_page || 1),
      };
    },
    async search(ctx, query) {
      this._requireCookie(ctx);
      const base = this._getBase(ctx);
      const q = String(query || "").trim();
      const res = await ctx.client.get(
        `${base}/api?m=search&q=${encodeURIComponent(q)}`,
        this._paheHeaders(ctx)
      );
      if (res && typeof res.statusCode === "number" && res.statusCode >= 400) {
        throw new Error(`AnimePahe HTTP ${res.statusCode} (update AnimePahe Cookie / UA in Settings)`);
      }
      const data = JSON.parse(res.body);
      const rows = Array.isArray(data && data.data) ? data.data : [];
      return {
        list: rows
          .filter((item) => item && item.session)
          .map((item) => ({
            name: item.title || "Untitled",
            link: `${base}/anime/${item.session}`,
            imageUrl: item.poster || "",
          })),
        hasNextPage: false,
      };
    },
    async getDetail(ctx, url) {
      this._requireCookie(ctx);
      const base = this._getBase(ctx);
      const sessMatch = String(url || "").match(/\/anime\/([^/?#]+)/i);
      const animeSession = sessMatch ? sessMatch[1] : "";
      if (!animeSession) {
        return { name: "AnimePahe", chapters: [], _diag: `Invalid anime URL: ${url}` };
      }

      const pageRes = await ctx.client.get(`${base}/anime/${animeSession}`, this._paheHeaders(ctx));
      if (pageRes && typeof pageRes.statusCode === "number" && pageRes.statusCode >= 400) {
        throw new Error(`AnimePahe detail HTTP ${pageRes.statusCode}`);
      }
      const html = String(pageRes.body || "");
      const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
      const name = h1 ? stripHtmlTags(h1[1]) : `AnimePahe #${animeSession}`;
      const syn = html.match(/<div\b[^>]*class=["'][^"']*anime-synopsis[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
      const description = syn ? stripHtmlTags(syn[1]) : "";
      const poster = html.match(/<div\b[^>]*class=["'][^"']*anime-poster[^"']*["'][^>]*>[\s\S]*?<img\b[^>]*>/i);
      const imageUrl = poster
        ? getHtmlAttr(poster[0].match(/<img\b[^>]*>/i)[0], "data-src") ||
          getHtmlAttr(poster[0].match(/<img\b[^>]*>/i)[0], "src")
        : "";

      const chapters = [];
      let page = 1;
      let lastPage = 1;
      while (page <= lastPage && page <= 15) {
        const epRes = await ctx.client.get(
          `${base}/api?m=release&id=${encodeURIComponent(animeSession)}&sort=episode_desc&page=${page}`,
          this._paheHeaders(ctx, `${base}/anime/${animeSession}`)
        );
        if (epRes && typeof epRes.statusCode === "number" && epRes.statusCode >= 400) {
          throw new Error(`AnimePahe episodes HTTP ${epRes.statusCode}`);
        }
        const epData = JSON.parse(epRes.body);
        lastPage = Number(epData.last_page) || 1;
        const rows = Array.isArray(epData.data) ? epData.data : [];
        for (const ep of rows) {
          if (!ep || !ep.session) continue;
          const epTitle = ep.title ? `Episode ${ep.episode} - ${ep.title}` : `Episode ${ep.episode}`;
          chapters.push({
            name: epTitle,
            url: `${base}/play/${animeSession}/${ep.session}`,
            dateUpload: ep.created_at ? `${Date.parse(ep.created_at) || ""}` : "",
            scanlator: ep.audio ? `AnimePahe (${String(ep.audio).toUpperCase()})` : "AnimePahe",
          });
        }
        page += 1;
      }

      return {
        name,
        imageUrl,
        description,
        chapters,
        _diag: chapters.length === 0 ? `No episodes returned for session=${animeSession}` : "",
      };
    },
    async getVideoList(ctx, url) {
      this._requireCookie(ctx);
      const base = this._getBase(ctx);
      const res = await ctx.client.get(url, this._paheHeaders(ctx));
      if (res && typeof res.statusCode === "number" && res.statusCode >= 400) {
        throw new Error(`AnimePahe play HTTP ${res.statusCode}`);
      }
      const html = String(res.body || "");
      const menuMatch = html.match(/<div\b[^>]*id=["']resolutionMenu["'][^>]*>([\s\S]*?)<\/div>/i);
      const scanHtml = menuMatch ? menuMatch[1] : html;

      const btnRe = /<button\b([^>]*)>/gi;
      const buttons = [];
      let m;
      while ((m = btnRe.exec(scanHtml)) !== null) {
        const attrs = m[1];
        const dataSrc = getHtmlAttr(attrs, "data-src");
        if (!dataSrc || !/^https?:\/\//i.test(dataSrc)) continue;
        buttons.push({
          src: dataSrc,
          fansub: getHtmlAttr(attrs, "data-fansub") || "AnimePahe",
          resolution: getHtmlAttr(attrs, "data-resolution") || "Auto",
          audio: (getHtmlAttr(attrs, "data-audio") || "jpn").toUpperCase(),
        });
      }

      const videos = [];
      const ua = this._getUa(ctx);
      const kwikCookie = (
        ctx.safePrefGet ? ctx.safePrefGet("anymex_ms_anime_kwik_cookie", "") : ""
      )
        .toString()
        .trim();

      for (const btn of buttons) {
        try {
          const kwikRes = await ctx.client.get(btn.src, this._kwikHeaders(ctx, url));
          if (kwikRes && typeof kwikRes.statusCode === "number" && kwikRes.statusCode >= 400) {
            console.log(`[AnimePahe] Kwik HTTP ${kwikRes.statusCode} for ${btn.src}`);
            continue;
          }
          const m3u8Url = this._unpackKwik(kwikRes.body);
          if (!m3u8Url) continue;
          const streamHeaders = {
            Referer: "https://kwik.cx/",
            Origin: "https://kwik.cx",
            "User-Agent": ua,
          };
          if (kwikCookie) streamHeaders.Cookie = kwikCookie;
          videos.push({
            url: m3u8Url,
            originalUrl: m3u8Url,
            quality: `${btn.fansub} · ${btn.resolution}p (${btn.audio})`,
            headers: streamHeaders,
          });
        } catch (err) {
          console.log(`[AnimePahe] Kwik extract failed for ${btn.src}: ${err}`);
        }
      }
      return videos;
    },
  },
  {
    id: "subsplease",
    name: "SubsPlease (HTTPS)",
    baseUrl: "https://subsplease.org",
    lang: "en",
    enabledByDefault: false,
    extraPreferences: [
      {
        key: "anymex_ms_anime_subsplease_resolver_url",
        editTextPreference: {
          title: "SubsPlease HTTPS Resolver URL (Optional)",
          summary:
            "Optional HTTPS-only bridge URL (e.g. Debrid/HTTP proxy) that resolves SubsPlease 1080p/720p/480p releases to direct HTTPS video URLs. Leave blank to auto-resolve via built-in HTTPS sources.",
          value: "",
          dialogTitle: "SubsPlease HTTPS Resolver URL",
          dialogMessage:
            "Optional https:// endpoint accepting ?show=&episode=&res=&hash= and returning JSON { url } or { streams: [{ url, quality }] }. Leave blank for zero-config HTTPS playback.",
          text: "",
        },
      },
    ],
    _headers() {
      return {
        Referer: "https://subsplease.org/",
        Accept: "application/json, text/html;q=0.9,*/*;q=0.8",
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      };
    },
    _parseShowMap(rawBody) {
      const data = JSON.parse(rawBody || "{}");
      if (!data || typeof data !== "object" || Array.isArray(data)) return [];
      const seen = new Set();
      const list = [];
      for (const entry of Object.values(data)) {
        if (!entry || !entry.show || !entry.page) continue;
        const slug = String(entry.page).trim();
        if (!slug || seen.has(slug)) continue;
        seen.add(slug);
        const img = entry.image_url
          ? /^https?:\/\//i.test(entry.image_url)
            ? entry.image_url
            : `${this.baseUrl}${entry.image_url.startsWith("/") ? "" : "/"}${entry.image_url}`
          : "";
        list.push({
          name: String(entry.show).trim(),
          imageUrl: img,
          link: `${this.baseUrl}/shows/${slug}/`,
        });
      }
      return list;
    },
    async getPopular(ctx, page) {
      if (page > 1) return { list: [], hasNextPage: false };
      const res = await ctx.client.get(
        `${this.baseUrl}/api/?f=latest&tz=UTC`,
        this._headers()
      );
      const list = this._parseShowMap(res.body);
      return { list, hasNextPage: false };
    },
    async getLatestUpdates(ctx, page) {
      return this.getPopular(ctx, page);
    },
    async _queryApi(ctx, q) {
      const clean = String(q || "").trim();
      if (!clean) return [];
      try {
        const res = await ctx.client.get(
          `${this.baseUrl}/api/?f=search&tz=UTC&s=${encodeURIComponent(clean)}`,
          this._headers()
        );
        return this._parseShowMap(res.body);
      } catch (_err) {
        return [];
      }
    },
    _buildSearchVariants(query) {
      const q = String(query || "").trim();
      const variants = [];
      const add = (s) => {
        const v = String(s || "").replace(/\s+/g, " ").trim();
        if (v && v.length >= 2 && !variants.includes(v)) variants.push(v);
      };
      add(q);
      // Strip subtitle after ':' or ' - '
      const beforeColon = q.split(/[:–—]| - /)[0];
      add(beforeColon);
      // Strip Season / Part / (TV) suffixes
      const stripped = q
        .replace(/\b(?:season\s*\d+|\d+(?:st|nd|rd|th)\s+season|part\s*\d+|cour\s*\d+|s\d+)\b/gi, "")
        .replace(/\([^)]*\)/g, "");
      add(stripped);
      add(stripped.split(/[:–—]| - /)[0]);
      // First 2 words fallback
      const words = stripped.replace(/[^\w\s-]/g, " ").trim().split(/\s+/).filter(Boolean);
      if (words.length >= 3) add(words.slice(0, 2).join(" "));
      if (words.length >= 2 && words[0].length >= 4) add(words[0]);
      return variants;
    },
    async _lookupAniListTitles(ctx, query) {
      if (!ctx || !ctx.client || typeof ctx.client.post !== "function") return [];
      try {
        const res = await ctx.client.post(
          "https://graphql.anilist.co",
          {
            "Content-Type": "application/json",
            Accept: "application/json",
          },
          {
            query:
              "query ($s: String) { Page(perPage: 3) { media(search: $s, type: ANIME) { title { romaji english } } } }",
            variables: { s: query },
          }
        );
        const parsed = JSON.parse(res.body || "{}");
        const media = (parsed && parsed.data && parsed.data.Page && parsed.data.Page.media) || [];
        const titles = [];
        for (const m of media) {
          if (m && m.title) {
            if (m.title.romaji) titles.push(m.title.romaji);
            if (m.title.english) titles.push(m.title.english);
          }
        }
        return titles;
      } catch (_err) {
        return [];
      }
    },
    async _searchShowsIndex(ctx, candidates) {
      try {
        const res = await ctx.client.get(`${this.baseUrl}/shows/`, this._headers());
        const html = String(res.body || "");
        const needles = candidates
          .map((c) => String(c || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim())
          .filter((c) => c.length >= 3);
        if (needles.length === 0) return [];
        const linkRe = /<a\b[^>]*href=["']\/shows\/([^"'/]+)\/?["'][^>]*>([\s\S]*?)<\/a>/gi;
        const seen = new Set();
        const matches = [];
        let m;
        while ((m = linkRe.exec(html)) !== null) {
          const slug = m[1];
          const title = stripHtmlTags(m[2]);
          if (!slug || !title || seen.has(slug)) continue;
          const normTitle = title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
          const normSlug = slug.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
          if (needles.some((n) => normTitle.includes(n) || normSlug.includes(n))) {
            seen.add(slug);
            matches.push({
              name: title,
              imageUrl: "",
              link: `${this.baseUrl}/shows/${slug}/`,
            });
            if (matches.length >= 20) break;
          }
        }
        return matches;
      } catch (_err) {
        return [];
      }
    },
    async search(ctx, query, page) {
      if (page > 1) return { list: [], hasNextPage: false };
      const q = String(query || "").trim();
      if (!q) return this.getPopular(ctx, page);

      const variants = this._buildSearchVariants(q);
      for (const v of variants) {
        const list = await this._queryApi(ctx, v);
        if (list.length > 0) return { list, hasNextPage: false };
      }

      // Fallback: resolve English title -> Romaji title via AniList (SubsPlease uses Romaji)
      const aliTitles = await this._lookupAniListTitles(ctx, q);
      const aliVariants = [];
      for (const t of aliTitles) {
        for (const v of this._buildSearchVariants(t)) {
          if (!variants.includes(v) && !aliVariants.includes(v)) aliVariants.push(v);
        }
      }
      for (const v of aliVariants) {
        const list = await this._queryApi(ctx, v);
        if (list.length > 0) return { list, hasNextPage: false };
      }

      // Last-resort fallback: scan SubsPlease /shows/ directory index
      const indexMatches = await this._searchShowsIndex(ctx, [...variants, ...aliVariants]);
      return { list: indexMatches, hasNextPage: false };
    },
    async getDetail(ctx, url) {
      const cleanUrl = String(url || "").split("#")[0].split("?")[0];
      const res = await ctx.client.get(cleanUrl, this._headers());
      const html = String(res.body || "");

      const titleMatch = html.match(/<h1[^>]*class=["'][^"']*entry-title[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i);
      const name = titleMatch ? stripHtmlTags(titleMatch[1]) : "";

      const imgMatch = html.match(/<img[^>]*class=["'][^"']*img-responsive[^"']*["'][^>]*src=["']([^"']+)["']/i);
      const imageUrl = imgMatch
        ? /^https?:\/\//i.test(imgMatch[1])
          ? imgMatch[1]
          : `${this.baseUrl}${imgMatch[1].startsWith("/") ? "" : "/"}${imgMatch[1]}`
        : "";

      const synMatch = html.match(/<div[^>]*class=["'][^"']*series-syn[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
      const description = synMatch ? stripHtmlTags(synMatch[1]) : "";

      const sidMatch = html.match(/id=["']show-release-table["'][^>]*\bsid=["'](\d+)["']/i)
        || html.match(/\bsid=["'](\d+)["']/i);
      const sid = sidMatch ? sidMatch[1] : "";

      const chapters = [];
      if (sid) {
        const apiRes = await ctx.client.get(
          `${this.baseUrl}/api/?f=show&tz=UTC&sid=${encodeURIComponent(sid)}`,
          this._headers()
        );
        const data = JSON.parse(apiRes.body || "{}");
        const epMap = data && data.episode && typeof data.episode === "object" ? data.episode : {};
        for (const epObj of Object.values(epMap)) {
          if (!epObj || !epObj.episode) continue;
          const epNum = String(epObj.episode).trim();
          const showTitle = String(epObj.show || name || "").trim();
          const resList = Array.isArray(epObj.downloads)
            ? epObj.downloads
                .map((d) => String(d && d.res ? d.res : "").trim())
                .filter(Boolean)
                .sort((a, b) => (parseInt(b, 10) || 0) - (parseInt(a, 10) || 0))
            : [];
          const resSummary = resList.length > 0 ? resList.map((r) => `${r}p`).join(" / ") : "HTTPS";
          chapters.push({
            name: `Episode ${epNum}`,
            url: `${cleanUrl}?sid=${encodeURIComponent(sid)}&ep=${encodeURIComponent(epNum)}&show=${encodeURIComponent(showTitle)}`,
            dateUpload: epObj.release_date ? `${Date.parse(epObj.release_date) || ""}` : "",
            scanlator: `SubsPlease (${resSummary})`,
          });
        }
      }

      return {
        name,
        imageUrl,
        description,
        chapters,
        _diag: chapters.length === 0 ? `No SubsPlease episodes found (sid=${sid || "missing"})` : "",
      };
    },
    _extractBtih(magnet) {
      const m = String(magnet || "").match(/xt=urn:btih:([A-Za-z0-9]+)/i);
      return m ? m[1] : "";
    },
    _extractSeasonNumber(title) {
      const s = String(title || "");
      const m1 = s.match(/\bseason\s*(\d+)\b/i);
      if (m1) return parseInt(m1[1], 10);
      const m2 = s.match(/\b(\d+)(?:st|nd|rd|th)\s+season\b/i);
      if (m2) return parseInt(m2[1], 10);
      const m3 = s.match(/\bs(\d+)\b/i);
      if (m3) return parseInt(m3[1], 10);
      return 1;
    },
    _extractEpNumber(chapterName) {
      const m = String(chapterName || "").match(/(?:episode|ep\.?)\s*(\d+(?:\.\d+)?)/i);
      return m ? parseFloat(m[1]) : NaN;
    },
    async getVideoList(ctx, url) {
      const queryPart = String(url || "").split("?")[1] || "";
      const params = {};
      for (const pair of queryPart.split("&")) {
        const idx = pair.indexOf("=");
        if (idx === -1) continue;
        params[decodeURIComponent(pair.slice(0, idx))] = decodeURIComponent(pair.slice(idx + 1));
      }

      const sid = params.sid || "";
      const epNum = String(params.ep || "").trim();
      const showName = String(params.show || "").trim();
      const videos = [];

      // Fetch SubsPlease release metadata for per-quality tiers (1080p, 720p, 480p)
      let qualities = [];
      if (sid) {
        try {
          const apiRes = await ctx.client.get(
            `${this.baseUrl}/api/?f=show&tz=UTC&sid=${encodeURIComponent(sid)}`,
            this._headers()
          );
          const data = JSON.parse(apiRes.body || "{}");
          const epMap = data && data.episode && typeof data.episode === "object" ? data.episode : {};
          const matchEp = Object.values(epMap).find(
            (e) => e && String(e.episode).trim().replace(/^0+/, "") === epNum.replace(/^0+/, "")
          );
          if (matchEp && Array.isArray(matchEp.downloads)) {
            qualities = matchEp.downloads
              .filter((d) => d && d.res)
              .map((d) => ({
                res: String(d.res).trim(),
                hash: this._extractBtih(d.magnet),
              }))
              .sort((a, b) => (parseInt(b.res, 10) || 0) - (parseInt(a.res, 10) || 0));
          }
        } catch (_err) {
          // Continue to HTTPS fallback
        }
      }

      // 1. Optional HTTPS-only resolver bridge (strictly https://, never P2P or magnet)
      const resolverBase = (
        ctx.safePrefGet ? ctx.safePrefGet("anymex_ms_anime_subsplease_resolver_url", "") : ""
      )
        .toString()
        .trim()
        .replace(/\/+$/, "");

      if (resolverBase && /^https:\/\//i.test(resolverBase)) {
        const tiers = qualities.length > 0 ? qualities : [{ res: "1080", hash: "" }, { res: "720", hash: "" }, { res: "480", hash: "" }];
        for (const tier of tiers) {
          try {
            const reqUrl = `${resolverBase}/resolve?show=${encodeURIComponent(showName)}&episode=${encodeURIComponent(epNum)}&res=${encodeURIComponent(tier.res)}&hash=${encodeURIComponent(tier.hash)}`;
            const res = await ctx.client.get(reqUrl, { Accept: "application/json" });
            if (res && typeof res.statusCode === "number" && res.statusCode >= 400) continue;
            const payload = JSON.parse(res.body || "{}");
            const streamList = Array.isArray(payload.streams)
              ? payload.streams
              : payload.url
              ? [payload]
              : [];
            for (const s of streamList) {
              if (!s || !/^https:\/\//i.test(String(s.url || ""))) continue;
              videos.push({
                url: s.url,
                originalUrl: s.originalUrl || s.url,
                quality: s.quality || `SubsPlease (HTTPS) - ${tier.res}p`,
                headers: s.headers || {},
                subtitles: Array.isArray(s.subtitles) ? s.subtitles : [],
              });
            }
          } catch (_err) {
            // Try next tier
          }
        }
        if (videos.length > 0) return videos;
      }

      // 2. Zero-config iOS/iPadOS-native HTTPS resolution via built-in direct HTTPS providers
      //    (KickAssAnime 1080p HLS + subs -> AnimeGG -> AnimeHeaven, zero P2P/magnet)
      const fallbackVideos = await resolveDirectHttpsFallback(
        ctx,
        showName,
        epNum,
        "SubsPlease HTTPS"
      );
      videos.push(...fallbackVideos);

      return videos;
    },
  },
];

class DefaultExtension extends MultiSourceProvider {
  constructor() {
    super("anime", ANIME_SOURCES);
  }
}
