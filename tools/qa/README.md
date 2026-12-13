# QA harness

Two scripts that check the site end to end. Both are committed so the checks
are repeatable instead of living in someone's scratch folder, and neither adds
a dependency to the site: the pages stay plain HTML/CSS/JS with no build step.

| Command | What it checks |
| --- | --- |
| `node tools/qa/check-site.mjs` | Static: duplicate ids, missing local links/assets, unbalanced inline scripts, hub cards and category keys, ribbon presence and targets, sitemap entries and arcade coverage, category pages and their game lists, generated related-game blocks, unique `og:image` files that exist on disk, `localStorage` key naming, the five-game floor in every category, the `/en-note.js` tag with `data-en-note` on every English-only page, one absolute canonical per page, a `robots.txt` that allows the crawl and names the sitemap, and all five legal pages linked from every page |
| `node tools/qa/check-note-negative.mjs` | Negative test for the note guard above: copies the site into the OS temp folder, finds the `/en-note.js?v=<n>` tag by pattern so a version bump does not break it, and runs `check-site.mjs` against the copy once as committed (must pass) and twice with the tag removed from `faq.html` — whole, then without `data-en-note` — requiring exactly one `FAIL:` line naming the page and the reason both times. The copy has no history, so the sitemap-date half is skipped there; it runs on the real checkout in the step above. Writes nothing inside the repository and deletes the copy on the way out |
| `node tools/qa/check-pageview-negative.mjs` | Negative test for the GoatCounter guard in `check-site.mjs`: copies the site into the OS temp folder, checks the copy as committed (must pass), then breaks the tag on four pages in one run — `faq.html` without the tag, `about.html` counting on another account, `blog.html` with the tag twice, `contact.html` loading another loader — and requires exactly one `FAIL:` line per page, each naming that page and its reason. The copy has no history, so the sitemap-date half is skipped there; it runs on the real checkout in the step above. Writes nothing inside the repository and deletes the copy on the way out |
| `node tools/qa/check-content.mjs` | Content: a prose-word floor per page (with `404.html` the one allowed short page), duplicate pages (shared sentences after generated catalogue text is filtered out, shared `<title>` or `<h1>`), and sitemap integrity (no duplicates, no query strings, no alias or 404 entries, every `<lastmod>` well formed and not in the future, every real page listed and every listed file present) |
| `node tools/qa/check-i18n.mjs` | Localization: key/title/instruction/category parity, status placeholders, rules-bullet numbers, difficulty labels and `mg-` keys, page `data-i18n`/`data-mg-*` bindings (including live counters and script-written labels), `<option>` text, the homepage dictionary in `/i18n.js`, English leaks into non-Latin translations, banned-brand leftovers, the hero subtitle's hook, dictionary text and width, and a coverage report of visible English with no translation hook (`--strict-ui` makes that report fail) |
| `node tools/qa/win-paths.mjs` | Browser: every arcade game played from its initial state to a win, then the stored record and the reset path; plus the hub's category links |
| `node tools/qa/check-mobile.mjs` | 360px sweep: 47 pages (home, hub, ten shelves, ten games, guides, blog, character pages, legal pages, five `?lang=` views) with no document wider than the viewport, no control clipped by its own box, no broken or collapsed image, and no console error; deliberate horizontal scrollers and the fixed, clipped starfield are exempt |
| `node tools/qa/check-lang.mjs` | Language contract: all 18 languages carry the 30 hub/category prose strings, `de`/`pt` cover every UI key, title, instruction, category and hub string without falling back to English, every key page has 18 hreflang alternates plus `x-default` (the homepage names English and `x-default` only, because it has no static localized copy and a `?lang=` view canonicalises to `/`), and `?lang=` on the homepage, hub, category and game pages sets `<html lang/dir>`, `localStorage`, the localized description and `og:locale`; unknown codes fall back, and both switchers write the query string back |
| `node tools/qa/check-cls.mjs` | Layout stability: a static contract that the homepage keeps the hero subtitle's line box and its metric-matched fallback (and the two-row reservation only in the 349px band where the two faces still disagree), the Play button and the question text, that no page ships an `<img>` without dimensions, and that `.ad-slot` keeps its reserved height in both stylesheets with no ad unit or injected slot anywhere; then measured CLS in headless Chrome on `/` at 360px, `/?lang=de` at 360px, `/` at desktop, and `/` with the webfonts blocked (limit 0.02), plus an empty probe slot measured at 360 and 1280 |
| `node tools/build/build-pages.mjs` | Regenerates `/games/<category>/` pages, the "more in this category" blocks and every game's social tags from `tools/content/games-data.mjs` |
| `node tools/build/sync-dates.mjs` | Rewrites every sitemap `<lastmod>` from the date the page prints, or from the UTC date of the commit that last touched it (`--check` reports drift instead of writing) |
| `node tools/build/build-locales.mjs` | Re-renders the 187 static localized pages (11 arcade routes × 17 languages) from their `?lang=` views and updates the sitemap (`--check` renders them again, writes nothing, and fails when any committed page or its sitemap `<loc>` would change) |
| `node tools/build/make-og.mjs` | Renders the 41 `og:image` cards into `games/og/` with headless Chrome (`--langs` renders the 17 localized cards into `games/og/lang/`, `--all` both) |

