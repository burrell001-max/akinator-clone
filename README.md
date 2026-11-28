# MindGenie AI — mindgenieai.xyz

The 50-character guessing game, its character guides, and the engine that answers a round.

## Layout

- `index.html` and the other `.html` files — the static site, published by GitHub Pages from `main`
- `site-theme.css`, `guide.css`, `i18n.js` — shared styling and the language menu
- `main.py`, `feedback.py` — the guessing engine and its JSON endpoints (`/start-game`, `/submit-answer`, `/feedback`, plus the token-guarded `/feedback/health` and `/feedback/export`), deployed separately using `Procfile` and `requirements.txt`; the browser calls it at `https://akinator-clone-0uf6.onrender.com`
- `tools/feedback/export.py` — copies the stored ratings out as JSON Lines; standard library only, so it runs in a Render shell
- `tests/` — the learning gate as standard-library `unittest` tests, run by CI with `python -m unittest discover -s tests`
- `sitemap.xml`, `robots.txt`, `ads.txt`, `llms.txt` — crawler and ad-serving files
- `de/`, `ja/`, `ar/` … — generated static localized arcade pages; never edit them by hand (see below)

## Where the ratings live

`/feedback` keeps one row per round: what the genie guessed, whether it was
right, and — when the player corrects it — who they actually meant. That table
is the only record of where the engine fails, so it is the one file here whose
loss actually costs something.

`feedback.py` resolves its database in this order:

1. `FEEDBACK_DB_PATH`, when set;
2. `/var/data/feedback.db`, when that directory exists (a Render persistent disk);
3. `feedback.db` beside the code — which Render wipes on every deploy and every
   spin-down, and which logs a warning at boot precisely because it is a last
   resort rather than a sensible default.

Both read routes are closed unless `FEEDBACK_EXPORT_TOKEN` is set; while it is
unset they answer 404, so an unconfigured deployment exposes nothing.

| Route | Returns |
| --- | --- |
| `GET /feedback/health` | the `path` the running process is writing to, whether it is `durable`, the row count, and the oldest and newest timestamps |
| `GET /feedback/export` | every row as JSON Lines, with `X-Feedback-Path`, `X-Feedback-Durable` and `X-Feedback-Rows` headers |
| `GET /feedback/gaps` | characters players named that the roster does not contain, most-named first |

Both take `X-Export-Token: <FEEDBACK_EXPORT_TOKEN>`:

```bash
curl -sS -H "X-Export-Token: $TOKEN" \
  https://akinator-clone-0uf6.onrender.com/feedback/health
curl -sS -H "X-Export-Token: $TOKEN" \
  https://akinator-clone-0uf6.onrender.com/feedback/export \
  -o "feedback-$(date +%F).jsonl"
```

`health` is the only way to answer “where is the database, really”, because the
path comes from the host's environment and not from this repository. Export
before the first deploy that moves the path: a deploy replaces the container,
and whatever an ephemeral path held goes with it.

`tools/feedback/export.py` does the same against a copy of the file — read-only,
so an export can never rewrite or create a database — and writes
`data/feedback/feedback-YYYY-MM-DD.jsonl`, which is git-ignored:

```bash
python tools/feedback/export.py --db /path/to/feedback.db
```

### What learning does with them

A rating carries the answers the round was played with, because those answers
are the evidence: they say which traits the player meant. A wrong guess is
acted on once **three separate sessions** report the same guessed → actual pair,
and only for a character already in the roster: the engine then adopts the
consensus of the answers those rounds covered, once per pair, and later sessions
of the same pair move nothing. A correct rating is verified by nobody, so it
moves the profile by a quarter instead of rewriting it.

The result lives in `learned_traits`; `_profiles()` in `main.py` merges it over
`CHARACTERS` when a session's pool is built, so a correction reaches the next
round and survives a restart. `GET /feedback/health` reports `learned_traits`,
`corrections_applied` and `roster_gaps`, which is how you see it happening.
Corrections are anchored to the guess the server actually made — a client cannot
invent a pair it never played — and a name the roster does not contain is stored
in `roster_gaps` and served by `GET /feedback/gaps`, because that is somebody
the genie could never have guessed: a content backlog, not a trait error. Names
are matched against the roster ignoring case, so a player typing `batman` still
corrects Batman.

### Render, by hand

