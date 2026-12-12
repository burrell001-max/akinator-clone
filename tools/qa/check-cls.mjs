#!/usr/bin/env node
/* Layout stability (CLS) guard for the homepage.

     node tools/qa/check-cls.mjs
     node tools/qa/check-cls.mjs --only=/            # one path

   Two halves, because a measured number alone is easy to fake and a static
   rule alone cannot see a 16px jump:

     1. Static contract (no browser, always runs): the boxes whose height the
        webfont swap used to change must keep their reservation — the hero
        subtitle's line box and its metric-matched fallback, the Play button,
        the question text — and no page may ship an <img> without dimensions.

     1b. Ad slot contract: no page carries an ad unit yet, so the guard keeps
        the reservation that makes a future unit safe instead — .ad-slot has a
        min-height in both stylesheets and in the homepage's own style block,
        the static slots in the markup are counted, no page builds or injects a
        slot from script, and no page requests a unit.

     2. Measured CLS in headless Chrome: / and one localized view at 360px and
        / at desktop, with the webfonts allowed and once with them blocked.
        Third-party ad and analytics hosts are blocked so the number describes
        this site's own layout, not whatever an auction returns. The same
        browser then drops a probe .ad-slot into an inner page and a game page
        and measures it, because a reservation that resolves to zero is worth
        nothing.

   The font is the interesting case: index.html loads Google Fonts without
   blocking paint, so the browser paints the fallback, then swaps. That swap
   used to move the stage 15-20px because the subtitle fit on one line in
   Fredoka and two in the fallback. It is fixed twice over: line-height pins
   one row, and the fallback face is scaled to Fredoka's width so both break at
   the same width. Threshold is deliberately tight (0.02, where Google calls
   0.1 "good") so a regression of that size cannot pass.
*/

import { readFile, readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { Chrome, ROOT, serve } from "./lib.mjs";

const LIMIT = 0.02;
const WAIT_AFTER_FONTS = 600;

/* Layout shifts that the user caused (a tap, a scroll) are excluded by the
   observer itself: hadRecentInput entries are not part of CLS. */
const OBSERVER = `
  window.__cls = 0;
  window.__shifts = [];
  window.__watchShifts = () => {
    if (window.__watching) return;
    window.__watching = true;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.hadRecentInput) continue;
        window.__cls += entry.value;
        const sources = (entry.sources || []).map((source) => {
          const node = source.node;
          if (!node || node.nodeType !== 1) return "?";
          const cls = typeof node.className === "string" && node.className ? "." + node.className.trim().split(/\\s+/)[0] : "";
          return node.tagName.toLowerCase() + cls;
        });
        window.__shifts.push({ value: Math.round(entry.value * 10000) / 10000, at: Math.round(entry.startTime), sources });
      }
    }).observe({ type: "layout-shift", buffered: true });
  };
  window.__watchShifts();
`;

/* ── 1. Static contract ─────────────────────────────────────────────────── */

const read = (path) => readFile(join(ROOT, path), "utf8");
const problems = [];
const notes = [];

/* A CSS rule block by selector, from the page's inline stylesheet. */
function cssBlock(css, selector) {
  const at = css.indexOf(selector + " {");
  if (at === -1) return "";
  const end = css.indexOf("}", at);
  return end === -1 ? "" : css.slice(at, end);
}

/* Every @media (max-width: Npx) block, with its declarations, brace-matched. */
function mediaBlocks(css) {
  const blocks = [];
  const re = /@media\s*\(max-width:\s*(\d+)px\)\s*\{/g;
  for (let match; (match = re.exec(css)); ) {
    let depth = 1;
    let i = re.lastIndex;
    while (i < css.length && depth > 0) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}") depth--;
      i++;
    }
    blocks.push({ maxWidth: Number(match[1]), body: css.slice(re.lastIndex, i - 1) });
  }
  return blocks;
}

const home = await read("index.html");
const style = (home.match(/<style>([\s\S]*?)<\/style>/) || [])[1] || "";