## Requirements

- Node 22 or newer (the driver uses the built-in `WebSocket`).
- Chrome, Edge, Chromium, or any Chromium build pointed at by `CHROME_PATH`.
  Playwright and Puppeteer are **not** used: `tools/qa/lib.mjs` speaks the
  DevTools protocol directly and launches a headless browser itself.

## Running

```bash
node tools/qa/check-site.mjs          # exits 1 on any problem
node tools/qa/check-content.mjs       # exits 1 on a thin or duplicate page
node tools/qa/check-content.mjs --report   # also prints the shortest pages
node tools/qa/check-i18n.mjs          # exits 1 on a localization defect
node tools/qa/check-i18n.mjs --strict-ui   # also fail on the coverage notes
node tools/qa/win-paths.mjs           # exits 1 if any scenario fails
node tools/qa/win-paths.mjs --only=memory,memory-echo,sudoku
node tools/qa/check-lang.mjs          # language contract, standfirsts and ?lang= links
node tools/qa/check-mobile.mjs        # 360px overflow sweep over 47 pages
node tools/qa/check-mobile.mjs --only=/games/,/faq.html
node tools/qa/check-cls.mjs           # layout stability (CLS) on the homepage, 360px and desktop
node tools/qa/check-cls.mjs --only=/  # just the English homepage cases

# Only after editing tools/content/games-data.mjs: rebuild what it generates.
node tools/build/build-pages.mjs      # category pages, related blocks, social tags
node tools/build/make-og.mjs          # re-render games/og/*.jpg (needs Chrome)
node tools/build/make-og.mjs --langs  # re-render games/og/lang/*.jpg after a copy change
node tools/build/build-locales.mjs --check  # did a dictionary change need a rebuild?
```

`check-i18n.mjs` loads the dictionaries in a bare `new Function("window", …)`
sandbox, so it does not need a browser. Beyond missing keys it checks that
every number in an English rules bullet survives in the translation (digits are
normalised across Arabic-Indic, Persian, Devanagari and full-width numerals),
that each difficulty label maps to that language's own word, that every
`mg-…` storage key is copied verbatim, and that `{0}`-style placeholders match
the English status template. It also validates every `data-i18n` and
`data-mg-*` value a page uses against the dictionaries, which catches a typo
key that would otherwise render as a raw key on the page. The homepage has a
separate dictionary in `/i18n.js` with its own key set and 28-question list;
that is checked too.

