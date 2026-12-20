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
      let servers = [];
      try {
        const res = await ctx.client.get(url, this._headers());
        if (!res.statusCode || res.statusCode < 400) {
          const data = JSON.parse(res.body);
          servers = Array.isArray(data.servers) ? data.servers : [];
        }
      } catch (err) {
        console.log(`[Re:ANIME] /api/flix lookup failed: ${err}`);
      }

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

      const flixMatch = String(url || "").match(/\/api\/flix\/(\d+)\/(\d+)/);
      const anilistId = flixMatch ? flixMatch[1] : "";
      const epNum = flixMatch ? flixMatch[2] : "";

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

      // 1. If a dedicated ReAnime.to-API resolver is configured, try /stream/from-link first
      if (resolverBase && servers.length > 0) {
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
            if (streamRes && typeof streamRes.statusCode === "number" && streamRes.statusCode >= 400) {
              throw new Error(`HTTP ${streamRes.statusCode}`);
            }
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
                  const manifestUrls = isMaster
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
        JSON.stringify({ query: gql, variables })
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