const subtitle = cssBlock(style, ".logo-area .h1-sub");
if (!subtitle) problems.push("index.html: the .logo-area .h1-sub rule is gone, so nothing pins the hero subtitle's height");
else if (!/line-height\s*:/.test(subtitle)) {
  problems.push("index.html: .logo-area .h1-sub must set line-height, or one line is 18px in the fallback font and 20px in Fredoka");
}
/* The subtitle is no longer held open with a two-line slot: that kept 20px of
   blank space on every phone, in every language that fits on one row. The
   fallback face is metric-matched to Fredoka instead, so both fonts break the
   line at the same width and the swap moves nothing. Either half of that can
   regress silently — a missing size-adjust brings the 20px jump back, and a
   slot brings the gap back — so both are pinned here. */
const fallback = /@font-face\s*\{[^}]*font-family\s*:\s*['"]MG Sub Fallback['"][^}]*\}/.exec(style);
const adjust = fallback && /size-adjust\s*:\s*([\d.]+)%/.exec(fallback[0]);
if (!adjust) {
  problems.push("index.html: the metric-matched 'MG Sub Fallback' face with size-adjust is gone, so the subtitle changes line count when Fredoka lands");
} else if (Number(adjust[1]) < 88 || Number(adjust[1]) > 100) {
  problems.push(`index.html: size-adjust ${adjust[1]}% no longer matches Fredoka's width against the local fallback (94% was measured)`);
} else if (!/font-family\s*:\s*['"]Fredoka['"]\s*,\s*['"]MG Sub Fallback['"]/.test(subtitle)) {
  problems.push("index.html: .logo-area .h1-sub must list 'MG Sub Fallback' right after Fredoka, or the fallback face is never used");
}
/* The metric match only holds from 350px up, so the reservation is allowed
   back — and required — in the band below that, where the faces still
disagree. Anywhere wider it would put the blank gap back on a phone. */
const slots = mediaBlocks(style).filter((block) => block.body.includes(".logo-area .h1-sub") && /min-height\s*:/.test(block.body));
for (const block of slots) {
  if (block.maxWidth > 350) problems.push(`index.html: the subtitle reserves a two-line slot at ${block.maxWidth}px, which puts the blank gap back on phones above 350px`);
}
if (!slots.some((block) => block.maxWidth <= 350)) {
  problems.push("index.html: no two-row reservation below 350px, where the two faces still break the subtitle at different widths");
}

for (const selector of ["#startBtn.btn-play", "#gameText"]) {
  const block = cssBlock(style, selector);
  if (!block) problems.push(`index.html: the ${selector} rule is gone`);
  else if (!/min-height\s*:/.test(block)) {
    problems.push(`index.html: ${selector} must keep a min-height, or its height changes when the webfont lands`);
  }
}

/* Any <img> without dimensions is a layout shift waiting for a slow network. */
async function htmlFiles(dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) await htmlFiles(full, out);
    else if (entry.name.endsWith(".html")) out.push(full);
  }
  return out;
}

const pages = await htmlFiles(ROOT);
let images = 0;
for (const file of pages) {
  const html = await readFile(file, "utf8");
  for (const [tag] of html.matchAll(/<img\b[^>]*>/g)) {
    images++;
    const sized = /width\s*=/.test(tag) && /height\s*=/.test(tag);
    const ratio = /aspect-ratio\s*:/.test(tag);
    if (!sized && !ratio) problems.push(`${relative(ROOT, file)}: <img> without width/height or aspect-ratio: ${tag.slice(0, 90)}`);
  }
}
notes.push(`${images} <img> element(s) across the site checked for explicit dimensions`);

/* The reservation only helps if it exists everywhere a unit could land, and it
   only helps if the box is in the markup before the ad script runs: an element
   built in script is created at the same moment the ad is, so the page has
   already been laid out without it. Both halves are checked here. */