`check-content.mjs` is the page-quality guard. It counts the readable prose on
each page after scripts, styles, navigation, footer and the generated "More in
this category" block are removed, so a page cannot look substantial because of
its chrome. Anything under 200 words (after a small allowance for `404.html`)
fails, anything under 300 is listed for review, and a page needs at least two
paragraphs. Two pages count as the same page when half of their own sentences
match — sentences that appear on three or more pages are generated catalogue
text and are ignored, which is what separates two shelves listing the same
games from two copies of one article. A game page and the category page that
lists it may share the game's name. The sitemap half is a strict contract: no
duplicate `<loc>`, no query strings, no redirect alias and no `404.html`, a
`<lastmod>` in `YYYY-MM-DD` that is not in the future, every real page listed,
and every listed file present on disk.

The `<lastmod>` half is a strict contract, and it uses one clock: **UTC**. A
page that prints its own date carries that date (it is the site's public claim
about the content, and a house-style change such as a new footer link must not
overrule it); a page with no printed date carries the UTC date of the commit
that last touched the file. Both are derived, never typed, so a date can no
longer be a bulk stamp: `node tools/build/sync-dates.mjs` writes them and
`--check` reports drift. On top of that the check fails when a page prints a
date later than its own last commit (an unverifiable claim), when a byline,
updated, meta or last-updated block shows a date without a
`<time datetime="YYYY-MM-DD">` wrapper (nothing could check it), and when the
blog index advertises a date the linked post does not carry. Full history is
required, so the CI checkout uses `fetch-depth: 0`; in CI a shallow clone now
fails instead of quietly skipping the git half.
The dates exist three times — the visible `<time>` byline, the JSON-LD
`datePublished`/`dateModified` and the sitemap `<lastmod>` — and the check
compares all three: JSON-LD must repeat the first and last dates the page
prints, must never be in the future, and a page that prints one date cannot
claim two.

Social metadata is checked in three layers. Every page must carry `og:title`,
`og:description`, `og:image`, `og:locale`, `twitter:card`, `twitter:title`,
`twitter:description` and `twitter:image` (redirect aliases and the
search-console verification file are skipped). The game and category cards in
`games/og/` must exist, be absolute and stay unique per page. And a shared
`?lang=` link must not keep the English picture: `games/og/lang/<code>.jpg` is
rendered for all 17 non-English languages by
`node tools/build/make-og.mjs --langs`, every file must be a 1200x630 JPEG over
20 KB, and both localizers must still point at it. English keeps
`og-image.jpg`, and a game page keeps its own artwork on purpose, because there
is no per-game card in eighteen languages. `check-lang.mjs` proves the runtime
half in the browser: on `/?lang=de` the `og:image` is the German card and the
`og:title` matches the page title, a game page keeps its own card, and `?lang=en`
restores the authored image and title.

`check-site.mjs` imports the same
`contentChecks()` function, so the CI step that already runs on every push
covers these checks; run this file directly when you want the word-count
report.



`check-cls.mjs` is the layout-stability guard. It exists because the homepage
loads Google Fonts without blocking paint: the browser paints the fallback,
then swaps in Fredoka, and for a while that swap moved everything below the
hero by 15px — the subtitle fitted on one line in Fredoka and on two in the
fallback, so `.stage`, the speech bubble and the genie all jumped when the font
landed. The fix pins the line box (`line-height`) and matches the fallback's
width to Fredoka with a `size-adjust: 94%` face declared as
`'MG Sub Fallback'`, so both fonts break the line at the same viewport width
and the swap cannot change the line count. That replaced the older two-line
reservation, which worked but held 20px of blank space open on every phone in
the 17 languages that fit on one row. The match holds from 350px up; below that
the faces still disagree by a few percent (German and French flip at 330-340px,
Spanish at 320px), so the two-row reservation stays in that band, where a 320px
phone is the only place it shows. The static half fails if the `size-adjust`
face disappears (the jump comes back) and also if a slot reappears above 350px
(the gap comes back). Measured by hand with the webfonts blocked at 320, 330,
340, 350, 360, 375, 414 and 430px in eight languages, then by the check itself:
a measured CLS well under 0.02 on the homepage at 360px, in German, at desktop,
and with the webfonts blocked.
Run it with `node tools/qa/check-cls.mjs`; it takes about 40 seconds and needs
the same Chrome as the other browser checks.

