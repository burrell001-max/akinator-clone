#!/usr/bin/env node
/* Content QA for mindgenieai.xyz: thin pages, duplicates and sitemap drift.

     node tools/qa/check-content.mjs            # exits 1 on any problem
     node tools/qa/check-content.mjs --report   # also list the shortest pages

   Why this exists: the audit that cleared this site for review found one page
   with 145 visible words and no prose at all, and no existing check noticed.
   check-site.mjs proves the links and markup are wired; this file proves each
   page actually says something, that two pages are not the same page, and
   that sitemap.xml lists real, canonical, non-duplicate URLs.

   The same checks are folded into check-site.mjs (contentChecks), so the
   committed CI step runs them without a second command.

   Word counts use readable prose only: scripts, styles, navigation, the
   footer and the generated "more in this category" block are removed first,
   so a page cannot look substantial because of its chrome.
*/

import { readFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { extname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT } from "./lib.mjs";
import { CATEGORIES, GAMES } from "../content/games-data.mjs";

/* Floors. A page under the soft floor is listed for review; under the hard
   floor it fails. 404.html is the one page allowed to be short: it explains a
   dead end, so it has nothing to be long about. */
const HARD_FLOOR = 200;
const SOFT_FLOOR = 300;
const SHORT_OK = new Map([["404.html", 70]]);

/* A game page and the category page that lists it are allowed to carry the
   same name: /games/sudoku.html is the board, /games/sudoku/ is the shelf of
   boards. They are different pages with different jobs, not a copy. */
const shelfGames = new Map();
for (const key of Object.keys(CATEGORIES)) {
  const shelf = `games/${CATEGORIES[key].slug}/index.html`;
  shelfGames.set(shelf, new Set(GAMES.filter((entry) => entry.cats.includes(key)).map((entry) => `games/${entry.slug}.html`)));
}
const isBoardAndShelf = (a, b) =>
  (shelfGames.get(a) || new Set()).has(b) || (shelfGames.get(b) || new Set()).has(a);

async function walk(dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) await walk(full, out);
    else out.push(full);
  }
  return out;
}

/* Remove everything between an opening and a closing marker, repeatedly. */
function cutBetween(text, open, close) {
  let out = "";
  let i = 0;
  for (;;) {
    const a = text.indexOf(open, i);
    if (a === -1) {
      out += text.slice(i);
      break;
    }
    out += text.slice(i, a);
    const b = text.indexOf(close, a + open.length);
    if (b === -1) break;
    i = b + close.length;
  }
  return out;
}

