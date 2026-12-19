#!/usr/bin/env node
"use strict";

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");

function loadLiveMangaExtension() {
  const code = fs.readFileSync(
    path.join(ROOT, "javascript/manga/src/en/multisource_manga.js"),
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
  const ext = loadLiveMangaExtension();

  console.log("1) Testing getPopular(1) on MangaDex ...");
  const popular = await ext.getPopular(1);
  assert.ok(popular.list.length > 0, "Expected popular manga");
  console.log(`   Found ${popular.list.length} items. First: ${popular.list[0].name}`);

  console.log("2) Testing getLatestUpdates(1) ...");
  const latest = await ext.getLatestUpdates(1);
  assert.ok(latest.list.length > 0, "Expected latest manga");
  console.log(`   Found ${latest.list.length} items. First: ${latest.list[0].name}`);

  console.log('3) Testing search("Berserk", 1, []) ...');
  const search = await ext.search("Berserk", 1, []);
  assert.ok(search.list.length > 0, "Expected search results");
  const pick = search.list[0];
  console.log(`   Found ${search.list.length} results. Picked: ${pick.name}`);

  console.log(`4) Testing getDetail(${pick.link}) ...`);
  const detail = await ext.getDetail(pick.link);
  assert.ok(detail.name, "Expected manga title");
  assert.ok(detail.chapters.length > 0, "Expected English chapters");
  console.log(
    `   Title: ${detail.name} | Author: ${detail.author} | Chapters: ${detail.chapters.length}`
  );
  console.log(`   Latest chapter: ${detail.chapters[0].name}`);

  console.log(`5) Testing getPageList(${detail.chapters[0].url}) ...`);
  const pages = await ext.getPageList(detail.chapters[0].url);
  assert.ok(pages.length > 0, "Expected chapter pages");
  console.log(`   Found ${pages.length} pages. First page: ${pages[0].url}`);

  console.log("\nLIVE MangaDex test passed!");
})().catch((err) => {
  console.error("LIVE MangaDex test failed:", err);
  process.exit(1);
});
