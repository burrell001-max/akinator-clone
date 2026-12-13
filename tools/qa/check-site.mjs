#!/usr/bin/env node
/* Static QA for mindgenieai.xyz: links, ids, scripts, category wiring and
   storage keys. Runs without a browser and without dependencies.

     node tools/qa/check-site.mjs

   Exits non-zero when a check fails. The browser half of the harness lives in
   win-paths.mjs; this half catches the mistakes that break a page before any
   JavaScript runs.
*/

import { readFile, readdir, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { ROOT } from "./lib.mjs";
import { contentChecks } from "./check-content.mjs";
import { CATEGORIES, CATEGORY_ORDER, GAMES } from "../content/games-data.mjs";

const problems = [];
const notes = [];
const fail = (file, message) => problems.push(`${file}: ${message}`);

async function walk(dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) await walk(full, out);
    else out.push(full);
  }
  return out;
}

const files = await walk(ROOT);
const htmlFiles = files.filter((file) => extname(file) === ".html");
const byPath = new Set(files.map((file) => file.replace(/\\/g, "/")));

const CATEGORY_KEYS = ["brain", "daily", "number", "word", "crossword", "sudoku", "memory", "sort", "math", "puzzle"];

/* The language list is shared with the runtime; hreflang has to match it. */
const langSandbox = {};
new Function("window", await readFile(join(ROOT, "langs.js"), "utf8"))(langSandbox);
const LANG_CODES = (langSandbox.LANGS || []).map((lang) => lang.code);

function attr(tag, name) {
  const match = tag.match(new RegExp(`${name}\\s*=\\s*"([^"]*)"`, "i"));
  return match ? match[1] : "";
}

function stripTags(html) {
  return html.replace(/<script[\s\S]*?<\/script>/gi, "").replace(/<style[\s\S]*?<\/style>/gi, "");
}

/* ── Every page: ids, links, scripts ─────────────────────────────────────── */
for (const file of htmlFiles) {
  const rel = relative(ROOT, file).replace(/\\/g, "/");
  const html = await readFile(file, "utf8");
  const body = stripTags(html);

  const ids = [...body.matchAll(/\sid\s*=\s*"([^"]+)"/gi)].map((match) => match[1]);
  const seen = new Set();
  for (const id of ids) {
    if (seen.has(id)) fail(rel, `duplicate id "${id}"`);
    seen.add(id);
  }

  const refs = [...html.matchAll(/(?:href|src)\s*=\s*"([^"]+)"/gi)].map((match) => match[1]);
  for (const ref of refs) {
    /* A protocol-relative //host/path is another origin, not a page in the
       checkout: GoatCounter's counter is loaded that way. */
    if (/^(https?:|mailto:|tel:|data:|#|\/\/)/i.test(ref)) continue;
    const clean = ref.split("?")[0].split("#")[0];
    if (!clean) continue;
    const target = clean.startsWith("/") ? join(ROOT, clean) : join(file, "..", clean);
    const asFile = target.endsWith("/") ? join(target, "index.html") : target;
    if (!existsSync(asFile)) fail(rel, `missing local target "${ref}"`);
  }

  /* Inline scripts have to parse. node --check needs files, so keep it cheap:
     unbalanced braces and stray "</script" are the usual culprits. */
  const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)].map((match) => match[1]);
  for (const source of scripts) {
    if (/<\/script/i.test(source)) fail(rel, "inline script contains a literal </script");
    const opens = (source.match(/\{/g) || []).length;
    const closes = (source.match(/\}/g) || []).length;
    if (opens !== closes) fail(rel, `inline script has ${opens} "{" and ${closes} "}"`);
  }
}

/* ── Games hub: category keys, cards and the ribbon ──────────────────────── */
const hubPath = join(ROOT, "games/index.html");
const hub = await readFile(hubPath, "utf8");

const pills = [...hub.matchAll(/data-filter="([^"]+)"/g)].map((match) => match[1]);
const expectedFilters = ["all", ...CATEGORY_KEYS];
for (const key of expectedFilters) {
  if (!pills.includes(key)) fail("games/index.html", `hub is missing the "${key}" filter pill`);
}
for (const key of pills) {
  if (!expectedFilters.includes(key)) fail("games/index.html", `unknown filter pill "${key}"`);
}

const cards = [...hub.matchAll(/<a class="game-card"[\s\S]*?<\/a>/g)].map((match) => match[0]);
if (cards.length !== 30) notes.push(`hub lists ${cards.length} game cards`);
for (const card of cards) {
  const href = attr(card, "href");
  const cats = attr(card, "data-cats").split(/\s+/).filter(Boolean);
  if (!existsSync(join(ROOT, href))) fail("games/index.html", `card target missing "${href}"`);
  if (!cats.length) fail("games/index.html", `card ${href} has no data-cats`);
  for (const cat of cats) {
    if (!CATEGORY_KEYS.includes(cat)) fail("games/index.html", `card ${href} uses unknown category "${cat}"`);
  }
}

