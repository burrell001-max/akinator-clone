#!/usr/bin/env node
/* Builds the static localized arcade routes: /de/games/, /ja/games/sudoku/ and
   so on, for the hub and the ten category pages.

     node tools/build/build-locales.mjs           # every language and route
     node tools/build/build-locales.mjs de        # one language (faster loop)
     node tools/build/build-locales.mjs de games/ # one language, one route
     node tools/build/build-locales.mjs --check   # render, compare, write nothing

   --check is the CI guard: it renders the same 187 pages, compares each one
   with the committed copy and exits non-zero when any of them would change (or
   when sitemap.xml has lost one of their <loc> entries). It writes no page and
   no sitemap, so a run cannot hide the drift it reports.

   Why a browser: the translations live in JavaScript dictionaries, and the
   runtime renderer is games/i18n.js. Re-implementing that pass here would drift
   from the thing visitors actually see, so the build loads each page with
   ?lang=<code>, lets the real renderer run, and publishes the resulting DOM. The
   only things rewritten afterwards are the parts that are page identity rather
   than language: <html> markers, canonical, og:url, the hreflang block, JSON-LD
   url/inLanguage, and Chrome's own serialisation attributes.

   The English pages keep their ?lang= alternates for routes with no static copy
   (game pages), and point at the static paths for the routes built here; see
   tools/build/build-pages.mjs. English itself stays at the unprefixed URL, which
   is also the x-default.

   Output is generated: never hand-edit a /<lang>/ file. sitemap.xml is updated
   in place for the new URLs, and tools/build/sync-dates.mjs then derives their
   <lastmod> from git like every other page.
*/

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Chrome, ROOT, serve } from "../qa/lib.mjs";
import { CATEGORIES, CATEGORY_ORDER } from "../content/games-data.mjs";

const SITE = "https://mindgenieai.xyz";
const SITEMAP = join(ROOT, "sitemap.xml");

/* The hub and the ten category pages are the arcade routes whose long-form
   prose (lede, "what they train", how-to, game cards) exists in all 18
   languages. Game pages are deliberately left on ?lang=: their boards are
   language-neutral and their copy is one line. */
const ROUTES = [
  { route: "/games/", file: "games/index.html" },
  ...CATEGORY_ORDER.map((key) => {
    const cat = CATEGORIES[key];
    return { route: `/games/${cat.slug}/`, file: `games/${cat.slug}/index.html` };
  })
];

const checkOnly = process.argv.includes("--check");
const args = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
const langFilter = args[0] || "";
const routeFilter = args[1] || "";

