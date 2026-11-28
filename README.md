# MindGenie AI — mindgenieai.xyz

The 50-character guessing game, its character guides, and the engine that answers a round.

## Layout

- `index.html` and the other `.html` files — the static site, published by GitHub Pages from `main`
- `site-theme.css`, `guide.css`, `i18n.js` — shared styling and the language menu
- `main.py`, `feedback.py` — the guessing engine and its JSON endpoints (`/start-game`, `/submit-answer`, `/feedback`), deployed separately using `Procfile` and `requirements.txt`; the browser calls it at `https://akinator-clone-0uf6.onrender.com`
- `sitemap.xml`, `robots.txt`, `ads.txt`, `llms.txt` — crawler and ad-serving files
- `de/`, `ja/`, `ar/` … — generated static localized arcade pages; never edit them by hand (see below)

## Static localized pages

The arcade hub and its ten category pages exist as clean, crawlable paths for
every language the site speaks: `/games/` in English, `/de/games/`,
`/ja/games/sudoku/`, `/ar/games/puzzle-games/` and so on — 11 routes × 17
languages = 187 files, all of them real HTML rather than redirects.

```
node tools/build/build-pages.mjs        # English pages, hreflang blocks, sitemap dates
node tools/build/build-locales.mjs      # the 187 static localized pages + sitemap entries
node tools/build/build-locales.mjs --check  # CI: render again, fail if a page would change
node tools/build/sync-dates.mjs         # <lastmod> from git, then --check in CI
```

`build-locales.mjs` starts a local server, loads each route with `?lang=<code>`
in headless Chrome, lets `games/i18n.js` translate the page, and publishes the
resulting DOM, so the static copy cannot drift from what the runtime renders. It
then rewrites only what describes *where* a page lives: `<html lang>` plus
`data-mg-lang`/`data-mg-static`, the self-referencing canonical and `og:url`, the
hreflang set (English at the clean path, everything else at `/<code>/…`, with
`x-default` on English), `og:image:alt`, and JSON-LD `url`/`inLanguage`.

`--check` runs that same render and compares instead of writing: it exits
non-zero when a committed page differs from what the build would produce, when
one is missing, or when `sitemap.xml` has lost a `<loc>` for it, and it names
each file it would have changed. It writes nothing, pages or sitemap, so a
run cannot tidy away the drift it reports. The QA workflow runs it on every
push and pull request, which is what keeps the 187 files honest: a change to
`games/i18n.js` or to a dictionary that was not followed by a rebuild now fails
the build rather than shipping stale copies.

Both kinds of URL keep working. `?lang=` links still translate on load, and on a
route with a static copy their canonical now points at `/<code>/…`. On a static
page the path decides the language: `games/i18n.js` pins it from
`data-mg-lang`, an English browser cannot flip `/de/games/` back to English, a
`?lang=` in the URL still wins, and the switcher navigates between static
paths instead of stacking a query string on a path that already names a
language. `tools/qa/check-site.mjs` verifies the files, canonicals, hreflang
reciprocity and `og:locale`; `check-lang.mjs` loads `/de/games/` in a browser;
`check-mobile.mjs` and `check-cls.mjs` cover the RTL and CJK layouts.

Only routes whose long-form prose is actually translated are built this way. Game
pages keep `?lang=`, and the English-only pages (blog, guides, character pages,
trust and legal) are unchanged; see "Localization coverage" below.

## Renamed character guides

Four guides were renamed in November 2026:

| Old address | New page | Redirect rule expression |
| --- | --- | --- |
| `/spongebob.html` | `/spongebob-squarepants.html` | `(http.request.uri.path eq "/spongebob.html")` |
| `/eleven.html` | `/eleven-stranger-things.html` | `(http.request.uri.path eq "/eleven.html")` |
| `/elsa.html` | `/elsa-frozen.html` | `(http.request.uri.path eq "/elsa.html")` |
| `/trinity.html` | `/trinity-the-matrix.html` | `(http.request.uri.path eq "/trinity.html")` |
| `/50-characters-that-stump-the-genie.html` | `/hardest-characters-to-guess.html` | `(http.request.uri.path eq "/50-characters-that-stump-the-genie.html")` |
| `/blog/50-characters-that-stump-the-genie.html` | `/hardest-characters-to-guess.html` | `(http.request.uri.path eq "/blog/50-characters-that-stump-the-genie.html")` |
| `/blog/history-of-20-questions-games.html` | `/history-of-20-questions-games.html` | `(http.request.uri.path eq "/blog/history-of-20-questions-games.html")` |
| `/blog/how-ai-guessing-games-work.html` | `/how-ai-guessing-games-work.html` | `(http.request.uri.path eq "/blog/how-ai-guessing-games-work.html")` |

Each old path has to answer **301**, which GitHub Pages cannot do, so the zone
runs through Cloudflare with its DNS records proxied and one **Single Redirect**
per row: static target `https://mindgenieai.xyz/<new page>`, status `301`,
*Preserve query string* on. Redirect rules are evaluated before the request
reaches GitHub Pages, so the stub never answers a visitor.

The old file names also stay in the repo as `noindex` meta-refresh stubs. They
are the fallback for requests that reach GitHub Pages directly (Cloudflare record
switched to DNS-only) and are kept out of `sitemap.xml`.

`_redirects` repeats the same four rules for hosts that honour that file
(Cloudflare Pages, Netlify). GitHub Pages does not publish underscore-prefixed
files, so the file is inert there.
