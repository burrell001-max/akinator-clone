/* Funnel events for GoatCounter — /track.js
 *
 * Three fixed event names, and nothing else:
 *
 *   game-opened     the player reached a game and touched it
 *   round-started   a round actually began
 *   round-finished  the round resolved
 *
 * GoatCounter events carry no parameters, so the name is the whole datum. The
 * per-game breakdown comes from GoatCounter's own pageviews; these events
 * answer the question pageviews cannot, which is how many of the people who
 * arrived actually played, and how many of those finished.
 *
 * This file talks to GoatCounter only. Google Analytics keeps its own, richer
 * event names (game_started, game_completed, guess_rating, share_click) on the
 * home page, so the two tools are never handed duplicate names for the same
 * moment. Nothing typed into a game — a character, an answer, a correction —
 * can reach this file: it takes a fixed name and no values, and GoatCounter
 * sets no cookie.
 *
 * Loaded as a plain script, before the game's inline code, so mgTrack() is
 * defined by the time a handler can call it. All calls are wrapped: on a page
 * where this file failed to load the game must still play.
 */
(function () {
  "use strict";

  var ENDPOINT = "https://mindgenie.goatcounter.com/count";
  var queue = [];
  var loading = false;
  var opened = false;

  /* Builds, QA runs and local previews render these pages in headless Chrome;
     counting those would put automation in the dashboard. GoatCounter ignores
     local hosts on its own, but the build server is a local origin and the
     guard is cheaper than trusting that. */
  function shouldSkip() {
    if (navigator.webdriver) return true;
    if (location.protocol === "file:") return true;
    if (/[?&]mg_qa=1/.test(location.search)) return true;
    var host = location.hostname;
    return !host || host === "localhost" || host === "127.0.0.1" || host === "::1" || /\.local$/.test(host);
  }

  function flush() {
    var counter = window.goatcounter;
    if (!counter || typeof counter.count !== "function") return;
    while (queue.length) {
      var name = queue.shift();
      try { counter.count({ path: name, title: name, event: true }); } catch (error) {}
    }
  }

  /* Late and non-blocking: the counter has never been part of first paint, and
     these events are only interesting once the page is in front of someone. A
     call that arrives before the script does waits in the queue. */
  function load() {
    if (loading || shouldSkip()) return;
    loading = true;
    /* Every page now carries the site's own GoatCounter tag in its head, so the
       library is already there or on its way. Loading it again would send a
       second pageview for the same visit, so reuse that tag and only wait for
       its load before flushing the queued events. */
    var tag = document.querySelector("script[data-goatcounter]");
    if (tag) {
      if (window.goatcounter && typeof window.goatcounter.count === "function") flush();
      else tag.addEventListener("load", flush);
      return;
    }
    var script = document.createElement("script");
    script.async = true;
    script.setAttribute("data-goatcounter", ENDPOINT);
    script.src = "//gc.zgo.at/count.js";
    script.addEventListener("load", flush);
    document.head.appendChild(script);
  }

  function track(name) {
    if (!name || shouldSkip()) return;
    if (name === "game-opened") {
      if (opened) return;
      opened = true;
    }
    queue.push(name);
    load();
    flush();
  }

  /* Arcade games get game-opened for free: each one renders an aria-live
     #status line above its board, and a listing page renders none, so the
     presence of that element is what tells a game from a shelf. Firing on the
     first press rather than on load keeps the event distinct from the pageview.
     The home page calls mgTrack('game-opened') itself, from the Play button. */
  function watchPlayArea() {
    var board = document.getElementById("status") || document.querySelector("canvas, [data-mg-board]");
    if (!board) return;
    var area = board.closest("main") || document.body;

    function fire() {
      area.removeEventListener("pointerdown", fire, true);
      area.removeEventListener("keydown", fire, true);
      track("game-opened");
    }

    area.addEventListener("pointerdown", fire, true);
    area.addEventListener("keydown", fire, true);
  }

  window.mgTrack = track;

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", watchPlayArea);
  } else {
    watchPlayArea();
  }

  if (document.readyState === "complete") load();
  else window.addEventListener("load", load);
})();
