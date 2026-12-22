#!/usr/bin/env node
/**
 * Local / Self-Hosted Re:ANIME (FlixCloud) HLS Decrypting Proxy
 *
 * Why a proxy is required for native FlixCloud playback in AnymeX:
 *   1. FlixCloud embed pages hide the stream URL behind WASM + PBKDF2 + AES-256-CBC.
 *   2. Master, video, and audio .m3u8 playlists are Base64 + XOR encrypted with a per-embed key.
 *   3. Every media segment (.png / .webp) is prefixed with a fake image header and XOR-obfuscated.
 *   4. FlixCloud segment CDNs block cloud/datacenter IPs, so running this on your own machine
 *      (Mac/PC/LAN) uses your residential IP and feeds clean, standard HLS to AnymeX.
 *
 * Usage:
 *   node server/reanime-proxy.mjs              # listens on http://127.0.0.1:8787
 *   PORT=9000 HOST=0.0.0.0 node server/reanime-proxy.mjs
 *
 * Then in AnymeX -> Extensions -> MultiSource Anime -> Settings:
 *   - Enable "Re:ANIME"
 *   - Set "Re:ANIME Stream Resolver API URL" to: http://127.0.0.1:8787
 */

import http from "node:http";
import { webcrypto as crypto } from "node:crypto";
import { pathToFileURL } from "node:url";

const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const FLIX_IMAGE_SEGMENT_XOR_KEY = Uint8Array.from([
  157, 42, 241, 71, 179, 142, 92, 112, 166, 25, 228, 59, 216, 98, 15, 197,
]);

const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function sha256hex(value) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    typeof value === "string" ? encoder.encode(value) : value
  );
  return Array.from(new Uint8Array(bytes))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function b64toU8(value) {
  return new Uint8Array(Buffer.from(String(value || ""), "base64"));
}

function readLeb(bytes, position) {
  let value = 0;
  let shift = 0;
  let next;
  do {
    next = bytes[position++];
    value |= (next & 127) << shift;
    shift += 7;
  } while (next & 128);
  return [value, position];
}

function extractPlaylistKey(wasmBytes) {
  let position = 8;
  while (position < wasmBytes.length) {
    const section = wasmBytes[position++];
    const [size, nextPosition] = readLeb(wasmBytes, position);
    position = nextPosition;
    if (section === 11) {
      const end = position + size;
      let dataPosition = position;
      const [count, countPosition] = readLeb(wasmBytes, dataPosition);
      dataPosition = countPosition;
      for (let i = 0; i < count && dataPosition < end; i++) {
        const [, flagsPosition] = readLeb(wasmBytes, dataPosition);
        dataPosition = flagsPosition;
        if (wasmBytes[dataPosition] !== 65) break;
        dataPosition++;
        const [, offsetPosition] = readLeb(wasmBytes, dataPosition);
        dataPosition = offsetPosition;
        if (wasmBytes[dataPosition] === 11) dataPosition++;
        const [dataLength, lengthPosition] = readLeb(wasmBytes, dataPosition);
        dataPosition = lengthPosition;
        const segment = wasmBytes.slice(dataPosition, dataPosition + dataLength);
        dataPosition += dataLength;
        if (segment.length >= 64) {
          const out = new Uint8Array(32);
          for (let j = 0; j < 32; j++) out[j] = segment[j] ^ segment[j + 32];
          return Buffer.from(out).toString("base64");
        }
      }
    }
    position += size;
  }
  return null;
}

async function deriveFields(seed) {
  let first = seed;
  for (let i = 0; i < 3; i++) first = await sha256hex(first + i);
  let second = first;
  for (let i = 0; i < 3; i++) second = await sha256hex(second + i);
  return {
    keyField: "kf_" + first.substring(8, 16),
    ivField: "ivf_" + first.substring(16, 24),
    containerName: "cd_" + first.substring(24, 32),
    arrayName: "ad_" + first.substring(32, 40),
    objectName: "od_" + first.substring(40, 48),
    tokenField: first.substring(48, 64) + "_" + first.substring(56, 64),
    keyFrag2Field: second.substring(0, 16) + "_" + second.substring(16, 24),
  };
}

