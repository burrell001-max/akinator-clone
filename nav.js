/* Remove the old third-party service worker, but only one whose script URL
   ends in /sw.js. Other service workers on the origin stay registered. */
(function () {
  'use strict';
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.getRegistrations().then(function (regs) {
      regs.forEach(function (reg) {
        var workers = [reg.active, reg.waiting, reg.installing];
        var isOld = workers.some(function (w) {
          return w && /\/sw\.js(?:[?#]|$)/.test(w.scriptURL || '');
        });
        if (isOld) reg.unregister();
      });
    }).catch(function () {});
  }
})();

/* Footer "Ad choices" link: reopen Google's consent message. */
(function () {
  'use strict';
  document.addEventListener('click', function (e) {
    var link = e.target && e.target.closest ? e.target.closest('[data-ad-choices]') : null;
    if (!link) return;
    e.preventDefault();
    var gfc = window.googlefc = window.googlefc || {};
    gfc.callbackQueue = gfc.callbackQueue || [];
    if (typeof gfc.showRevocationMessage === 'function') {
      gfc.callbackQueue.push(gfc.showRevocationMessage);
    } else {
      gfc.callbackQueue.push({
        CONSENT_API_READY: function () {
          if (typeof gfc.showRevocationMessage === 'function') gfc.showRevocationMessage();
        }
      });
    }
  });
})();