/* The ribbon is the site-wide category nav: its targets must be real filters,
   otherwise a click lands on an unfiltered grid. */
const ribbonPages = files.filter((file) => extname(file) === ".html");
let ribbonCount = 0;
for (const file of ribbonPages) {
  const rel = relative(ROOT, file).replace(/\\/g, "/");
  const html = await readFile(file, "utf8");
  if (!html.includes("mg-cat-ribbon")) continue;
  ribbonCount++;
  const links = [...html.matchAll(/class="mg-cat-ribbon[^"]*"[\s\S]*?<\/nav>/g)]
    .flatMap((match) => [...match[0].matchAll(/href="\/games\/#([^"]+)"/g)].map((link) => link[1]));
  if (links.length !== CATEGORY_KEYS.length) {
    fail(rel, `ribbon has ${links.length} category links, expected ${CATEGORY_KEYS.length}`);
  }
  for (const key of links) {
    if (!CATEGORY_KEYS.includes(key)) fail(rel, `ribbon links to unknown category "#${key}"`);
  }
  if (!/<link rel="stylesheet" href="\/games\/ribbon\.css">/.test(html)) {
    fail(rel, "ribbon markup without the ribbon.css stylesheet");
  }
}
notes.push(`${ribbonCount} pages carry the category ribbon`);

/* ── Category pages, related blocks and social cards ─────────────────────── */
/* The category pages, the related-game blocks and every og:image are produced
   by tools/build/build-pages.mjs from tools/content/games-data.mjs. These
   checks compare the output back against that data, so a hand edit that drifts
   from the source of truth fails here instead of shipping. */

/* The catalog floor: every category must offer at least five genuinely
   playable games. Cross-listing is allowed (a Sudoku is also a number game),
   because the shelf and hub filter on the full list. */
for (const key of CATEGORY_ORDER) {
  const count = GAMES.filter((game) => game.cats.includes(key)).length;
  if (count < 5) fail("tools/content/games-data.mjs", `${CATEGORIES[key].name} has ${count} game(s), needs at least 5`);
}
notes.push("category floor: every category lists at least five games");

const hubCardCats = new Map();
for (const card of cards) {
  const slug = attr(card, "href").replace("/games/", "").replace(".html", "");
  hubCardCats.set(slug, attr(card, "data-cats").split(/\s+/).filter(Boolean));
}
for (const game of GAMES) {
  const cats = hubCardCats.get(game.slug);
  if (!cats) fail("games/index.html", `no hub card for ${game.slug}`);
  else if (cats.join(" ") !== game.cats.join(" ")) {
    fail("games/index.html", `card ${game.slug} says "${cats.join(" ")}", games-data.mjs says "${game.cats.join(" ")}"`);
  }
}

/* ── Homepage shelf: cards, cross-listing and five-per-category ──────────── */
/* The shelf used to filter on a single home category, so a pill showed one or
   two cards even though the catalog had five or more. Each card now carries
   every category name it belongs to, and this check keeps it in sync with
   games-data.mjs and enforces the five-per-category floor. */
const homePath = join(ROOT, "index.html");
const homeHtml = await readFile(homePath, "utf8");
const shelfStart = homeHtml.indexOf('id="mg-games-shelf"');
const shelf = homeHtml.slice(homeHtml.lastIndexOf("<section", shelfStart), homeHtml.indexOf("</section>", shelfStart));
const shelfCards = [...shelf.matchAll(/<a class="fb-game-card"[\s\S]*?<\/a>/g)].map((match) => match[0]);
if (!shelfCards.length) fail("index.html", "games shelf has no cards");
const shelfCats = new Map();
const knownNames = CATEGORY_KEYS.map((key) => CATEGORIES[key].name);
for (const card of shelfCards) {
  const href = attr(card, "href");
  const slug = href.replace("/games/", "").replace(".html", "");
  const names = attr(card, "data-cats").split("|").filter(Boolean);
  if (!existsSync(join(ROOT, href))) fail("index.html", `shelf card target missing "${href}"`);
  if (!names.length) fail("index.html", `shelf card ${slug} has no data-cats`);
  for (const name of names) {
    if (!knownNames.includes(name)) fail("index.html", `shelf card ${slug} uses unknown category "${name}"`);
  }
  shelfCats.set(slug, names);
}
for (const game of GAMES) {
  const expected = game.cats.map((key) => CATEGORIES[key].name);
  const actual = shelfCats.get(game.slug);
  if (!actual) fail("index.html", `no shelf card for ${game.slug}`);
  else if (actual.join("|") !== expected.join("|")) {
    fail("index.html", `shelf card ${game.slug} says "${actual.join("|")}", games-data.mjs says "${expected.join("|")}"`);
  }
}
for (const key of CATEGORY_KEYS) {
  const name = CATEGORIES[key].name;
  const count = [...shelfCats.values()].filter((names) => names.includes(name)).length;
  if (count < 5) fail("index.html", `shelf category "${name}" has ${count} card(s), needs at least 5`);
}
notes.push(`homepage shelf: ${shelfCards.length} cards, at least five per category`);

const ogTitles = new Map();
const ogImages = new Map();
const listedOn = new Map();
const localFile = (url) => join(ROOT, url.replace("https://mindgenieai.xyz/", ""));

function social(rel, html) {
  const title = (html.match(/<meta property="og:title" content="([^"]*)"/) || [])[1];
  const image = (html.match(/<meta property="og:image" content="([^"]*)"/) || [])[1];
  const twitter = (html.match(/<meta name="twitter:image" content="([^"]*)"/) || [])[1];
  if (!title) fail(rel, "no og:title");
  else {
    if (ogTitles.has(title)) fail(rel, `og:title duplicates ${ogTitles.get(title)}`);
    else ogTitles.set(title, rel);
  }
  if (!image) fail(rel, "no og:image");
  else {
    if (!image.startsWith("https://mindgenieai.xyz/")) fail(rel, `og:image is not absolute: ${image}`);
    else {
      const file = localFile(image);
      if (!existsSync(file)) fail(rel, `og:image points at a missing file: ${image}`);
      if (ogImages.has(image)) fail(rel, `og:image duplicates ${ogImages.get(image)}`);
      else ogImages.set(image, rel);
    }
    if (twitter !== image) fail(rel, "twitter:image differs from og:image");
  }
}

for (const key of CATEGORY_ORDER) {
  const cat = CATEGORIES[key];
  const rel = `games/${cat.slug}/index.html`;
  const file = join(ROOT, rel);
  if (!existsSync(file)) {
    fail(rel, "category page missing (run node tools/build/build-pages.mjs)");
    continue;
  }
  const html = await readFile(file, "utf8");
  const expected = GAMES.filter((game) => game.cats.includes(key));

  /* The h1 carries localization attributes, so compare its text only. */
  const heading = html.match(/<h1[^>]*>([^<]*)<\/h1>/);
  if (!heading || heading[1] !== cat.name) fail(rel, `h1 is not "${cat.name}"`);
  if (!html.includes('href="/games/games.css"')) fail(rel, "does not load games.css");
  if (!html.includes('href="/games/ribbon.css"')) fail(rel, "does not load ribbon.css");
  if (!html.includes('href="/games/"')) fail(rel, "does not link back to the hub");
  if (!html.includes(`<link rel="canonical" href="https://mindgenieai.xyz/games/${cat.slug}/">`)) {
    fail(rel, "canonical is not the clean category URL");
  }
  for (const other of CATEGORY_ORDER) {
    if (other === key) continue;
    if (!html.includes(`href="/games/${CATEGORIES[other].slug}/"`)) fail(rel, `does not cross-link /games/${CATEGORIES[other].slug}/`);
  }
  for (const game of expected) {
    if (!html.includes(`href="/games/${game.slug}.html"`)) fail(rel, `is missing ${game.slug}`);
    listedOn.set(game.slug, (listedOn.get(game.slug) || 0) + 1);
  }
  social(rel, html);
}

for (const game of GAMES) {
  const rel = `games/${game.slug}.html`;
  const html = await readFile(join(ROOT, rel), "utf8");

  const starts = (html.match(/mg-related:start/g) || []).length;
  if (starts !== 1) fail(rel, `expected exactly one generated related block, found ${starts}`);
  const from = html.indexOf("mg-related:start");
  const to = html.indexOf("mg-related:end");
  if (from !== -1 && to > from) {
    const block = html.slice(from, to);
    const links = [...block.matchAll(/href="\/games\/([a-z0-9-]+)\.html"/g)].map((match) => match[1]);
    if (links.length < 3) fail(rel, `related block links ${links.length} games, expected at least 3`);
    if (links.includes(game.slug)) fail(rel, "related block links to the page itself");
    if (!block.includes(`/games/${CATEGORIES[game.cats[0]].slug}/`)) fail(rel, "related block does not link its category page");
  }
  if (!listedOn.has(game.slug)) fail(rel, "appears on no category page (orphan)");
  social(rel, html);
}

const hubHtml = await readFile(hubPath, "utf8");
const hubRows = (hubHtml.match(/hub-catlinks:start/g) || []).length;
if (hubRows !== 1) fail("games/index.html", `expected exactly one category link row, found ${hubRows}`);
for (const key of CATEGORY_ORDER) {
  if (!hubHtml.includes(`href="/games/${CATEGORIES[key].slug}/"`)) {
    fail("games/index.html", `hub does not link the ${CATEGORIES[key].name} category page`);
  }
}
social("games/index.html", hubHtml);
notes.push(`${ogImages.size} social images referenced`);

/* ── Localized social cards ────────────────────────────────────────────────
   A shared ?lang= link should not carry an English picture. Every language in
   /langs.js other than English has its own 1200x630 card in og/lang/, rendered
   by tools/build/make-og.mjs --langs, and both localizers point the share at
   it. English keeps og-image.jpg, and the game and category cards in games/og/
   are untouched. */
const langsSource = await readFile(join(ROOT, "langs.js"), "utf8");
const langCodes = [...langsSource.matchAll(/\{\s*code:\s*'([a-z]{2})'/g)].map((match) => match[1]);
if (langCodes.length < 17) fail("langs.js", `only ${langCodes.length} languages found, expected 18 with English`);

/* Dimensions from the JPEG's start-of-frame marker: cheaper than decoding and
   enough to prove the card really rendered at 1200x630. */
function jpegSize(buffer) {
  if (buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;
  for (let i = 2; i + 9 < buffer.length; ) {
    if (buffer[i] !== 0xff) { i++; continue; }
    const marker = buffer[i + 1];
    const length = buffer.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { width: buffer.readUInt16BE(i + 7), height: buffer.readUInt16BE(i + 5) };
    }
    if (length < 2) break;
    i += 2 + length;
  }
  return null;
}

let langCards = 0;
for (const code of langCodes) {
  if (code === "en") continue;
  const rel = `games/og/lang/${code}.jpg`;
  const file = join(ROOT, rel);
  if (!existsSync(file)) {
    fail(rel, `no localized social card for ?lang=${code} (node tools/build/make-og.mjs --langs)`);
    continue;
  }
  const bytes = await readFile(file);
  const size = jpegSize(bytes);
  if (!size) fail(rel, "is not a JPEG");
  else if (size.width !== 1200 || size.height !== 630) fail(rel, `is ${size.width}x${size.height}, expected 1200x630`);
  if (bytes.length < 20000) fail(rel, `is only ${bytes.length} bytes, so the render probably failed`);
  langCards++;
}
for (const rel of ["games/i18n.js", "index.html"]) {
  const source = await readFile(join(ROOT, rel), "utf8");
  if (!source.includes("games/og/lang/")) fail(rel, "no longer points ?lang= shares at the localized games/og/lang/ card");
}
if (!existsSync(join(ROOT, "og-image.jpg"))) fail("og-image.jpg", "the English fallback card is missing");
notes.push(`${langCards} localized social card(s) for ${langCodes.length} language(s), English fallback intact`);

/* Every page needs the full social set, not just the games: a share of a guide
   or a legal page must render a card and a description too. Redirect aliases
   and the search-console verification file are not pages and are skipped. */
let socialPages = 0;
let redirectStubs = 0;
for (const file of htmlFiles) {
  const html = await readFile(file, "utf8");
  const rel = relative(ROOT, file).replace(/\\/g, "/");
  if (rel.startsWith("tools/")) continue;
  if (!/<html[\s>]/i.test(html) || /http-equiv="?refresh|location\.replace\(/.test(html)) {
    redirectStubs++;
    continue;
  }
  for (const [needle, label] of [
    ['property="og:title"', "og:title"],
    ['property="og:description"', "og:description"],
    ['property="og:image"', "og:image"],
    ['property="og:locale"', "og:locale"],
    ['name="twitter:card"', "twitter:card"],
    ['name="twitter:title"', "twitter:title"],
    ['name="twitter:description"', "twitter:description"],
    ['name="twitter:image"', "twitter:image"]
  ]) {
    if (!html.includes(needle)) fail(rel, `missing ${label}`);
  }
  socialPages++;
}
notes.push(`social metadata complete on ${socialPages} page(s)`);

/* ── Pageviews: every page is counted ─────────────────────────────────────
   tools/build/build-pages.mjs and build-locales.mjs give the tag to the pages
   they generate, but the blog, the guides, the legal pages and the character
   pages are written by hand: nothing else stops a new one shipping untracked,
   and a page without the tag counts nothing while looking perfectly fine.

   The attributes are compared one by one rather than as a string. build-locales
   serialises the dumped DOM, which writes the boolean attribute as async="",
   and that is the same tag: only the endpoint and the loader matter. */
const GOATCOUNTER_ENDPOINT = "https://mindgenie.goatcounter.com/count";
const GOATCOUNTER_SRC = "//gc.zgo.at/count.js";
let countedPages = 0;
for (const file of htmlFiles) {
  const rel = relative(ROOT, file).replace(/\\/g, "/");
  if (rel.startsWith("tools/")) continue;
  const html = await readFile(file, "utf8");
  /* Same definition of a page as the social block above: the search-console
     token has no <html> at all, and a meta-refresh alias only forwards. */
  if (!/<html[\s>]/i.test(html) || /http-equiv="?refresh|location\.replace\(/.test(html)) continue;
  const tags = [...html.matchAll(/<script\b[^>]*data-goatcounter[^>]*>/gi)].map((match) => match[0]);
  const endpoint = attr(tags[0] || "", "data-goatcounter");
  const src = attr(tags[0] || "", "src");
  if (!tags.length) {
    fail(rel, "missing the GoatCounter tag: this page counts nothing");
    continue;
  }
  if (tags.length > 1) {
    fail(rel, `has ${tags.length} GoatCounter tags; one page sends one pageview`);
    continue;
  }
  if (endpoint !== GOATCOUNTER_ENDPOINT) {
    fail(rel, `data-goatcounter is "${endpoint}", expected "${GOATCOUNTER_ENDPOINT}"`);
    continue;
  }
  if (!/\basync\b/i.test(tags[0])) fail(rel, "the GoatCounter tag is missing async");
  if (src !== GOATCOUNTER_SRC) fail(rel, `the GoatCounter tag loads "${src}", expected "${GOATCOUNTER_SRC}"`);
  if (!html.slice(0, html.indexOf("</head>")).includes(tags[0])) {
    fail(rel, "the GoatCounter tag is outside <head>");
    continue;
  }
  countedPages++;
}
notes.push(`GoatCounter tag on ${countedPages} page(s)`);

/* ── The English-only note ────────────────────────────────────────────────
   The guides, the blog, the character pages, the English landing pages and the
   legal pages are written in English only. A visitor who picked German on the
   homepage and then opens one of them from search meets English with no
   warning, so each of those pages loads /en-note.js with data-en-note, and the
   file writes the sentence in the visitor's language.

   Nothing else on such a page looks wrong when the tag is forgotten, so it is
   checked here. The tag has to be:
     - present, exactly once;
     - carrying data-en-note (without it the file only defines the sentences);
     - naming a ?v= version, because the file changes and a returning visitor
       would otherwise keep the cached copy;
     - after the </h1>, because the synchronous script writes the note under the
       heading and there is no heading to find before it.
   The version is the same on every page: one page left on an older ?v= serves
   stale JavaScript that may no longer match the others.

   Pages that carry no note on purpose: the homepage (it prints the sentences
   itself from its own dictionary), the arcade pages under /games/ and the
   static localized copies under /<lang>/, which are translated, the 404 page
   and the redirect aliases. */
const localizableDirs = LANG_CODES.filter((code) => code !== "en");
const localizedDir = new RegExp(`^(${localizableDirs.join("|")})/`);
const noteVersions = new Set();
let notePages = 0;
for (const file of htmlFiles) {
  const rel = relative(ROOT, file).replace(/\\/g, "/");
  if (rel.startsWith("tools/")) continue;
  const html = await readFile(file, "utf8");
  if (!/<html[\s>]/i.test(html) || /http-equiv="?refresh|location\.replace\(/.test(html)) continue;
  if (rel === "index.html" || rel === "404.html" || rel.startsWith("games/") || localizedDir.test(rel)) continue;

  const tags = [...html.matchAll(/<script\b[^>]*>/gi)]
    .map((match) => match[0])
    .filter((tag) => attr(tag, "src").startsWith("/en-note.js"));
  if (!tags.length) {
    fail(rel, "no en-note.js tag, so a visitor in another language is not told the page is in English");
    continue;
  }
  if (tags.length > 1) {
    fail(rel, `has ${tags.length} en-note.js tags; one page loads the file once`);
    continue;
  }
  const tag = tags[0];
  const src = attr(tag, "src");
  if (!/\bdata-en-note\b/i.test(tag)) {
    fail(rel, "loads en-note.js without data-en-note, so it writes no note");
    continue;
  }
  const version = (src.match(/^\/en-note\.js\?v=(\d+)$/) || [])[1];
  if (!version) {
    fail(rel, `the note tag loads "${src}", expected /en-note.js?v=<number> so browsers do not keep an old copy`);
    continue;
  }
  noteVersions.add(version);
  if (!/<h1[\s>]/i.test(html)) {
    fail(rel, "has no h1, so the note has no heading to sit under");
    continue;
  }
  if (html.indexOf(tag) < html.search(/<\/h1>/i)) {
    fail(rel, "loads the note before its </h1>, so the heading is not there yet");
    continue;
  }
  notePages++;
}
if (noteVersions.size > 1) {
  fail("en-note.js", `the note tag is pinned to ${[...noteVersions].map((v) => `?v=${v}`).join(" and ")}; every page must name the same version`);
}
notes.push(`English-only note tag on ${notePages} page(s), all on ?v=${[...noteVersions][0] || "?"}`);

/* ── Publisher review: robots.txt, canonicals and the legal pages ─────────
   Google's publisher review reads the site the way a newcomer does. It looks
   for one crawlable address per page, a robots.txt that lets the crawl in and
   names the sitemap, and the legal set — privacy policy, cookie policy, terms,
   contact and about — reachable from every page. A missing one of those does
   not look like a broken page, so each is checked here rather than noticed at
   review time. Static hosting has no server to redirect, so the check also
   insists that the legal links point at a file that exists. */
const robotsPath = join(ROOT, "robots.txt");
if (!existsSync(robotsPath)) {
  fail("robots.txt", "is missing, so a crawler has no rule and no sitemap address");
} else {
  const robots = await readFile(robotsPath, "utf8");
  if (!/^User-agent:\s*\*/m.test(robots)) fail("robots.txt", "has no \"User-agent: *\" block, so the rule below it applies to no crawler");
  if (/^Disallow:\s*\/?\s*$/m.test(robots)) fail("robots.txt", "disallows the whole site with \"Disallow: /\"");
  if (!/^Sitemap:\s*https:\/\/mindgenieai\.xyz\/sitemap\.xml\s*$/m.test(robots)) {
    fail("robots.txt", "has no absolute \"Sitemap: https://mindgenieai.xyz/sitemap.xml\" line");
  }
  notes.push("robots.txt allows the crawl and names the sitemap");
}

const LEGAL_PAGES = ["about.html", "contact.html", "privacy-policy.html", "cookie-policy.html", "terms.html"];
let canonicalPages = 0;
let legalLinkedPages = 0;
for (const file of htmlFiles) {
  const rel = relative(ROOT, file).replace(/\\/g, "/");
  if (rel.startsWith("tools/")) continue;
  const html = await readFile(file, "utf8");
  if (!/<html[\s>]/i.test(html) || /http-equiv="?refresh|location\.replace\(/.test(html)) continue;

  /* One canonical, absolute, on the site's own host: a relative canonical or
     two of them leave the crawler to guess which address is the page. */
  const canonicals = [...html.matchAll(/<link rel="canonical" href="([^"]*)"/g)].map((match) => match[1]);
  if (!canonicals.length) fail(rel, "has no canonical link, so a crawler picks the address itself");
  else if (canonicals.length > 1) fail(rel, `has ${canonicals.length} canonical links; one page has one address`);
  else if (!/^https:\/\/mindgenieai\.xyz\//.test(canonicals[0])) {
    fail(rel, `canonical is "${canonicals[0]}", expected the absolute https://mindgenieai.xyz/ address`);
  } else canonicalPages++;

  /* The legal set in the footer of every page: this is the line the publisher
     review follows, and a hand-written page is where one drops out. */
  const hrefs = [...html.matchAll(/href="([^"]+)"/gi)].map((match) => match[1].replace(/^https:\/\/mindgenieai\.xyz/, "").split(/[?#]/)[0]);
  const missing = LEGAL_PAGES.filter((name) => !hrefs.includes(`/${name}`) && !hrefs.includes(name));
  if (missing.length) fail(rel, `footer is missing a link to ${missing.join(", ")}`);
  else legalLinkedPages++;
}
notes.push(`${canonicalPages} page(s) carry one absolute canonical; ${legalLinkedPages} page(s) link all five legal pages`);

/* ── Static localized routes ───────────────────────────────────────────────
   /de/games/ and /ja/games/sudoku/ are real files built by
   tools/build/build-locales.mjs, not redirects: each one names its language,
   canonicalises to itself, carries the full hreflang set and says something the
   English page does not. The English page has to name the same set back, or the
   annotations are not reciprocal and search engines ignore them. */
const STATIC_ROUTES = ["/games/", ...CATEGORY_ORDER.map((key) => `/games/${CATEGORIES[key].slug}/`)];
const localizable = langCodes.filter((code) => code !== "en");
let staticPages = 0;
for (const code of localizable) {
  for (const route of STATIC_ROUTES) {
    const rel = `${code}${route}index.html`;
    const file = join(ROOT, rel);
    if (!existsSync(file)) {
      fail(rel, "missing static localized page (node tools/build/build-locales.mjs)");
      continue;
    }
    const html = await readFile(file, "utf8");
    const tag = (html.match(/<html[^>]*>/) || [])[0] || "";
    if (!tag.includes(`lang="${code}"`)) fail(rel, `does not declare lang="${code}"`);
    if (!tag.includes('data-mg-static="1"')) fail(rel, "lacks data-mg-static, so the runtime cannot pin its language");

    const url = `https://mindgenieai.xyz/${code}${route}`;
    const canonical = (html.match(/<link rel="canonical" href="([^"]+)"/) || [])[1] || "";
    if (canonical !== url) fail(rel, `canonical is ${canonical || "missing"}, expected ${url}`);
    const ogUrl = (html.match(/<meta property="og:url" content="([^"]+)"/) || [])[1] || "";
    if (ogUrl !== canonical) fail(rel, "og:url does not match the canonical URL");
    if (/http-equiv="?refresh/i.test(html)) fail(rel, "is a redirect page rather than a localized page");

    const alts = [...html.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)">/g)];
    const targets = ["en", ...localizable];
    for (const target of targets) {
      const expected = target === "en" ? `https://mindgenieai.xyz${route}` : `https://mindgenieai.xyz/${target}${route}`;
      const found = alts.find((match) => match[1] === target);
      if (!found) fail(rel, `missing hreflang="${target}"`);
      else if (found[2] !== expected) fail(rel, `hreflang ${target} is ${found[2]}, expected ${expected}`);
    }
    const xDefault = alts.find((match) => match[1] === "x-default");
    if (!xDefault || xDefault[2] !== `https://mindgenieai.xyz${route}`) fail(rel, "x-default does not point at the English page");
    if (!/property="og:locale" content="[a-z]{2}_[A-Z]{2}"/.test(html)) fail(rel, "has no localized og:locale");

    /* A copy that says exactly what the English page says is a duplicate. */
    const enRel = `${route}index.html`;
    const enHtml = await readFile(join(ROOT, enRel), "utf8");
    const enTitle = (enHtml.match(/<title>([^<]*)/) || [])[1] || "";
    const title = (html.match(/<title>([^<]*)/) || [])[1] || "";
    if (title === enTitle) fail(rel, `title is still the English one (${title})`);
    staticPages++;
  }
}

for (const route of STATIC_ROUTES) {
  const rel = `${route}index.html`;
  const html = await readFile(join(ROOT, rel), "utf8");
  for (const code of localizable) {
    if (!html.includes(`hreflang="${code}" href="https://mindgenieai.xyz/${code}${route}"`)) {
      fail(rel, `does not point hreflang="${code}" at the static localized page`);
    }
  }
}
notes.push(`${staticPages} static localized page(s) over ${localizable.length} language(s) and ${STATIC_ROUTES.length} route(s)`);

/* ── Storage keys ────────────────────────────────────────────────────────── */
const storageKeys = new Map();
for (const file of htmlFiles) {
  const html = await readFile(file, "utf8");
  const rel = relative(ROOT, file).replace(/\\/g, "/");
  const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)]
    .map((match) => match[1]).join("\n");
  for (const match of scripts.matchAll(/"(mg-[a-z0-9-]+)"/g)) {
    const key = match[1];
    if (!storageKeys.has(key)) storageKeys.set(key, new Set());
    storageKeys.get(key).add(rel);
  }
}
for (const [key, users] of storageKeys) {
  if (!/^mg-[a-z0-9-]+$/.test(key)) fail("storage", `key "${key}" is not kebab-case`);
  if (users.size > 3) notes.push(`key ${key} is used by ${users.size} pages`);
}
notes.push(`${storageKeys.size} localStorage keys declared`);

/* ── Sitemap ─────────────────────────────────────────────────────────────── */
const sitemap = await readFile(join(ROOT, "sitemap.xml"), "utf8");
const sitemapUrls = new Set([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1].trim()));

/* Every sitemap entry must point at something that exists. */
for (const url of sitemapUrls) {
  const path = url.replace(/^https:\/\/mindgenieai\.xyz\//, "").split("?")[0].split("#")[0];
  const target = path === "" || path.endsWith("/") ? join(ROOT, path, "index.html") : join(ROOT, path);
  if (!existsSync(target)) fail("sitemap.xml", `entry points at a missing file: ${url}`);
}

/* ── Redirect aliases and retired paths ─────────────────────────────────── */
/* Every alias in _redirects needs a real source and target, must stay out of
   the sitemap, and must have a noindex meta-refresh fallback for GitHub Pages
   (which ignores underscore-prefixed files). Internal links must use the
   canonical address so a click never takes an extra redirect hop. */
const redirects = [];
for (const line of (await readFile(join(ROOT, "_redirects"), "utf8")).split(/\r?\n/)) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#")) continue;
  const [from, to, status] = trimmed.split(/\s+/);
  if (!from || !to || !status) {
    fail("_redirects", `malformed rule: ${trimmed}`);
    continue;
  }
  if (status !== "301" && status !== "302") fail("_redirects", `rule for ${from} uses status ${status}`);
  const source = from.replace(/^\//, "");
  const target = to.startsWith("https://mindgenieai.xyz/")
    ? to.slice("https://mindgenieai.xyz/".length)
    : to.replace(/^\//, "");
  if (!existsSync(join(ROOT, source))) fail("_redirects", `source page is missing: ${from}`);
  if (!existsSync(join(ROOT, target))) fail("_redirects", `target page is missing: ${to}`);
  if (sitemapUrls.has(`https://mindgenieai.xyz${from}`)) fail("sitemap.xml", `lists the redirect alias ${from}`);
  redirects.push({ from, to });
}

const aliases = new Set(redirects.map((rule) => rule.from));
for (const file of htmlFiles) {
  const rel = relative(ROOT, file).replace(/\\/g, "/");
  const html = await readFile(file, "utf8");
  const refresh = html.match(/http-equiv="refresh" content="0; url=([^"]+)"/i);
  if (refresh && !aliases.has(`/${rel}`)) {
    fail(rel, "meta-refresh alias has no rule in _redirects");
  }
  if (refresh) {
    if (!/name="robots" content="noindex, follow"/.test(html)) fail(rel, "alias is not noindex");
    if (!/<link rel="canonical"/.test(html)) fail(rel, "alias has no canonical target");
  }
  for (const match of html.matchAll(/(?:href|src)\s*=\s*"([^"]+)"/gi)) {
    const clean = match[1].split("?")[0].split("#")[0];
    if (aliases.has(clean)) fail(rel, `links to the redirect alias ${clean}`);
  }
}

/* The retired /blog/ directory must stay a 404; its duplicate articles are
   aliases, not a second index. */
if (existsSync(join(ROOT, "blog/index.html"))) {
  fail("blog/index.html", "the /blog/ directory must stay 404; duplicate guides are aliases");
}
if (redirects.length) notes.push(`${redirects.length} redirect aliases: noindex, out of the sitemap, never linked internally`);

/* ── hreflang: every key page offers all 18 languages ──────────────────── */
/* The site keeps one canonical URL per page and selects a language through
   ?lang=, so the alternates are query variants of that canonical. */
const hreflangPages = [
  "index.html",
  "games/index.html",
  ...CATEGORY_ORDER.map((key) => `games/${CATEGORIES[key].slug}/index.html`),
  ...GAMES.map((game) => `games/${game.slug}.html`)
];
for (const page of hreflangPages) {
  const html = await readFile(join(ROOT, page), "utf8");
  const canonical = (html.match(/<link rel="canonical" href="([^"]+)">/) || [])[1];
  if (!canonical) {
    fail(page, "missing canonical for hreflang");
    continue;
  }
  const links = [...html.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)">/g)];
  const codes = links.map((match) => match[1]);
  /* index.html is the one key page with no static localized copy: /de/ is a
     404, and /?lang=de serves the English document with a canonical of /. An
     alternate that canonicalises away is not a translation, so the homepage
     names English plus x-default only. */
  const expected = page === "index.html" ? ["en", "x-default"] : [...LANG_CODES, "x-default"];
  for (const code of expected) {
    if (!codes.includes(code)) fail(page, `missing hreflang="${code}"`);
  }
  if (page === "index.html") {
    for (const [, code, href] of links) {
      if (/[?&]lang=/.test(href)) fail(page, `hreflang ${code} points at a ?lang= view that canonicalises to /`);
    }
  }
  const xDefault = (links.find((match) => match[1] === "x-default") || [])[2];
  if (xDefault !== canonical) fail(page, "x-default does not match the canonical URL");
  for (const [, code, href] of links) {
    if (!href.startsWith("https://mindgenieai.xyz/")) fail(page, `hreflang ${code} is not absolute`);
    /* A route with a static localized copy names its path; everything else
       selects the language with ?lang=. */
    const selects = new RegExp(`[?&]lang=${code}$`).test(href)
      || new RegExp(`^https://mindgenieai\\.xyz/${code}/`).test(href)
      /* English is the unprefixed URL, so its alternate is the page itself. */
      || (code === "en" && !/[?&]lang=/.test(href));
    if (code !== "x-default" && !selects) {
      fail(page, `hreflang ${code} does not select that language`);
    }
  }
  if (!/property="og:locale"/.test(html)) fail(page, "missing og:locale");
}
if (!problems.length) notes.push(`${hreflangPages.length - 1} pages carry 18 hreflang alternates plus x-default; index.html carries en plus x-default`);

/* The arcade is the part that must never drop out of the sitemap. */
for (const file of htmlFiles) {
  const rel = relative(ROOT, file).replace(/\\/g, "/");
  if (!rel.startsWith("games/")) continue;
  if (rel === "games/index.html") {
    if (!sitemapUrls.has("https://mindgenieai.xyz/games/")) fail("sitemap.xml", "missing the hub: /games/");
    continue;
  }
  /* Directory pages are published at the clean URL, without index.html. */
  const url = `https://mindgenieai.xyz/${rel.endsWith("/index.html") ? rel.slice(0, -"index.html".length) : rel}`;
  if (!sitemapUrls.has(url)) fail("sitemap.xml", `missing game page ${url}`);
}

const unlisted = htmlFiles.filter((file) => {
  const rel = relative(ROOT, file).replace(/\\/g, "/");
  if (rel.startsWith("tools/")) return false;
  const clean = rel === "index.html" ? "" : rel.endsWith("/index.html") ? rel.slice(0, -"index.html".length) : rel;
  return !sitemapUrls.has(`https://mindgenieai.xyz/${clean}`);
});
if (unlisted.length) notes.push(`${unlisted.length} pages are intentionally absent from the sitemap (aliases, 404, verification files)`);

/* ── Content: thin pages, duplicates, sitemap integrity ──────────────────── */
/* check-content.mjs owns these checks and also runs standalone
   (node tools/qa/check-content.mjs --report). Folding them in here means the
   committed CI step covers them, so a 145-word page cannot ship again. */
const content = await contentChecks();
for (const note of content.notes) notes.push(note);
for (const problem of content.problems) problems.push(problem);

/* ── Report ──────────────────────────────────────────────────────────────── */
const summary = [
  `${htmlFiles.length} HTML pages`,
  `${files.length} files`,
  `${sitemapUrls.size} sitemap URLs`,
  `${cards.length} hub cards`,
  `${pills.length} filter pills`,
  `${CATEGORY_ORDER.length} category pages`
].join(" · ");

for (const note of notes) console.log(`note: ${note}`);
for (const problem of problems) console.log(`FAIL: ${problem}`);
console.log(`\n${summary}`);
console.log(`problems: ${problems.length}`);
process.exit(problems.length ? 1 : 0);
