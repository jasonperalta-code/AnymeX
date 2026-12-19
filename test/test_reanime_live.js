#!/usr/bin/env node
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");

function loadLiveAnimeExtension() {
  const code = fs.readFileSync(
    path.join(ROOT, "javascript/anime/src/en/multisource_anime.js"),
    "utf8"
  );

  class MProvider {
    constructor() {
      this.source = {};
    }
  }

  class Client {
    async get(url, headers) {
      const res = await fetch(url, { headers: headers || {} });
      const body = await res.text();
      return { statusCode: res.status, body };
    }
  }

  class SharedPreferences {
    get() {
      return null;
    }
  }

  const sandbox = {
    MProvider,
    Client,
    Document: class {},
    SharedPreferences,
    console,
    JSON,
    encodeURIComponent,
    Date,
  };
  vm.createContext(sandbox);
  vm.runInContext(`${code}\n;globalThis.__ext = new DefaultExtension();`, sandbox);
  return sandbox.__ext;
}

(async () => {
  const ext = loadLiveAnimeExtension();

  console.log("1) Testing getPopular(1) on https://reanime.cz/ ...");
  const popular = await ext.getPopular(1);
  assert.ok(popular.list.length > 0, "Expected popular items");
  console.log(`   Found ${popular.list.length} popular items. First: ${popular.list[0].name}`);

  console.log("2) Testing getLatestUpdates(1) ...");
  const latest = await ext.getLatestUpdates(1);
  assert.ok(latest.list.length > 0, "Expected latest items");
  console.log(`   Found ${latest.list.length} latest items. First: ${latest.list[0].name}`);

  console.log('3) Testing search("Solo Leveling", 1, []) ...');
  const search = await ext.search("Solo Leveling", 1, []);
  assert.ok(search.list.length > 0, "Expected search results");
  const pick = search.list[0];
  console.log(`   Found ${search.list.length} results. Picked: ${pick.name}`);

  console.log(`4) Testing getDetail(${pick.link}) ...`);
  const detail = await ext.getDetail(pick.link);
  assert.ok(detail.name, "Expected anime title");
  assert.ok(detail.chapters.length > 0, "Expected episodes");
  console.log(
    `   Title: ${detail.name} | Status: ${detail.status} | Episodes: ${detail.chapters.length}`
  );
  console.log(`   First episode: ${detail.chapters[0].name}`);

  console.log(`5) Testing getVideoList(${detail.chapters[0].url}) ...`);
  const videos = await ext.getVideoList(detail.chapters[0].url);
  assert.ok(videos.length > 0, "Expected video servers");
  for (const v of videos) {
    console.log(`   - ${v.quality}: ${v.url}`);
  }

  console.log("\nLIVE Re:ANIME test passed!");
})().catch((err) => {
  console.error("LIVE test failed:", err);
  process.exit(1);
});