function extractSsrObj(html) {
  const match = html.match(/\{type:"data",data:(\{)/);
  if (!match) throw new Error("SSR data block not found");
  let depth = 0;
  const start = html.indexOf("{", match.index + match[0].length - 1);
  for (let i = start; i < html.length; i++) {
    if (html[i] === "{") depth++;
    else if (html[i] === "}" && --depth === 0) return html.slice(start, i + 1);
  }
  throw new Error("SSR brace matching failed");
}

function parseJsLiteral(source) {
  let index = 0;
  function whitespace() {
    while (index < source.length && /\s/.test(source[index])) index++;
  }
  function doubleString() {
    let out = "";
    index++;
    while (index < source.length && source[index] !== '"') {
      if (source[index] === "\\") {
        index++;
        out += { n: "\n", t: "\t", r: "\r", '"': '"', "\\": "\\" }[source[index]] ?? source[index];
        index++;
      } else out += source[index++];
    }
    index++;
    return out;
  }
  function singleString() {
    let out = "";
    index++;
    while (index < source.length && source[index] !== "'") {
      if (source[index] === "\\") {
        index++;
        out +=
          source[index] === "'"
            ? "'"
            : { n: "\n", t: "\t", r: "\r", "\\": "\\" }[source[index]] ?? source[index];
        index++;
      } else out += source[index++];
    }
    index++;
    return out;
  }
  function key() {
    whitespace();
    if (source[index] === '"') return doubleString();
    if (source[index] === "'") return singleString();
    const match = source.slice(index).match(/^[a-zA-Z_$][a-zA-Z0-9_$]*/);
    if (!match) throw new Error(`Bad key at pos ${index}`);
    index += match[0].length;
    return match[0];
  }
  function object() {
    const out = {};
    index++;
    whitespace();
    while (index < source.length && source[index] !== "}") {
      if (source[index] === ",") {
        index++;
        whitespace();
        continue;
      }
      const property = key();
      whitespace();
      index++;
      out[property] = value();
      whitespace();
    }
    index++;
    return out;
  }
  function array() {
    const out = [];
    index++;
    whitespace();
    while (index < source.length && source[index] !== "]") {
      if (source[index] === ",") {
        index++;
        whitespace();
        continue;
      }
      out.push(value());
      whitespace();
    }
    index++;
    return out;
  }
  function value() {
    whitespace();
    if (source[index] === "{") return object();
    if (source[index] === "[") return array();
    if (source[index] === '"') return doubleString();
    if (source[index] === "'") return singleString();
    if (source.startsWith("true", index)) {
      index += 4;
      return true;
    }
    if (source.startsWith("false", index)) {
      index += 5;
      return false;
    }
    if (source.startsWith("null", index)) {
      index += 4;
      return null;
    }
    if (source.startsWith("undefined", index)) {
      index += 9;
      return null;
    }
    if (source.startsWith("!0", index)) {
      index += 2;
      return true;
    }
    if (source.startsWith("!1", index)) {
      index += 2;
      return false;
    }
    const match = source.slice(index).match(/^-?[\d.]+([eE][+-]?\d+)?/);
    if (match) {
      index += match[0].length;
      return parseFloat(match[0]);
    }
    throw new Error(`JS parse error at pos ${index}`);
  }
  return value();
}

function parseWasmDecrypt(bytes) {
  let position = 8;
  while (position < bytes.length) {
    const section = bytes[position++];
    const [size, nextPos] = readLeb(bytes, position);
    position = nextPos;
    if (section === 10) {
      position++;
      const [bodySize, nextBodyPos] = readLeb(bytes, position);
      position = nextBodyPos + bodySize;
      break;
    }
    position += size;
  }
  const [functionSize, fnPos] = readLeb(bytes, position);
  position = fnPos;
  const body = bytes.slice(position, position + functionSize);

  const xorEnd = [32, 2, 32, 5, 106, 45, 0, 0, 115, 33, 6];
  let transformStart = -1;
  outer: for (let i = 0; i < body.length - xorEnd.length; i++) {
    for (let j = 0; j < xorEnd.length; j++) if (body[i + j] !== xorEnd[j]) continue outer;
    transformStart = i + xorEnd.length;
    break;
  }
  if (transformStart < 0) throw new Error("WASM: transform start not found");

  let transformEnd = -1;
  let step = 36;
  for (let i = transformStart; i < body.length - 4; i++) {
    if (body[i] === 32 && body[i + 1] === 5 && body[i + 2] === 65) {
      const [value, nextIndex] = readLeb(body, i + 3);
      if (body[nextIndex] === 108) {
        transformEnd = i;
        step = value;
        break;
      }
    }
  }
  if (transformEnd < 0) throw new Error("WASM: keystream not found");

  const code = body.slice(transformStart, transformEnd);
  function transform(inputByte) {
    let local = inputByte & 255;
    const stack = [];
    let index = 0;
    while (index < code.length) {
      const opcode = code[index++];
      if (opcode === 32) {
        const [localIndex, nextIndex] = readLeb(code, index);
        index = nextIndex;
        stack.push(localIndex === 6 ? local : 0);
      } else if (opcode === 33) {
        const [localIndex, nextIndex] = readLeb(code, index);
        index = nextIndex;
        const val = stack.pop();
        if (localIndex === 6) local = val & 255;
      } else if (opcode === 65) {
        const [val, nextIndex] = readLeb(code, index);
        index = nextIndex;
        stack.push(val);
      } else if (opcode === 106) {
        const right = stack.pop();
        const left = stack.pop();
        stack.push((left + right) & 255);
      } else if (opcode === 107) {
        const right = stack.pop();
        const left = stack.pop();
        stack.push((left - right + 256) & 255);
      } else if (opcode === 113) {
        const right = stack.pop();
        const left = stack.pop();
        stack.push((left & right) & 255);
      } else if (opcode === 114) {
        const right = stack.pop();
        const left = stack.pop();
        stack.push((left | right) & 255);
      } else if (opcode === 115) {
        const right = stack.pop();
        const left = stack.pop();
        stack.push((left ^ right) & 255);
      } else if (opcode === 116) {
        const right = stack.pop();
        const left = stack.pop();
        stack.push((left << (right & 7)) & 255);
      } else if (opcode === 118) {
        const right = stack.pop();
        const left = stack.pop();
        stack.push((left >>> (right & 7)) & 255);
      }
    }
    return local;
  }
  return { step, transform };
}

function runDecrypt(wasmBytes, fragment, keyFragment, token, seed) {
  const { step, transform } = parseWasmDecrypt(wasmBytes);
  const out = new Uint8Array(fragment.length);
  for (let i = 0; i < fragment.length; i++) {
    const val = fragment[i] ^ keyFragment[i] ^ (token[i] & 255);
    out[i] = transform(val) ^ ((i * step + seed) & 255);
  }
  return out;
}

export async function extractFlixcloud(
  embedHtml,
  { fetchImpl = fetch, apiBase = "https://flixcloud.cc", headers = {}, referer = "https://reanime.cz/" } = {}
) {
  const data = parseJsLiteral(extractSsrObj(embedHtml));
  const seed = data.obfuscation_seed;
  if (!seed) throw new Error("obfuscation_seed missing");

  const fields = await deriveFields(seed);
  const cryptoData = data.obfuscated_crypto_data;
  const container = cryptoData && cryptoData[fields.containerName];
  const arr = container && container[fields.arrayName];
  const obj = arr && arr[0] && arr[0][fields.objectName];
  if (!obj) throw new Error("Obfuscated crypto container structure missing");

  const fragment = b64toU8(obj[fields.keyField]);
  const iv = b64toU8(obj[fields.ivField]);
  const keyFragment = b64toU8(data[fields.keyFrag2Field]);
  const token = data[fields.tokenField];
  if (!token) throw new Error("FlixCloud token missing");

  const tokenRes = await fetchImpl(`${apiBase}/api/m3u8/${token}`, {
    headers: { "User-Agent": DEFAULT_UA, ...headers, ...(referer ? { Referer: referer } : {}) },
  });
  if (!tokenRes.ok) throw new Error(`Token API HTTP ${tokenRes.status}`);
  const tokenData = await tokenRes.json();

  const videoKey = (await sha256hex(token + "vid")).substring(0, 10);
  const tokenKey = (await sha256hex(token + "key")).substring(0, 10);
  const videoBytes = b64toU8(tokenData[videoKey]);
  const tokenBytes = b64toU8(tokenData[tokenKey]);
  if (!videoBytes.length || !tokenBytes.length) {
    throw new Error("FlixCloud token payload fields missing");
  }

  const seedNumber = parseInt(seed.substring(0, 8), 16);
  const wasmPayload = b64toU8(data.w_payload ?? "");
  if (!wasmPayload.length) throw new Error("w_payload missing");

  const playlistKey = extractPlaylistKey(wasmPayload);
  const wasmOut = runDecrypt(wasmPayload, fragment, keyFragment, tokenBytes, seedNumber);

  const material = await crypto.subtle.importKey("raw", wasmOut, { name: "PBKDF2" }, false, [
    "deriveBits",
  ]);
  const derived = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "PBKDF2", salt: encoder.encode(seed), iterations: 1000, hash: "SHA-256" },
      material,
      256
    )
  );
  for (let i = 0; i < 32; i++) derived[i] ^= seed.charCodeAt(i % seed.length);
  const aesKeyBytes = new Uint8Array(await crypto.subtle.digest("SHA-256", derived));
  const aesKey = await crypto.subtle.importKey("raw", aesKeyBytes, { name: "AES-CBC" }, false, [
    "decrypt",
  ]);
  const plain = await crypto.subtle.decrypt({ name: "AES-CBC", iv }, aesKey, videoBytes);
  const url = decoder.decode(plain).trim().replace(/\0+$/, "");
  if (!url.startsWith("http")) throw new Error(`Unexpected decrypted URL: ${url.slice(0, 60)}`);

  return {
    url,
    playlistKey,
    subtitles: Array.isArray(data.subtitles) ? data.subtitles : [],
    videoTitle: data.video_title ?? null,
    introChapter: data.intro_chapter ?? null,
    outroChapter: data.outro_chapter ?? null,
  };
}

