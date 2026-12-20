# AnymeX Multi-Source Extension (iOS / Mangayomi JS)

**Repository:** https://github.com/jasonperalta-code/AnymeX

A multi-source **Mangayomi JS** extension suite for **AnymeX** (runs natively on iOS with no JVM or JIT required), covering **Anime**, **Manga**, and **Novels** with in-app source selection.

## Why 3 Bundles?
In the Mangayomi / AnymeX extension schema, each extension entry has a single `itemType` (`0` = Manga, `1` = Anime, `2` = Novel). This repository shares one multi-source engine (`src/core/multisource.js`) and builds three self-contained extensions + repository indexes:

| Media Type | Built Extension | AnymeX Repo Index |
| --- | --- | --- |
| Anime | `javascript/anime/src/en/multisource_anime.js` | `anime_index.json` |
| Manga | `javascript/manga/src/en/multisource_manga.js` | `index.json` |
| Novel | `javascript/novel/src/en/multisource_novel.js` | `novel_index.json` |

## Choosing Sources in AnymeX (iOS)
Each extension exposes settings under **Extensions → Settings (⚙️)**:
1. **Enabled Sources** — Multi-select toggle of which sources to scrape.
2. **Browse / Popular Source** — Aggregate all enabled sources or browse one primary source.
3. **Show Source Tag on Titles** — Prefix titles with `[Source Name]`.
4. **Custom Sources (JSON)** — Add new CSS-selector sources directly in the app without rebuilding JS.

You can also switch sources on the fly from the **Search Filter** sheet (`Source` dropdown).

## Adding Your Own Sources
Edit the registries under `src/sources/`:
- `src/sources/anime_sources.js`
- `src/sources/manga_sources.js`
- `src/sources/novel_sources.js`

You can register either a declarative CSS-selector config (`createDeclarativeAdapter({...})`) or a full custom JS adapter object.

## Build & Test
```bash
# Build all three extensions and repo index JSONs
REPO_RAW_BASE="https://raw.githubusercontent.com/jasonperalta-code/AnymeX/main" npm run build

# Run local Mangayomi JS runtime tests
npm test
```

## Installing in AnymeX on iOS
1. In AnymeX on iOS → **Extensions → Repositories**, add:
   - **Anime (Mangayomi):** `https://raw.githubusercontent.com/jasonperalta-code/AnymeX/main/anime_index.json`
   - **Manga (Mangayomi):** `https://raw.githubusercontent.com/jasonperalta-code/AnymeX/main/index.json`
   - **Novel (Mangayomi):** `https://raw.githubusercontent.com/jasonperalta-code/AnymeX/main/novel_index.json`
2. Install the extensions and tap the **⚙️** icon on each to toggle your active sources.