function stripTags(text) {
  let out = "";
  let i = 0;
  for (;;) {
    const lt = text.indexOf("<", i);
    if (lt === -1) {
      out += text.slice(i);
      break;
    }
    out += text.slice(i, lt) + " ";
    const gt = text.indexOf(">", lt);
    if (gt === -1) break;
    i = gt + 1;
  }
  return out.replace(/&[a-z]+;|&#\d+;/g, " ").replace(/\s+/g, " ").trim();
}

/* Git history is the only record of when a file actually changed. A shallow
   clone has one commit, so asking it about a page would return the wrong date
   for every page, and a wrong date is worse than no date: locally the check
   reports that history is unavailable and leaves the page-printed date and the
   format checks to do the work, while in CI it fails, because the workflow
   checks out with fetch-depth: 0 and a shallow clone there means the date
   guard has silently stopped running.

   Dates are compared in UTC. git records the committer's own offset, and an
   earlier batch of <lastmod> values used local dates while a later batch used
   UTC, which is how one field ended up with two conventions. */
function gitProbe(root) {
  const run = (args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  try {
    run(["rev-parse", "--is-inside-work-tree"]);
  } catch {
    return { available: false, why: "no git repository in this checkout" };
  }
  try {
    if (run(["rev-parse", "--is-shallow-repository"]) === "true") {
      return { available: false, why: "shallow clone, so commit dates are not per-file" };
    }
  } catch {
    /* older git without the flag: fall through and try */
  }
  return {
    available: true,
    lastCommit(rel) {
      try {
        const iso = execFileSync("git", ["log", "-1", "--format=%cI", "--", rel], {
          cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"]
        }).trim();
        return iso ? new Date(iso).toISOString().slice(0, 10) : "";
      } catch {
        return "";
      }
    }
  };
}

function proseOf(html) {
  let body = html;
  body = cutBetween(body, "<script", "</script>");
  body = cutBetween(body, "<style", "</style>");
  body = cutBetween(body, "<footer", "</footer>");
  body = cutBetween(body, "<nav", "</nav>");
  body = cutBetween(body, "<header", "</header>");
  body = cutBetween(body, "<select", "</select>");
  body = cutBetween(body, "<!-- mg-related:start", "<!-- mg-related:end -->");
  const main = body.indexOf("<main");
  if (main !== -1) {
    const open = body.indexOf(">", main);
    const close = body.indexOf("</main>", open);
    if (open !== -1 && close !== -1) body = body.slice(open + 1, close);
  }
  return stripTags(body);
}

/* CJK prose has no spaces, so a full Japanese page measured sixty "words" and
   the thin-page floor rejected it. Each Han, kana or Hangul character counts as
   one word, which is the conventional way to compare the two writing systems. */
const CJK_CLASS = "[\\u3040-\\u30ff\\u3400-\\u4dbf\\u4e00-\\u9fff\\uf900-\\ufaff\\uac00-\\ud7af]";
const CJK = new RegExp(CJK_CLASS, "g");
const CJK_ONLY = new RegExp("^" + CJK_CLASS + "+$");
const wordsIn = (text) => {
  const cjk = (text.match(CJK) || []).length;
  const latin = text.split(/\s+/).filter((word) => word.length > 1 && !CJK_ONLY.test(word)).length;
  return new Array(cjk + latin);
};
const sentencesIn = (text) =>
  text
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim())
    .filter((sentence) => sentence.split(" ").length >= 8);

/* Returns { problems, notes, pages, entries, aliases, skipped, shortest }.
   Nothing is printed and nothing exits, so check-site.mjs can fold the same
   results into its own report. */
export async function contentChecks(root = ROOT) {
  const problems = [];
  const notes = [];
  const fail = (file, message) => problems.push(`${file}: ${message}`);

  const files = await walk(root);
  const htmlFiles = files.filter((file) => extname(file) === ".html");

  const pages = [];
  const aliases = new Set();
  const skipped = [];

  for (const file of htmlFiles) {
    const rel = relative(root, file).split("\\").join("/");
    const html = await readFile(file, "utf8");

    /* Three kinds of file are not pages and are excluded by name, not by luck:
       the Search Console token and the OG-card render template have no body at
       all, and a meta-refresh alias is a redirect rather than content. */
    if (rel.startsWith("tools/") || rel.includes("googled") || !html.includes("<body")) {
      skipped.push(rel);
      continue;
    }
    if (html.includes('http-equiv="refresh"')) {
      aliases.add(rel);
      continue;
    }

    const prose = proseOf(html);
    const title = ((html.match(/<title>([^<]*)<\/title>/) || [])[1] || "").trim();
    const h1 = ((html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/) || [])[1] || "").replace(/<[^>]*>/g, "").trim();
    pages.push({
      rel,
      words: wordsIn(prose).length,
      title,
      h1,
      paragraphs: html.split("<p").length - 1,
      sentences: sentencesIn(prose)
    });
  }

  /* ── Thin pages ────────────────────────────────────────────────────────── */
  for (const page of pages) {
    const floor = SHORT_OK.get(page.rel);
    if (floor !== undefined) {
      if (page.words < floor) fail(page.rel, `only ${page.words} words of prose, expected at least ${floor}`);
      continue;
    }
    if (page.words < HARD_FLOOR) {
      fail(page.rel, `thin page: ${page.words} words of prose, the floor is ${HARD_FLOOR}`);
    } else if (page.words < SOFT_FLOOR) {
      notes.push(`short page for review: ${page.rel} (${page.words} words)`);
    }
    if (page.paragraphs < 2) fail(page.rel, `has ${page.paragraphs} <p> element(s); a page needs prose, not just controls`);
  }

  /* ── Duplicate pages ───────────────────────────────────────────────────── */
  /* Two pages are "the same page" when most of their substantial sentences are
     identical. A shared one-line call to action is fine; a shared essay is not.

     Catalogue text is excluded from the comparison: every category page prints
     the same game blurbs for the games it cross-lists, so without this filter
     two shelves look like copies of each other while their prose is entirely
     different. A sentence found on three or more pages is generated metadata,
     not a page's own writing. */
  const sentenceOwners = new Map();
  for (const page of pages) {
    for (const sentence of new Set(page.sentences)) {
      if (!sentenceOwners.has(sentence)) sentenceOwners.set(sentence, []);
      sentenceOwners.get(sentence).push(page.rel);
    }
  }
  const ownSentences = (page) =>
    new Set(page.sentences.filter((sentence) => sentenceOwners.get(sentence).length < 3));

  /* Generated localized copies (built by tools/build/build-locales.mjs) are
     translations of an English page that is itself checked here, and two
     category pages in the same language legitimately share the games they
     cross-list, so pairing them says nothing about the writing. */
  const isLocalizedCopy = (rel) => /^[a-z]{2}\//.test(rel);
  const languageOf = (rel) => (rel.match(/^([a-z]{2})\//) || [, "en"])[1];

  for (let i = 0; i < pages.length; i++) {
    for (let j = i + 1; j < pages.length; j++) {
      const a = pages[i];
      const b = pages[j];
      if (isBoardAndShelf(a.rel, b.rel)) continue;
      if (isLocalizedCopy(a.rel) || isLocalizedCopy(b.rel)) continue;
      const setA = ownSentences(a);
      const setB = ownSentences(b);
      if (setA.size < 3 || setB.size < 3) continue;
      let shared = 0;
      for (const sentence of setA) if (setB.has(sentence)) shared++;
      const ratio = shared / Math.min(setA.size, setB.size);
      if (ratio >= 0.5) fail(b.rel, `duplicates ${a.rel}: ${Math.round(ratio * 100)}% of its own sentences are identical`);
    }
  }

  const boilerplate = [...sentenceOwners].filter(([, owners]) => owners.length >= 4);
  if (boilerplate.length) {
    notes.push(`${boilerplate.length} sentence(s) repeat on four or more pages (shared call to action, not a duplicate page)`);
  }

  /* A page whose title and heading are both shared with another page is a copy
     with a new filename, however its sentences were reworded. */
  const byTitle = new Map();
  const byHeading = new Map();
  /* Titles are compared inside one language: "Sudoku · MindGenie AI" is the
     right title in German, English and Spanish alike, while two English pages
     sharing it is still a mistake. */
  for (const page of pages) {
    const scope = languageOf(page.rel);
    if (page.title) {
      const key = `${scope}|${page.title}`;
      if (!byTitle.has(key)) byTitle.set(key, []);
      byTitle.get(key).push(page.rel);
    }
    if (page.h1) {
      const key = `${scope}|${page.h1}`;
      if (!byHeading.has(key)) byHeading.set(key, []);
      byHeading.get(key).push(page.rel);
    }
  }
  for (const [key, owners] of byTitle) {
    if (owners.length > 1 && !isBoardAndShelf(owners[0], owners[1])) {
      fail(owners[1], `shares its <title> with ${owners[0]}: "${key.split("|").slice(1).join("|")}"`);
    }
  }
  for (const [key, owners] of byHeading) {
    if (owners.length > 1 && !isBoardAndShelf(owners[0], owners[1])) {
      fail(owners[1], `shares its <h1> with ${owners[0]}: "${key.split("|").slice(1).join("|")}"`);
    }
  }

  /* ── Sitemap: real, canonical, unique, dated ───────────────────────────── */
  const sitemap = await readFile(join(root, "sitemap.xml"), "utf8");
  const entries = [...sitemap.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((match) => ({
    loc: (match[1].match(/<loc>([^<]+)<\/loc>/) || [])[1] || "",
    lastmod: (match[1].match(/<lastmod>([^<]+)<\/lastmod>/) || [])[1] || ""
  }));

  const seen = new Set();
  const today = new Date().toISOString().slice(0, 10);
  const listed = new Set();

  /* A <lastmod> is only worth having if it can be trusted, so it is checked
     against three things: its own format, the date the page itself prints, and
     the commit that last touched the file. The git half needs history: a
     shallow CI checkout reports nothing, so it is skipped with one note
     instead of failing every page. */
  const git = gitProbe(root);
  const visibleDate = (html) => {
    const dates = [...html.matchAll(/<time[^>]*datetime="(\d{4}-\d{2}-\d{2})"/g)].map((match) => match[1]);
    return dates.length ? dates.sort().at(-1) : "";
  };

  /* A date a page only prints as text ("Published November 7, 2026") cannot be
     compared with the sitemap by anything, so a byline, updated, meta or
     last-updated block that shows one without a <time> is a problem. Prose that
     happens to mention a date is not affected: only those four date blocks are
     read. */
  const unmarkedDate = (html) => {
    const blocks = html.match(/<[a-z]+[^>]*class="[^"]*\b(?:byline|updated|meta|last-updated)\b[^"]*"[^>]*>[\s\S]{0,240}?<\/[a-z]+>/gi) || [];
    const shown = /(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},\s*20\d\d|\b\d{1,2}\s+(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+20\d\d/;
    for (const block of blocks) {
      if (block.includes("<time")) continue;
      const found = block.match(shown);
      if (found) return found[0];
    }
    return "";
  };

  for (const entry of entries) {
    if (!entry.loc) {
      fail("sitemap.xml", "an entry has no <loc>");
      continue;
    }
    if (seen.has(entry.loc)) fail("sitemap.xml", `lists ${entry.loc} more than once`);
    seen.add(entry.loc);

    if (entry.loc.includes("?") || entry.loc.includes("#")) {
      fail("sitemap.xml", `${entry.loc} carries a query string or fragment`);
    }
    if (!entry.loc.startsWith("https://mindgenieai.xyz/")) {
      fail("sitemap.xml", `${entry.loc} is not an absolute https URL on the canonical host`);
    }
    const path = entry.loc.replace("https://mindgenieai.xyz/", "");
    const target = path === "" || path.endsWith("/") ? join(root, path, "index.html") : join(root, path);
    if (!existsSync(target)) {
      fail("sitemap.xml", `${entry.loc} points at a file that does not exist`);
      continue;
    }
    const rel = relative(root, target).split("\\").join("/");
    if (aliases.has(rel)) fail("sitemap.xml", `${entry.loc} is a redirect alias, not a canonical page`);
    if (rel === "404.html") fail("sitemap.xml", "lists 404.html");
    if (!entry.lastmod) {
      fail("sitemap.xml", `${entry.loc} has no <lastmod>`);
    } else if (!/^\d{4}-\d{2}-\d{2}$/.test(entry.lastmod)) {
      fail("sitemap.xml", `${entry.loc} has a malformed <lastmod> "${entry.lastmod}"`);
    } else {
      const bad = new Date(entry.lastmod);
      if (Number.isNaN(bad.getTime())) fail("sitemap.xml", `${entry.loc} has an impossible <lastmod> "${entry.lastmod}"`);
      if (entry.lastmod > today) fail("sitemap.xml", `${entry.loc} has a <lastmod> in the future ("${entry.lastmod}")`);

      const html = await readFile(target, "utf8");
      const printed = visibleDate(html);
      const committed = git.available ? git.lastCommit(rel) : "";

      /* A page that prints its own date carries that date: it is the site's
         public claim about the content, and a house-style change (a footer
         link, an ad tag) must not overrule it. A page with no printed date
         carries the UTC date of the commit that last touched it, so the value
         is derived rather than stamped. tools/build/sync-dates.mjs writes both
         cases; either mismatch below means the sitemap is claiming something
         the file and its history do not support. */
      if (printed) {
        if (printed !== entry.lastmod) {
          fail("sitemap.xml", `${entry.loc} says ${entry.lastmod} but the page prints ${printed} (node tools/build/sync-dates.mjs)`);
        }
        if (committed && printed > committed) {
          fail("sitemap.xml", `${entry.loc} prints ${printed}, later than the last commit that touched ${rel} (${committed})`);
        }
      } else if (committed && entry.lastmod !== committed) {
        fail("sitemap.xml", `${entry.loc} has lastmod ${entry.lastmod}, but the last commit that touched ${rel} is ${committed} (node tools/build/sync-dates.mjs)`);
      }

      /* JSON-LD is the third copy of the date, after the visible byline and the
         sitemap, and it is the one a search result shows. It has to agree with
         the other two or the page states two different publication days. */
      const ld = [...html.matchAll(/"date(Published|Modified)":\s*"(\d{4}-\d{2}-\d{2})"/g)];
      const shown = [...html.matchAll(/<time[^>]*datetime="(\d{4}-\d{2}-\d{2})"/g)].map((match) => match[1]).sort();
      for (const [, kind, value] of ld) {
        if (value > today) fail(rel, `JSON-LD date${kind} is in the future (${value})`);
        if (!shown.length) {
          fail(rel, `has a JSON-LD date${kind} (${value}) but prints no <time> for it, so nothing can be compared`);
          continue;
        }
        const expected = kind === "Published" ? shown[0] : shown[shown.length - 1];
        if (value !== expected) {
          fail(rel, `JSON-LD date${kind} says ${value} but the page prints ${expected}`);
        }
      }
      if (ld.length === 2 && shown.length === 1) {
        const published = ld.find((match) => match[1] === "Published");
        const modified = ld.find((match) => match[1] === "Modified");
        if (published && modified && published[2] !== modified[2]) {
          fail(rel, `JSON-LD publishes ${published[2]} and modifies ${modified[2]} while the page prints one date (${shown[0]})`);
        }
      }

      /* A date a visitor can read must be machine-readable, or nothing can
         compare it with the sitemap and a byline can drift for years. */
      const loose = unmarkedDate(html);
      if (loose) {
        fail(rel, `prints "${loose}" without a <time datetime=\"YYYY-MM-DD\"> wrapper, so the sitemap cannot be checked against it`);
      }
    }
    listed.add(rel);
  }

  /* Every real page belongs in the sitemap; aliases, 404 and tooling do not. */
  for (const page of pages) {
    if (page.rel === "404.html") continue;
    if (!listed.has(page.rel)) fail("sitemap.xml", `the page ${page.rel} is not listed`);
  }
  for (const alias of aliases) {
    if (listed.has(alias)) fail("sitemap.xml", `lists the alias ${alias}`);
  }

  /* The blog index advertises a date for every post it lists, so that date has
     to appear on the post itself: an index is a claim about the page behind it. */
  const blog = await readFile(join(root, "blog.html"), "utf8");
  const listing = /<h3><a href="([^"]+)"[^>]*>[^<]*<\/a><\/h3>\s*<p class="updated">[\s\S]{0,240}?<time[^>]*datetime="(\d{4}-\d{2}-\d{2})"/g;
  let listings = 0;
  for (const [, href, advertised] of blog.matchAll(listing)) {
    const path = href.replace("https://mindgenieai.xyz/", "");
    const file = join(root, path.endsWith("/") ? `${path}index.html` : path);
    if (!existsSync(file)) {
      fail("blog.html", `lists ${path}, which does not exist`);
      continue;
    }
    listings++;
    const own = [...(await readFile(file, "utf8")).matchAll(/<time[^>]*datetime="(\d{4}-\d{2}-\d{2})"/g)].map((match) => match[1]);
    if (!own.includes(advertised)) {
      fail("blog.html", `dates ${path} as ${advertised}, but that page prints ${own.join(", ") || "no date"}`);
    }
  }
  notes.push(`blog index: ${listings} listed post date(s) matched to the page that carries them`);

  if (!git.available) {
    if (process.env.CI) {
      fail("sitemap.xml", `git history is required to verify <lastmod> and this checkout has none (${git.why}); check out with fetch-depth: 0`);
    } else {
      notes.push(`sitemap lastmod vs git: ${git.why}`);
    }
  }

  const shortest = [...pages].sort((a, b) => a.words - b.words).slice(0, 8);
  return { problems, notes, pages, aliases, skipped, entries, shortest };
}

async function main() {
  const report = process.argv.includes("--report");
  const { problems, notes, pages, aliases, skipped, entries, shortest } = await contentChecks();

  if (report) {
    console.log("shortest pages by prose words:");
    for (const page of shortest) console.log(`  ${String(page.words).padStart(5)}  ${page.rel}`);
    const sorted = [...pages].sort((a, b) => a.words - b.words);
    console.log(`\npages: ${pages.length} · aliases skipped: ${aliases.size} · non-pages skipped: ${skipped.length}`);
    console.log(`median prose words: ${sorted[Math.floor(sorted.length / 2)].words}`);
    console.log(`floor: ${HARD_FLOOR} words (fail), ${SOFT_FLOOR} words (review)`);
  }

  for (const note of notes) console.log(`note: ${note}`);
  for (const problem of problems) console.log(`FAIL: ${problem}`);
  console.log(`\n${pages.length} content pages · ${entries.length} sitemap URLs · ${aliases.size} aliases excluded`);
  console.log(`problems: ${problems.length}`);
  process.exit(problems.length ? 1 : 0);
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) await main();