export function decryptFlixManifest(bodyBuffer, playlistKey) {
  const raw = Buffer.isBuffer(bodyBuffer) ? bodyBuffer : Buffer.from(bodyBuffer);
  const trimmed = raw.toString("utf8").trim();
  if (trimmed.startsWith("#EXTM3U")) return trimmed;
  if (!playlistKey) throw new Error("FlixCloud playlist key missing for encrypted manifest");

  const key = Buffer.from(playlistKey, "base64");
  const payload = Buffer.from(trimmed, "base64");
  const out = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i++) {
    out[i] = payload[i] ^ key[i % key.length];
  }
  const text = out.toString("utf8").trim();
  if (!text.startsWith("#EXTM3U")) throw new Error("FlixCloud manifest decrypt failed");
  return text;
}

export function unwrapFlixImageSegment(bodyBuffer) {
  const body = Buffer.isBuffer(bodyBuffer) ? bodyBuffer : Buffer.from(bodyBuffer);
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

  const out = Buffer.from(body.subarray(offset));
  if (needsXor) {
    for (let i = 0; i < out.length; i++) {
      out[i] ^= FLIX_IMAGE_SEGMENT_XOR_KEY[i % FLIX_IMAGE_SEGMENT_XOR_KEY.length];
    }
  }
  return { body: out, unwrapped: true };
}