It also guards the ad slot. AdSense is still in review, so no page requests a
unit and none may: the check fails if any page contains `adsbygoogle.push(`,
the `<ins class="adsbygoogle">` markup or `data-ad-slot=`, and it fails if a
slot is built in script, because an element created at the same moment as the
ad is laid out after the page has already been laid out without it. What it
protects instead is the reservation a future unit needs. `site-theme.css`
(inner pages), the homepage's own style block and `games/games.css` (the
arcade shell) all define `.ad-slot` with a 280px reserved height, 250px under
600px, and the homepage, the five category pages and the four trust pages
carry an empty static `.ad-slot` box that the check counts. The static half
asserts that block still reserves at least 200px, and the measured half
appends an empty probe `.ad-slot` to `/faq.html` at 360px and 1280px and to
`/games/sudoku.html` at 360px and reads the box. When a unit is approved it
goes in one of those static boxes and the height is already there, so the ad
paint cannot shift the article.

`check-lang.mjs` is the repeatable language test. It reads the same
dictionaries in a bare sandbox to prove every language has its own hub and
category prose, then launches headless Chrome (no Playwright, no packages) to
open `/?lang=de`, `/games/?lang=pt`, a category page and a game page, checking
`<html lang/dir>`, the stored preference, the translated heading and the
localized `<meta name="description">` / `og:locale`. It also checks that DE and PT cover every UI key, title, instruction,
category and hub string (allowing only brands and loanwords to match English),
then exercises both language switchers (URL, storage and `html lang`), `?lang=zz` fallback and the
Arabic RTL direction. A shared `?lang=` link therefore cannot regress without
the browser job failing. It runs locally in roughly 20 seconds.

`check-i18n.mjs` is also a CI step: `.github/workflows/qa.yml` runs it on every
push to `main` and every pull request next to `check-site.mjs`, so a missing key,
an English leak, an altered number or a broken hook fails the build. It is plain
Node with no install step and finishes in about a second — the same command runs
locally.

The coverage notes at the end are a work queue, not failures: they list visible
English content that has no hook yet. UI labels and live counters (stat rows,
"Restart"/"Play again", clue and guess counters, keypad words) are localized, so
the notes now cover the generated "More in …" blocks, the hub's hand-written
game blurbs, and the English tag chips (`class="tag"`). Run with `--strict-ui`
when you want new untranslated UI to fail the build.

The one-line standfirst under a game heading is no longer English-only. Each
page carries `<p class="updated" data-mg-standfirst="slug">`, and
`games/i18n.js` paints it from `games/i18n-standfirsts.js`, which holds the 30
sentences in all 18 languages. `check-i18n.mjs` fails on a missing or empty
entry, on a non-English entry that is still the English sentence, and on Latin
characters in a non-Latin script; `check-lang.mjs` opens the page in five
languages at 360px and asserts the line translated, still fits, and that
English kept its own wording.

`win-paths.mjs` starts its own static server on a loopback port (localStorage
is unavailable on `file://`), launches headless Chrome, clears `localStorage`
before each scenario, prints one line per scenario with its assertions, and
closes the browser and server afterwards. No network access is used.

## What the win-path scenarios assert

Each scenario covers the same four things, so a regression in any of them shows
up as a failing line:

1. **The win itself** — the game is played through its real controls (clicks,
   keys, pads) to its winning condition, and the win message is checked.
2. **The record** — the `mg-` key the page documents holds the expected value
   (a best time, a win counter, a daily streak, a solved date list).
3. **The reset** — New game / Shuffle / Play again clears the board, counters
   and message without breaking the stored record.
4. **Edge cases** — a restart fired inside the "next round" delay, extra input
   after a win, the final move of a board, and timer-driven rounds.