const langsSource = await readFile(join(ROOT, "langs.js"), "utf8");
const LANGS = [...langsSource.matchAll(/\{\s*code:\s*'([a-z]{2})'(?:,\s*name:\s*'([^']*)')?(?:,\s*rtl:\s*true)?/g)]
  .map((match) => ({ code: match[1], name: match[2] || match[1], rtl: /rtl:\s*true/.test(match[0]) }))
  .filter((lang) => lang.code !== "en");

const wanted = LANGS.filter((lang) => !langFilter || lang.code === langFilter);
const routes = ROUTES.filter((entry) => !routeFilter || entry.route.includes(routeFilter));
if (!wanted.length || !routes.length) {
  console.error("nothing to build: check the language and route filters");
  process.exit(1);
}

/* Every static copy lists the same set: English at the unprefixed URL plus one
   path per language, with x-default on the English page. */
function hreflangBlock(route) {
  const links = [{ code: "en", href: `${SITE}${route}` }]
    .concat(LANGS.map((lang) => ({ code: lang.code, href: `${SITE}/${lang.code}${route}` })));
  const lines = links.map((link) => `  <link rel="alternate" hreflang="${link.code}" href="${link.href}">`);
  lines.push(`  <link rel="alternate" hreflang="x-default" href="${SITE}${route}">`);
  return `<!-- mg-hreflang:start (generated) -->\n${lines.join("\n")}\n<!-- mg-hreflang:end -->`;
}

/* Rewrites the parts that describe *where* the page lives, not what it says. */
function retarget(html, entry, lang) {
  const url = `${SITE}/${lang.code}${entry.route}`;
  let out = html.replace(/^<!DOCTYPE html>\s*/i, "");

  out = out.replace(/<html([^>]*)>/, (whole, attrs) => {
    const clean = attrs
      .replace(/\s*data-mg-lang="[^"]*"/g, "")
      .replace(/\s*data-mg-static="[^"]*"/g, "");
    return `<html${clean} data-mg-lang="${lang.code}" data-mg-static="1">`;
  });

  out = out.replace(/<link rel="canonical" href="[^"]*">/, `<link rel="canonical" href="${url}">`);
  out = out.replace(/<meta property="og:url" content="[^"]*">/, `<meta property="og:url" content="${url}">`);
  out = out.replace(/<!-- mg-hreflang:start[\s\S]*?<!-- mg-hreflang:end -->/, hreflangBlock(entry.route));

  /* The share image is the language card the runtime already swapped in; give
     its alt text the localized title instead of the English one. */
  out = out.replace(/<meta property="og:image:alt" content="[^"]*">/, `<meta property="og:image:alt" content="${(out.match(/<meta property="og:title" content="([^"]*)"/) || [])[1] || lang.name}">`);

  /* Structured data: same graph, but the URL and language follow the copy. */
  out = out.replace(/("url":\s*)"[^"]*"/, (whole, key) => `${key}"${url}"`);
  if (!/"inLanguage"/.test(out)) {
    out = out.replace(/(<script type="application\/ld\+json">[\s\S]*?"url":\s*"[^"]*")/, (whole) => `${whole},\n  "inLanguage": "${lang.code}"`);
  }

  /* Chrome leaves its own bookkeeping on serialised nodes. */
  out = out.replace(/\s*data-checked-head="[^"]*"/g, "");

  /* Nothing an ad exchange injected into the DOM belongs in a published file:
     the authored loader stays, the ad iframe and its bootstrap do not. Requests
     to the ad hosts are blocked during the build as well, so this is a second
     line of defence. */
  out = out.replace(/<ins class="adsbygoogle[\s\S]*?<\/ins>/g, "");
  out = out.replace(/<script[^>]*\/managed\/js\/adsense\/[^>]*><\/script>/g, "");
  out = out.replace(/<iframe[^>]*(googleads\.g\.doubleclick\.net|googlesyndication\.com)[\s\S]*?<\/iframe>/g, "");

  return `<!DOCTYPE html>\n${out}\n`;
}

const server = await serve();
const chrome = await Chrome.launch();
const written = [];
const drift = [];

try {
  const page = await chrome.newPage({ url: "about:blank", viewport: { width: 1280, height: 900 } });
  /* No ads, no analytics during the build: their scripts mutate the DOM, and the
     dump would publish that mutation (a live ad iframe URL, a second loader). */
  await page.send("Network.enable");
  await page.send("Network.setBlockedURLs", {
    urls: [
      "*pagead2.googlesyndication.com*",
      "*googleads.g.doubleclick.net*",
      "*googletagmanager.com*",
      "*googlesyndication.com*",
      "*adservice.google.com*",
      "*gc.zgo.at*",
      "*goatcounter.com*"
    ]
  });
  for (const lang of wanted) {
    for (const entry of routes) {
      await page.goto(`${server.origin}${entry.route}?lang=${lang.code}`);
      await page.evaluate(`(async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const code = ${JSON.stringify(lang.code)};
        /* The hub's card copy arrives in its own per-language file, so wait for
           that table as well as the language marker: dumping early would
           publish the English lines into a translated page. */
        const ready = () => {
          if (document.documentElement.getAttribute("data-lang") !== code) return false;
          if (!document.querySelector("[data-mg-desc]")) return true;
          return !!((window.MGI18N_DESC || {})[code]);
        };
        for (let i = 0; i < 240 && !ready(); i++) await wait(25);
        await wait(250);
        return document.documentElement.getAttribute("data-lang");
      })()`, 12000);
      const html = await page.evaluate("document.documentElement.outerHTML");
      const out = retarget(html, entry, lang);
      const target = join(ROOT, lang.code, entry.route.replace(/^\//, ""), entry.route.endsWith("/") ? "index.html" : "");
      written.push({ lang: lang.code, route: entry.route, target, bytes: out.length });

      if (checkOnly) {
        const committed = await readFile(target, "utf8").catch(() => null);
        if (committed === null) drift.push({ target, why: "missing" });
        else if (committed !== out) drift.push({ target, why: "differs" });
        continue;
      }

      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, out);
    }
  }
  await page.close();

  /* sitemap.xml: add a <url> for each static copy, and report the total. */
  const sitemap = await readFile(SITEMAP, "utf8");
  const today = new Date().toISOString().slice(0, 10);
  const missing = written
    .map((entry) => `${SITE}/${entry.lang}${entry.route}`)
    .filter((loc) => !sitemap.includes(`<loc>${loc}</loc>`));

  if (checkOnly) {
    for (const entry of drift) {
      console.log(`would change (${entry.why}): ${entry.target.slice(ROOT.length).split("\\").join("/")}`);
    }
    for (const loc of missing) console.log(`problem: sitemap.xml has no <url> for ${loc}`);
    console.log(`\n${drift.length} of ${written.length} static page(s) would change; ${missing.length} sitemap URL(s) missing.`);
    process.exit(drift.length || missing.length ? 1 : 0);
  }

  let added = 0;
  let next = sitemap;
  for (const loc of missing) {
    next = next.replace("</urlset>", `  <url>\n    <loc>${loc}</loc>\n    <lastmod>${today}</lastmod>\n  </url>\n</urlset>`);
    added++;
  }
  await writeFile(SITEMAP, next);

  console.log(`${written.length} static page(s) written · ${added} sitemap URL(s) added · ${LANGS.length} languages × ${routes.length} routes`);
} finally {
  await chrome.close();
  await server.close();
}