function extractMasterResolutions(m3u8Text) {
  const list = [];
  const seen = new Set();
  for (const rawLine of String(m3u8Text || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("#EXT-X-STREAM-INF:")) continue;
    const m = line.match(/RESOLUTION=\d+x(\d{3,4})/i);
    if (m) {
      const r = parseInt(m[1], 10);
      if (r && !seen.has(r)) {
        seen.add(r);
        list.push(r);
      }
    }
  }
  return list.sort((a, b) => b - a);
}

/**
 * Rewrites a decrypted FlixCloud master or media .m3u8 playlist so that every
 * nested playlist, AES-128 key, and image-wrapped segment routes through this proxy.
 */
export function rewriteFlixManifest(m3u8Text, baseUrl, proxyOrigin, playlistKey, opts = {}) {
  const lines = String(m3u8Text || "").split(/\r?\n/);
  const isMaster = lines.some((l) => l.trim().startsWith("#EXT-X-STREAM-INF"));
  const audioPref = String(opts.audio || "").toLowerCase();
  const targetRes = opts.res ? parseInt(String(opts.res), 10) : 0;

  const mkM3u8Proxy = (absUrl) => {
    const p = new URLSearchParams({ u: absUrl });
    if (playlistKey) p.set("k", playlistKey);
    return `${proxyOrigin}/proxy/m3u8?${p.toString()}`;
  };
  const mkSegProxy = (absUrl) => `${proxyOrigin}/proxy/seg?${new URLSearchParams({ u: absUrl }).toString()}`;
  const mkRawProxy = (absUrl) => `${proxyOrigin}/proxy/raw?${new URLSearchParams({ u: absUrl }).toString()}`;

  const out = [];
  let skipNextUri = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    if (line.startsWith("#EXT-X-MEDIA:")) {
      let rewritten = line.replace(/URI="([^"]+)"/i, (_, uri) => {
        const abs = new URL(uri, baseUrl).toString();
        return `URI="${mkM3u8Proxy(abs)}"`;
      });
      if (audioPref === "dub" || audioPref === "sub") {
        const isEng = /LANGUAGE="en|NAME="English/i.test(rewritten);
        const isJpn = /LANGUAGE="jp|NAME="Native|NAME="Japanese/i.test(rewritten);
        if (audioPref === "dub" && (isEng || isJpn)) {
          rewritten = rewritten.replace(/DEFAULT=(?:YES|NO)/i, isEng ? "DEFAULT=YES" : "DEFAULT=NO");
        } else if (audioPref === "sub" && (isEng || isJpn)) {
          rewritten = rewritten.replace(/DEFAULT=(?:YES|NO)/i, isJpn ? "DEFAULT=YES" : "DEFAULT=NO");
        }
      }
      out.push(rewritten);
      continue;
    }

    if (line.startsWith("#EXT-X-KEY:")) {
      const rewritten = line.replace(/URI="([^"]+)"/i, (_, uri) => {
        const abs = new URL(uri, baseUrl).toString();
        return `URI="${mkRawProxy(abs)}"`;
      });
      out.push(rewritten);
      continue;
    }

    if (line.startsWith("#EXT-X-MAP:")) {
      const rewritten = line.replace(/URI="([^"]+)"/i, (_, uri) => {
        const abs = new URL(uri, baseUrl).toString();
        return `URI="${mkSegProxy(abs)}"`;
      });
      out.push(rewritten);
      continue;
    }

    if (line.startsWith("#EXT-X-STREAM-INF:")) {
      if (targetRes > 0) {
        const m = line.match(/RESOLUTION=\d+x(\d{3,4})/i);
        const res = m ? parseInt(m[1], 10) : 0;
        if (res && res !== targetRes) {
          skipNextUri = true;
          continue;
        }
      }
      skipNextUri = false;
      out.push(line);
      continue;
    }

    if (line.startsWith("#")) {
      out.push(line);
      continue;
    }

    if (skipNextUri) {
      skipNextUri = false;
      continue;
    }

    const abs = new URL(line, baseUrl).toString();
    out.push(isMaster ? mkM3u8Proxy(abs) : mkSegProxy(abs));
  }

  return out.join("\n") + "\n";
}