for (const [file, where] of [["site-theme.css", "an inner page"], ["games/games.css", "the arcade shell"]]) {
  const block = cssBlock(await read(file), ".ad-slot");
  const min = /min-height\s*:\s*(\d+)px/.exec(block);
  if (!block) problems.push(`${file}: the .ad-slot rule is gone, so a future unit on ${where} would have no reserved height`);
  else if (!min || Number(min[1]) < 200) {
    problems.push(`${file}: .ad-slot must reserve at least 200px, or the unit shifts the page when it paints (${min ? `${min[1]}px` : "no min-height"})`);
  }
}
let staticSlots = 0;
for (const file of pages) {
  const name = relative(ROOT, file);
  const html = await readFile(file, "utf8");
  const script = [...html.matchAll(/<script\b[\s\S]*?<\/script>/g)].map((match) => match[0]).join("\n");
  if (/ad-slot/.test(script)) problems.push(`${name}: a .ad-slot is built in script; the slot has to be static markup so its height is laid out before the ad loads`);
  if (/adsbygoogle\.push\s*\(/.test(html)) problems.push(`${name}: adsbygoogle.push() is present; no ad may be requested before approval`);
  if (/data-ad-slot=|class="adsbygoogle"/.test(html)) problems.push(`${name}: ad unit markup is present; no unit may be placed before approval`);
  if (/class="[^"]*\bad-slot\b/.test(html)) staticSlots++;
}
notes.push(`ad slots: reserved height in both stylesheets, ${staticSlots} static slot(s) in the markup, no unit requested`);

/* ── 2. Measured CLS ────────────────────────────────────────────────────── */

const only = process.argv.find((arg) => arg.startsWith("--only="));
const onlyPath = only ? only.slice("--only=".length) : "";

const CASES = [
  { path: "/", width: 360, height: 780, fonts: true, label: "homepage 360" },
  { path: "/?lang=de", width: 360, height: 780, fonts: true, label: "homepage 360 (de)" },
  /* Static localized routes arrive with their text already in the markup, so the
     runtime repaint must not move anything. */
  { path: "/de/games/", width: 360, height: 780, fonts: true, label: "/de/games/ 360" },
  { path: "/ar/games/", width: 360, height: 780, fonts: true, label: "/ar/games/ 360 (rtl)" },
  { path: "/", width: 1280, height: 900, fonts: true, label: "homepage 1280" },
  { path: "/", width: 360, height: 780, fonts: false, label: "homepage 360, webfonts blocked" }
].filter((test) => !onlyPath || test.path === onlyPath);

/* One page per stylesheet that carries the reservation, at phone and desktop
   width. The element is empty on purpose: the reservation has to hold before
   anything is inside it. */
const SLOT_CASES = [
  { path: "/faq.html", width: 360, height: 780, label: "faq.html 360 (site-theme.css)" },
  { path: "/faq.html", width: 1280, height: 900, label: "faq.html 1280 (site-theme.css)" },
  { path: "/games/sudoku.html", width: 360, height: 780, label: "games/sudoku.html 360 (games.css)" }
].filter((test) => !onlyPath || test.path === onlyPath);

const ADS = [
  "*pagead2.googlesyndication.com*",
  "*googletagmanager.com*",
  "*googlesyndication.com*",
  "*gc.zgo.at*"
];

/* An empty probe slot in a page that loads the stylesheet under test: does the
   reservation actually resolve to a box? */
async function measureSlot(chrome, origin, test) {
  const page = await chrome.newPage({ url: "about:blank", viewport: { width: test.width, height: test.height } });
  await page.send("Network.enable");
  await page.send("Network.setBlockedURLs", { urls: [...ADS, "*fonts.googleapis.com*", "*fonts.gstatic.com*"] });
  await page.goto(origin + test.path);
  const box = await page.evaluate(`(() => {
    const host = document.querySelector("main") || document.body;
    const slot = document.createElement("div");
    slot.className = "ad-slot";
    host.appendChild(slot);
    const rect = slot.getBoundingClientRect();
    const style = getComputedStyle(slot);
    const out = { height: Math.round(rect.height), width: Math.round(rect.width), minHeight: style.minHeight };
    slot.remove();
    return out;
  })()`, 8000);
  const errors = page.errors.slice(0, 2);
  await page.close();
  return { ...box, errors };
}

