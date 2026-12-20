# MindGenieAI SEO / GEO and mobile performance notes

Tracking folder for mindgenieai.xyz only. It is separate from the keyguard-pro.xyz project.

## 2026-12-19 — Mobile speed, About page entity data, Games Hub title

### 1. Homepage mobile speed (index.html)

- Deferred all bottom scripts: `track.js`, `langs.js`, `i18n.js`, `faq-i18n.js`,
  `en-note.js`, `home-i18n.js`, `games/games-shelf.js` (about 325 KB of
  parser-blocking JS). Order and behavior are unchanged.
- The inline game script now runs on `DOMContentLoaded`, after the deferred
  dictionaries. Game logic is unchanged.
- The arcade shelf dictionaries (`games/i18n-slugs.js`, `games/i18n-data-a/b/c.js`,
  `games/i18n-shelf.js`, about 115 KB) load only in non-English views, after the
  deferred scripts finish. An English page skips them. A language switch loads
  them on demand and re-renders the shelf.
- Inlined `games/games-shelf.css` (7.5 KB) into the main inline stylesheet and
  removed its link tag. `games/ribbon.css` (3.3 KB) stays linked because the QA
  contract requires its link tag. The `games-shelf.css` file stays in the repo
  because `check-i18n.mjs` reads it.
- The Adsterra ad (`bicea.org`, key `80f8ecfe65bdaec284fcc1ec17ad9195`) loads in
  its own iframe when the slot nears the viewport. It no longer blocks parsing
  and cannot write into the homepage document.
- Google AdSense, Google Analytics and GoatCounter tags are unchanged.

### 2. About page (about.html)

- Added a "Who Runs MindGenieAI" section: Kent Williams as the independent
  creator and developer, what MindGenieAI is, how the Q&A game works, how the
  Games Hub games work, and the contact path (`hello@mindgenieai.xyz` and the
  contact page).
- Added Organization + Person JSON-LD in `<head>`. No street address is included.

### 3. Games Hub title (games/index.html)

- Changed `<title>`, `og:title` and `twitter:title` to
  `MindGenieAI Games Hub - Brain, Word, Number & Puzzle Games`.
- The H1 and layout are unchanged.

### Files changed

| File | Before | After |
| --- | --- | --- |
| `index.html` | 147,915 bytes | 157,596 bytes |
| `about.html` | 12,951 bytes | 15,251 bytes |
| `games/index.html` | 31,754 bytes | 31,764 bytes |
| `games/i18n-shelf.js` | 4,868 bytes | 4,993 bytes |
| `seo-notes/README.md` | new | — |

### Checks (2026-12-20)

- `node tools/qa/check-site.mjs`: 0 problems.
- `node tools/qa/check-cls.mjs --only=/`: 0 failures (static contract).
- `node tools/qa/check-i18n.mjs`: localization ok.
- `node tools/qa/check-mobile.mjs`: 51 pages at 360px, 0 failures.
- Lighthouse mobile (simulated throttling) on `/`, same local server with gzip:

| Version | Performance | LCP | TBT | Speed Index | CLS | Observed load |
| --- | --- | --- | --- | --- | --- | --- |
| Before (HEAD) | 48 | 5.8 s | 3,870 ms | 3.1 s | 0.001 | 3.4 s |
| After (working tree) | 70 | 3.1 s | 1,200 ms | 1.8 s | 0 | 1.6 s |

- Notes: the 5.8 s LCP on the old version matches the reported ~5.7 s mobile
  load issue. The new version cuts LCP by 2.7 s and TBT by 2.7 s. The live site
  still serves the old files, so it keeps the old numbers until this change is
  deployed. The lazy Adsterra iframe does not load during a Lighthouse run
  because the page is never scrolled to the ad slot.

### Not changed

- The keyguard-pro.xyz project (KeyGuard-Pro folder) is untouched.
