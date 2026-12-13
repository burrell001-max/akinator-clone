/* The one place the "this page is in English" sentence is written down.

   The category pages, the guides and the blog are written in English only. A
   visitor who chooses German on the home page and then opens a guide from
   search meets English with no warning, so every one of those pages loads this
   file and it writes the note in the visitor's language.

   window.EN_ONLY_NOTE holds the sentence in all eighteen languages, English
   included. It is the only copy: the homepage dictionary (home-i18n.js) points
   its enOnlyNote values at these entries instead of repeating the text, so a
   wording change is made once, here.

   The tag decides what the file does:
     <script src="/en-note.js"></script>                 data only (homepage)
     <script src="/en-note.js" data-en-note></script>    also write the note

   The language order is the home page's: ?lang=, then the saved choice
   ("mindgenie_lang", shared with the arcade), then the browser's preference.
   English is skipped, because the note says nothing on an English page.

   The script is a plain synchronous tag at the end of <body>, so the note is
   in the layout before the first paint instead of pushing the article down.

   The paragraph is styled inline on purpose: these pages carry three different
   stylesheets (the sky theme, the guide card and the site theme), and the note
   has to read correctly on all of them. */
window.EN_ONLY_NOTE = {
  en: "These guides and posts are in English.",
  ar: "هذه الأدلة والمقالات باللغة الإنجليزية.",
  de: "Diese Anleitungen und Beiträge sind auf Englisch.",
  es: "Estas guías y estos artículos están en inglés.",
  fa: "این راهنماها و نوشته‌ها به انگلیسی هستند.",
  fr: "Ces guides et ces articles sont en anglais.",
  he: "המדריכים והמאמרים האלה באנגלית.",
  id: "Panduan dan artikel ini dalam bahasa Inggris.",
  it: "Queste guide e questi articoli sono in inglese.",
  ja: "このガイドと記事は英語です。",
  ko: "이 안내와 글은 영어로 되어 있습니다.",
  nl: "Deze gidsen en artikelen zijn in het Engels.",
  pl: "Te poradniki i artykuły są po angielsku.",
  pt: "Estes guias e artigos estão em inglês.",
  ru: "Эти руководства и статьи на английском языке.",
  tr: "Bu rehberler ve yazılar İngilizce.",
  vi: "Các hướng dẫn và bài viết này bằng tiếng Anh.",
  zh: "这些指南和文章是英文的。"
};

(function () {
  /* Only the pages that ask for the note run this half. The homepage loads the
     file for the sentences alone, and it already prints them through its own
     dictionary. */
  var tag = typeof document !== "undefined" ? document.currentScript : null;
  if (!tag || !tag.hasAttribute("data-en-note")) return;

  var NOTE = window.EN_ONLY_NOTE;
  var RTL = { ar: 1, he: 1, fa: 1 };

  function fromQuery() {
    try {
      return String(new URLSearchParams(location.search).get("lang") || "").slice(0, 2).toLowerCase();
    } catch (error) {
      return "";
    }
  }

  function fromStorage() {
    try {
      return String(localStorage.getItem("mindgenie_lang") || "").slice(0, 2).toLowerCase();
    } catch (error) {
      return "";
    }
  }

  function fromBrowser() {
    var list = navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || "en"];
    for (var i = 0; i < list.length; i++) {
      var code = String(list[i]).slice(0, 2).toLowerCase();
      if (NOTE[code] && code !== "en") return code;
    }
    return "";
  }

  /* An explicit choice is final, English included: a visitor who picked English
     on the home page is not overruled by a German browser. Only when there is
     no choice at all does the browser language decide. */
  function language() {
    var query = fromQuery();
    if (NOTE[query]) return query;
    var saved = fromStorage();
    if (NOTE[saved]) return saved;
    return fromBrowser();
  }

  var code = language();
  if (!code || code === "en") return;

  var heading = document.querySelector("article h1, main h1, h1");
  if (!heading) return;

  var note = document.createElement("p");
  note.className = "en-note";
  note.lang = code;
  if (RTL[code]) note.dir = "rtl";
  note.textContent = NOTE[code];
  note.style.cssText = "font-size:.85rem;line-height:1.6;margin:0 0 14px;opacity:.8";

  /* Under the heading, and under the byline, date, lede or intro when the page
     has one: the note tells the visitor what the text below is, so it goes
     after the text that introduces it, not between the title and its writer. */
  var anchor = heading;
  var next = heading.nextElementSibling;
  while (next && next.matches && next.matches(".kicker, .byline, .updated, .intro, .lede")) {
    anchor = next;
    next = next.nextElementSibling;
  }
  anchor.insertAdjacentElement("afterend", note);
})();
