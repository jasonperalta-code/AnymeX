#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const REPO_RAW_BASE = (
  process.env.REPO_RAW_BASE ||
  "https://raw.githubusercontent.com/jasonperalta-code/AnymeX/main"
).replace(/\/+$/, "");

const VERSION = "0.4.10";

const TARGETS = [
  {
    mediaKind: "anime",
    itemType: 1,
    isManga: false,
    name: "MultiSource Anime",
    lang: "en",
    id: 901001,
    sourcesVar: "ANIME_SOURCES",
    sourcesFile: "src/sources/anime_sources.js",
    pkgPath: "anime/src/en/multisource_anime.js",
    indexFile: "anime_index.json",
    iconUrl: "https://raw.githubusercontent.com/RyanYuuki/AnymeX/main/logo.png",
  },
  {
    mediaKind: "manga",
    itemType: 0,
    isManga: true,
    name: "MultiSource Manga",
    lang: "en",
    id: 901002,
    baseUrl: "https://mangadex.org",
    sourcesVar: "MANGA_SOURCES",
    sourcesFile: "src/sources/manga_sources.js",
    pkgPath: "manga/src/en/multisource_manga.js",
    indexFile: "index.json",
    iconUrl: "https://raw.githubusercontent.com/RyanYuuki/AnymeX/main/logo.png",
  },
  {
    mediaKind: "novel",
    itemType: 2,
    isManga: false,
    name: "MultiSource Novel",
    lang: "en",
    id: 901003,
    sourcesVar: "NOVEL_SOURCES",
    sourcesFile: "src/sources/novel_sources.js",
    pkgPath: "novel/src/en/multisource_novel.js",
    indexFile: "novel_index.json",
    iconUrl: "https://raw.githubusercontent.com/RyanYuuki/AnymeX/main/logo.png",
  },
];

function stripCommonJsExport(code) {
  return code.replace(/\nif\s*\(typeof module !== "undefined"[\s\S]*?\n\}\s*$/, "\n");
}

function build() {
  const coreCode = stripCommonJsExport(
    fs.readFileSync(path.join(ROOT, "src/core/multisource.js"), "utf8")
  );

  for (const t of TARGETS) {
    const sourcesCode = fs.readFileSync(path.join(ROOT, t.sourcesFile), "utf8");

    const sourceMeta = {
      id: t.id,
      name: t.name,
      lang: t.lang,
      baseUrl: t.baseUrl || "https://multisource.local",
      apiUrl: "",
      iconUrl: t.iconUrl,
      typeSource: "single",
      itemType: t.itemType,
      isManga: t.isManga,
      isNsfw: false,
      version: VERSION,
      dateFormat: "",
      dateFormatLocale: "",
      pkgPath: t.pkgPath,
      appMinVerReq: "0.5.0",
    };

    const bundle = [
      `const mangayomiSources = [${JSON.stringify(sourceMeta, null, 2)}];`,
      "",
      coreCode.trim(),
      "",
      sourcesCode.trim(),
      "",
      `class DefaultExtension extends MultiSourceProvider {`,
      `  constructor() {`,
      `    super("${t.mediaKind}", ${t.sourcesVar});`,
      `  }`,
      `}`,
      "",
    ].join("\n");

    const outJsPath = path.join(ROOT, "javascript", t.pkgPath);
    fs.mkdirSync(path.dirname(outJsPath), { recursive: true });
    fs.writeFileSync(outJsPath, bundle, "utf8");

    const indexEntry = Object.assign({}, sourceMeta, {
      sourceCodeLanguage: 1, // 1 = JavaScript
      sourceCodeUrl: `${REPO_RAW_BASE}/javascript/${t.pkgPath}`,
    });

    const outIndexPath = path.join(ROOT, t.indexFile);
    fs.writeFileSync(outIndexPath, JSON.stringify([indexEntry], null, 2) + "\n", "utf8");

    console.log(`Built ${path.relative(ROOT, outJsPath)} -> ${t.indexFile}`);
  }
}

build();