Disks and variables belong to the service on Render, not to this repository, so
these steps stay manual and in this order:

1. **Shell**, on the instance that is serving now, *before* any deploy — copy
   out whatever the old path already holds:

   ```bash
   python -c "import sqlite3,os;p=os.environ.get('FEEDBACK_DB_PATH') or 'feedback.db';print('\n'.join(map(str,sqlite3.connect(p).execute('select * from feedback'))))"
   ```

   “no such table” means nothing has been stored there since the last restart,
   so there is nothing to lose. A redeploy before this step is what destroys
   the rows, because the container is replaced.
2. **Disks** → *Add Disk*, mount path `/var/data`; 1 GB is far more than this
   table will ever need. Render attaches disks to paid instance types, so there
   is no free-tier disk: the free instance has to become Starter first.
3. **Environment** → `FEEDBACK_DB_PATH=/var/data/feedback.db`, and
   `FEEDBACK_EXPORT_TOKEN` set to a long random string kept in a password
   manager — never in this repository.
4. Deploy, then `GET /feedback/health`. It must report
   `"path": "/var/data/feedback.db"` and `"durable": true`; a `false` there means
   the variable or the mount is wrong, and the deploy log warns about it too.

If a paid disk is not wanted, this table moves to Postgres with the same columns
and `DATABASE_URL` in place of `FEEDBACK_DB_PATH`, but that is a larger change
than the site needs today — the schema and the poisoning-resistant rule in
`learn_from_feedback` are written to survive it.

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

## Measurement

Two tools, deliberately split by what each is good at.

**Google Analytics 4** (`G-XV64DRRJGD`, home page) keeps the detailed stream it
already had: `theme_picker_opened`, `theme_selected`, `game_started`,
`game_completed` with `questions_asked`, `guess_rating`, `share_click`,
`language_selected`. Those names and their fixed values are what the privacy and
cookie policies describe.

**GoatCounter** counts the funnel, with three names and no values, defined in
`/track.js`:

| Event | Fires when | Pages |
| --- | --- | --- |
| `game-opened` | Play is pressed on the home page, or the first press lands inside `main` on an arcade page | home, 30 arcade games |
| `round-started` | A theme is picked and the first question is requested | home |
| `round-finished` | The genie makes its guess | home |

`round-*` is wired where a round has one definition. The arcade games each
define a round differently (a 60-second sprint, a crossword, a Sudoku board),
so they report `game-opened` only, and their per-game breakdown comes from
GoatCounter pageviews rather than from events. `window.mgTrack()`-style calls
can be added to a game when its own round boundary is wired.

`/track.js` also loads GoatCounter's counter script, so those 30 arcade pages
report pageviews where before only the home page did. Total pageviews step up
from the deploy that shipped this: that is the arcade arriving in `Paths`, not
home-page traffic changing, and those rows are what make the per-game breakdown
possible. Compare periods from that date forward.

The two tools never share an event name, so nothing is counted twice, and
neither is ever handed text from the game. `/track.js` sends nothing from
`localhost`, `file:` URLs or a headless browser (`navigator.webdriver`), so the
localized-page build and the QA runs cannot pollute the dashboard.

Reading it: in GoatCounter, events appear as their own paths alongside pageviews,
and the drop-off between the three is the number worth watching.

### Search Console, by hand

No credentials live in this repository, so these stay manual, once a month and
after any large content change:

1. **Sitemaps** → submit `https://mindgenieai.xyz/sitemap.xml`, then read the
   *Discovered URLs* against the 310 the file currently lists. A number below
   that means URLs are being dropped, not just delayed.
2. **Pages** → filter *Page indexing* by `Discovered – currently not indexed`.
   For any `/xx/` cluster with the same count for two months, the translations
   are the problem, not the crawl budget.
3. **Pages** → check *Alternate page with proper canonical tag* and *Duplicate,
   Google chose different canonical*. This is where a `?lang=` view competing
   with its `/xx/` static copy shows up.
4. **Page indexing** → *Crawled – currently not indexed* on the editorial pages
   says thin, so deepen before translating.
5. **Performance** → group by country and filter to one query family (for
   example “20 questions”). The countries with impressions but no `/xx/`
   coverage are the translation backlog, in priority order.
6. **Experience → Core Web Vitals** → confirm the mobile bucket is still green
   after any ad change; the CLS budget is enforced locally by `check-cls.mjs`.