async function measure(chrome, origin, test) {
  const page = await chrome.newPage({
    url: "about:blank",
    viewport: { width: test.width, height: test.height },
    preload: OBSERVER
  });
  await page.send("Network.enable");
  await page.send("Network.setBlockedURLs", {
    urls: test.fonts ? ADS : [...ADS, "*fonts.googleapis.com*", "*fonts.gstatic.com*"]
  });
  await page.goto(origin + test.path);

  /* Wait for the swap, not for a fixed duration: the shift happens when Fredoka
     replaces the fallback, which is after fonts.ready in the common case. */
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const loaded = await page.evaluate(
      `[...document.fonts].some((face) => face.family.indexOf("Fredoka") === 0 && face.status === "loaded")`,
      4000
    ).catch(() => false);
    if (loaded || !test.fonts) break;
    await page.evaluate("new Promise((resolve) => setTimeout(resolve, 100))", 4000).catch(() => {});
  }
  await page.evaluate(`new Promise((resolve) => setTimeout(resolve, ${WAIT_AFTER_FONTS}))`, 6000).catch(() => {});

  const report = await page.evaluate(`({
    cls: Math.round((window.__cls || 0) * 10000) / 10000,
    shifts: (window.__shifts || []).slice(0, 4),
    fonts: [...document.fonts].filter((face) => face.status === "loaded").length,
    scrollWidth: document.documentElement.scrollWidth,
    viewport: document.documentElement.clientWidth
  })`);
  const errors = page.errors.slice(0, 2);
  await page.close();
  return { ...report, errors };
}

console.log("static contract:");
for (const note of notes) console.log(`  note: ${note}`);
for (const problem of problems) console.log(`  FAIL: ${problem}`);
if (!problems.length) console.log("  ok: hero reservation, button and question-box heights, image dimensions");

let failures = problems.length;
const server = await serve();
let chrome = null;
try {
  chrome = await Chrome.launch();
} catch (error) {
  if (process.env.CI) {
    console.log(`\nFAIL: no headless browser in CI (${error.message})`);
    failures++;
  } else {
    console.log(`\nnote: measured half skipped — ${error.message}`);
  }
}

if (chrome) {
  console.log("\nmeasured cumulative layout shift:");
  try {
    for (const test of CASES) {
      const result = await measure(chrome, server.origin, test);
      const overflow = result.scrollWidth > result.viewport + 1;
      const bad = result.cls > LIMIT || overflow || result.errors.length;
      const detail = [
        `${test.width}x${test.height}`,
        `cls ${result.cls.toFixed(4)} (limit ${LIMIT})`,
        `${result.fonts} webfont face(s) loaded`,
        result.shifts.length ? `worst shift ${JSON.stringify(result.shifts[0])}` : "no shift entries",
        overflow ? `overflows: scrollWidth ${result.scrollWidth} > ${result.viewport}` : "",
        result.errors.length ? `errors: ${result.errors.join(" | ")}` : ""
      ].filter(Boolean).join(" · ");
      console.log(`  ${bad ? "FAIL" : "ok  "} ${test.label} · ${detail}`);
      if (bad) failures++;
    }

    console.log("\nad slot reservation (empty probe slot, no unit):");
    for (const test of SLOT_CASES) {
      const box = await measureSlot(chrome, server.origin, test);
      const bad = box.height < 200 || box.errors.length;
      const detail = [
        `${test.width}x${test.height}`,
        `reserved ${box.height}px (min-height ${box.minHeight})`,
        `${box.width}px wide`,
        box.errors.length ? `errors: ${box.errors.join(" | ")}` : ""
      ].filter(Boolean).join(" · ");
      console.log(`  ${bad ? "FAIL" : "ok  "} ${test.label} · ${detail}`);
      if (bad) failures++;
    }
  } finally {
    await chrome.close();
    await server.close();
  }
}

console.log(`\n${CASES.length + SLOT_CASES.length} measured case(s) · ${failures} failure(s)`);
process.exit(failures ? 1 : 0);