export function createReanimeProxyServer({ fetchImpl = fetch } = {}) {
  const extractCache = new Map();
  const CACHE_TTL_MS = 5 * 60 * 1000;

  function sendJson(res, status, data) {
    res.writeHead(status, {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
    });
    res.end(JSON.stringify(data));
  }

  function getOrigin(req) {
    const proto = req.headers["x-forwarded-proto"] || "http";
    const host = req.headers["x-forwarded-host"] || req.headers.host || "127.0.0.1:8787";
    return `${proto}://${host}`;
  }

  async function resolveEmbed(link) {
    const cached = extractCache.get(link);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      return cached.value;
    }
    const embedRes = await fetchImpl(link, {
      headers: { "User-Agent": DEFAULT_UA, Referer: "https://reanime.cz/" },
    });
    if (!embedRes.ok) throw new Error(`FlixCloud embed HTTP ${embedRes.status}`);
    const extracted = await extractFlixcloud(await embedRes.text(), {
      fetchImpl,
      apiBase: new URL(link).origin,
      headers: { "User-Agent": DEFAULT_UA },
      referer: "https://reanime.cz/",
    });

    // Fetch master playlist once to discover available resolutions
    let resolutions = [];
    try {
      const mRes = await fetchImpl(extracted.url, {
        headers: {
          "User-Agent": DEFAULT_UA,
          Referer: "https://flixcloud.cc/",
          Origin: "https://flixcloud.cc",
        },
      });
      if (mRes.ok) {
        const decrypted = decryptFlixManifest(
          Buffer.from(await mRes.arrayBuffer()),
          extracted.playlistKey
        );
        resolutions = extractMasterResolutions(decrypted);
      }
    } catch (_err) {
      // Non-fatal: caller still gets full master playlist
    }

    const value = { ...extracted, resolutions };
    extractCache.set(link, { ts: Date.now(), value });
    return value;
  }

  return http.createServer(async (req, res) => {
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, OPTIONS",
        "Access-Control-Allow-Headers": "*",
      });
      return res.end();
    }

    const origin = getOrigin(req);
    const reqUrl = new URL(req.url || "/", origin);

    try {
      if (reqUrl.pathname === "/healthz" || reqUrl.pathname === "/") {
        return sendJson(res, 200, {
          status: "ok",
          service: "reanime-flixcloud-proxy",
          routes: ["/stream/from-link?link=...&audio=sub|dub", "/proxy/m3u8", "/proxy/seg", "/proxy/raw"],
        });
      }

      if (reqUrl.pathname === "/stream/from-link") {
        const link = reqUrl.searchParams.get("link") || "";
        const audio = (reqUrl.searchParams.get("audio") || "sub").toLowerCase();
        if (!/^https?:\/\//i.test(link)) {
          return sendJson(res, 400, { error: "Missing or invalid ?link= parameter" });
        }

        const info = await resolveEmbed(link);
        const mkMaster = (extra = {}) => {
          const p = new URLSearchParams({ u: info.url, audio });
          if (info.playlistKey) p.set("k", info.playlistKey);
          if (extra.res) p.set("res", String(extra.res));
          return `${origin}/proxy/m3u8?${p.toString()}`;
        };

        const subtitles = (info.subtitles || [])
          .filter((s) => s && (s.url || s.file))
          .map((s) => {
            const subUrl = s.url || s.file;
            return {
              url: `${origin}/proxy/raw?${new URLSearchParams({ u: subUrl }).toString()}`,
              language: s.language || s.label || s.lang || "Subtitle",
            };
          });

        const streams =
          info.resolutions.length > 0
            ? info.resolutions.map((r) => ({
                url: mkMaster({ res: r }),
                quality: `${r}p`,
                resolution: r,
              }))
            : [{ url: mkMaster(), quality: "Auto" }];

        return sendJson(res, 200, {
          proxy: true,
          url: mkMaster(),
          streams,
          subtitles,
          video_title: info.videoTitle,
          intro: info.introChapter,
          outro: info.outroChapter,
        });
      }

      if (reqUrl.pathname === "/proxy/m3u8") {
        const target = reqUrl.searchParams.get("u") || "";
        const key = reqUrl.searchParams.get("k") || "";
        const audio = reqUrl.searchParams.get("audio") || "";
        const resFilter = reqUrl.searchParams.get("res") || "";
        if (!/^https?:\/\//i.test(target)) return sendJson(res, 400, { error: "Invalid u" });

        const upstream = await fetchImpl(target, {
          headers: {
            "User-Agent": DEFAULT_UA,
            Referer: "https://flixcloud.cc/",
            Origin: "https://flixcloud.cc",
          },
        });
        if (!upstream.ok) {
          return sendJson(res, upstream.status, { error: `Upstream manifest HTTP ${upstream.status}` });
        }

        const decrypted = decryptFlixManifest(Buffer.from(await upstream.arrayBuffer()), key);
        const rewritten = rewriteFlixManifest(decrypted, target, origin, key, {
          audio,
          res: resFilter,
        });

        res.writeHead(200, {
          "Content-Type": "application/vnd.apple.mpegurl",
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "no-store",
        });
        return res.end(rewritten);
      }

      if (reqUrl.pathname === "/proxy/seg") {
        const target = reqUrl.searchParams.get("u") || "";
        if (!/^https?:\/\//i.test(target)) return sendJson(res, 400, { error: "Invalid u" });

        const upstream = await fetchImpl(target, {
          headers: {
            "User-Agent": DEFAULT_UA,
            Referer: "https://flixcloud.cc/",
            Origin: "https://flixcloud.cc",
            Accept: "*/*",
          },
        });
        if (!upstream.ok) {
          return sendJson(res, upstream.status, { error: `Upstream segment HTTP ${upstream.status}` });
        }

        const rawBuf = Buffer.from(await upstream.arrayBuffer());
        const { body } = unwrapFlixImageSegment(rawBuf);

        res.writeHead(200, {
          "Content-Type": "video/mp2t",
          "Content-Length": body.length,
          "Access-Control-Allow-Origin": "*",
          "Cache-Control": "public, max-age=3600",
        });
        return res.end(body);
      }

      if (reqUrl.pathname === "/proxy/raw") {
        const target = reqUrl.searchParams.get("u") || "";
        if (!/^https?:\/\//i.test(target)) return sendJson(res, 400, { error: "Invalid u" });

        const upstream = await fetchImpl(target, {
          headers: {
            "User-Agent": DEFAULT_UA,
            Referer: "https://flixcloud.cc/",
            Origin: "https://flixcloud.cc",
          },
        });
        if (!upstream.ok) {
          return sendJson(res, upstream.status, { error: `Upstream HTTP ${upstream.status}` });
        }

        const buf = Buffer.from(await upstream.arrayBuffer());
        const ct = upstream.headers.get("content-type") || "application/octet-stream";
        res.writeHead(200, {
          "Content-Type": ct,
          "Content-Length": buf.length,
          "Access-Control-Allow-Origin": "*",
        });
        return res.end(buf);
      }

      return sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      return sendJson(res, 502, { error: err && err.message ? err.message : String(err) });
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const host = process.env.HOST || "127.0.0.1";
  const port = Number(process.env.PORT || 8787);
  const server = createReanimeProxyServer();
  server.listen(port, host, () => {
    console.log(`Re:ANIME FlixCloud proxy listening on http://${host}:${port}`);
    console.log(`Set "Re:ANIME Stream Resolver API URL" in AnymeX to: http://${host}:${port}`);
  });
}