Data the page deliberately hides (a crossword answer, a Sudoku solution, a
historical year) is read from the page's own source or from the documented
`MGSudoku.last.snapshot()` API rather than being duplicated in the harness, so
the tests follow the games when their content changes.

Timed games (Quick Sums, Missing Number, Sort Bins) run with `setInterval`
accelerated by 12× for the scenario only — the game code is untouched.

## CI

`.github/workflows/qa.yml` runs both halves on every push to `main` and every
pull request, in two jobs:

- **static** — `check-site.mjs` (which now includes the thin-page, duplicate
  and sitemap checks from `check-content.mjs`), `check-i18n.mjs`, then
  `build-pages.mjs` with
  `git diff --exit-code`, so a hand edit that drifts from `games-data.mjs` fails
  the build instead of shipping. It also asserts the OG cards are present.
- **browser** — `win-paths.mjs` against the Chrome already installed on the
  `ubuntu-latest` image (`CHROME_PATH=/usr/bin/google-chrome`), then
  `build-locales.mjs --check`, which re-renders all 187 static localized pages
  and fails when one no longer matches what the build would write. That is the
  generated-content guard for the localized copies, the counterpart of the
  `git diff --exit-code` step on the English pages.

A weekly run is scheduled for Monday 06:00 UTC (`schedule` in the workflow).
Nothing in the repository changes between pushes, but the runner image does:
the localized-page guard compares serialised HTML byte for byte, so a Chrome or
font update can make all 187 pages differ at once. The scheduled run surfaces
that on a known morning instead of on an unrelated release.

No dependencies are installed, no browser is downloaded and no service is
called, so the workflow costs nothing beyond the runner minutes.

## Generated content

The ten category pages (`/games/memory-games/` and friends), the related-game
block on every game page, and each page's `og:image` come from
`tools/content/games-data.mjs`. Edit that file, not the generated HTML, then run
`build-pages.mjs`; `check-site.mjs` compares the output back to the data.

## Known gaps

- **Localization numbers**: the mechanical audit compares numerals, not number
  words, because compound numerals (`vingt-six`, `sechsundzwanzig`) and
  inflected forms do not tokenise reliably across 17 languages. Bullets that
  spell a number out (`six tries`, `ten clues`) are still checked by hand; the
  digit, difficulty and `mg-`-key checks are automated.
- **Remaining English content**: the generated "More in …" blocks, the hub's
  game blurbs and the `class="tag"` chips are English in every language, as are
  the guide and blog articles by design (the localized surface is the homepage,
  the hub, the ten shelves and the 30 game pages). They are reported as
  coverage notes; labels, counters, standfirsts and script-written button text
  are localized and checked.
- **Status lines**: games still write status messages in English and rely on the
  status dictionary. A new English status line with no matching key is logged
  as `[i18n] untranslated status:` in the console, but `check-i18n.mjs` only
  checks keys that already exist, so add the key when you add a message.
- **Merge Up**: score growth, best record and reset are covered, but reaching
  2048 needs a far longer game than a test run allows, so that banner is
  reviewed by hand rather than driven.
- The scenarios drive headless Chrome at 1280×900. Layout and touch behaviour
  are checked by eye, not here.
- A scenario passing means the game's logic and storage are correct; it is not
  a substitute for playing the game.

## Adding a scenario

Add an entry to `scenarios` in `win-paths.mjs`:

```js
add({
  id: "my-game",
  name: "My Game: description of the win",
  path: "/games/my-game.html",
  drive: () => `
  const q = __qa;
  // play the game with q.clickSel / q.key / q.set
  return { ok: theWinHappened && storageMatches, detail: "..." };
`
});
```

`drive` returns the body of an async function evaluated inside the page. The
`__qa` helper (in `lib.mjs`) provides `sleep`, `until`, `q`, `qa`, `txt`,
`click`, `clickSel`, `set`, `select`, `key`, `ls` and `storage`.
