#!/usr/bin/env node
/* Layout stability (CLS) guard for the homepage.

     node tools/qa/check-cls.mjs
     node tools/qa/check-cls.mjs --only=/            # one path

   Two halves, because a measured number alone is easy to fake and a static
   rule alone cannot see a 16px jump:

     1. Static contract (no browser, always runs): the boxes whose height the
        webfont swap used to change must keep their reservation — the hero
        subtitle's line box and its two-line slot on phones, the Play button,
        the question text — and no page may ship an <img> without dimensions.

     2. Measured CLS in headless Chrome: / and one localized view at 360px and
        / at desktop, with the webfonts allowed and once with them blocked.
        Third-party ad and analytics hosts are blocked so the number describes
        this site's own layout, not whatever an auction returns.

   The font is the interesting case: index.html loads Google Fonts without
   blocking paint, so the browser paints the fallback, then swaps. That swap
   used to move the stage 15px because the subtitle fit on one line in Fredoka
   and two in the fallback. Threshold is deliberately tight (0.02, where Google
   calls 0.1 "good") so a regression of that size cannot pass.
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
/* The subtitle flips between one and two lines at ~360-375px, depending on the
   font and the language, so the reservation has to cover that range. */
const slot = mediaBlocks(style).filter((block) => block.body.includes(".logo-area .h1-sub") && /min-height\s*:/.test(block.body));
if (!slot.length) problems.push("index.html: no @media (max-width: …) block reserves a min-height for .logo-area .h1-sub, so the font swap can collapse it from two lines to one");
else if (Math.max(...slot.map((block) => block.maxWidth)) < 380) {
  problems.push(`index.html: the subtitle slot stops at ${Math.max(...slot.map((block) => block.maxWidth))}px, but the line count still flips at 375px`);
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

let images = 0;
for (const file of await htmlFiles(ROOT)) {
  const html = await readFile(file, "utf8");
  for (const [tag] of html.matchAll(/<img\b[^>]*>/g)) {
    images++;
    const sized = /width\s*=/.test(tag) && /height\s*=/.test(tag);
    const ratio = /aspect-ratio\s*:/.test(tag);
    if (!sized && !ratio) problems.push(`${relative(ROOT, file)}: <img> without width/height or aspect-ratio: ${tag.slice(0, 90)}`);
  }
}
notes.push(`${images} <img> element(s) across the site checked for explicit dimensions`);

/* ── 2. Measured CLS ────────────────────────────────────────────────────── */

const only = process.argv.find((arg) => arg.startsWith("--only="));
const onlyPath = only ? only.slice("--only=".length) : "";

const CASES = [
  { path: "/", width: 360, height: 780, fonts: true, label: "homepage 360" },
  { path: "/?lang=de", width: 360, height: 780, fonts: true, label: "homepage 360 (de)" },
  { path: "/", width: 1280, height: 900, fonts: true, label: "homepage 1280" },
  { path: "/", width: 360, height: 780, fonts: false, label: "homepage 360, webfonts blocked" }
].filter((test) => !onlyPath || test.path === onlyPath);

const ADS = [
  "*pagead2.googlesyndication.com*",
  "*googletagmanager.com*",
  "*googlesyndication.com*",
  "*gc.zgo.at*"
];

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
  } finally {
    await chrome.close();
    await server.close();
  }
}

console.log(`\n${CASES.length} measured case(s) · ${failures} failure(s)`);
process.exit(failures ? 1 : 0);
