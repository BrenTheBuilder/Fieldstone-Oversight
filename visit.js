// Counts a page view on Fieldstone's own server (no cookies, no personal data; see the privacy policy).
// Human-only (2026-12-30): sent once, after 4 s on screen or a scroll/tap, never from automated browsers.
(function () {
  try {
    if (navigator.webdriver) return;
    var u = 'https://fieldstone-oversight-production.up.railway.app/api/visit', sent = false;
    function send() {
      if (sent) return; sent = true;
      try {
        var d = JSON.stringify({ p: location.pathname, q: location.search, r: document.referrer || '' });
        if (navigator.sendBeacon) navigator.sendBeacon(u, new Blob([d], { type: 'text/plain' }));
        else fetch(u, { method: 'POST', body: d, mode: 'no-cors', keepalive: true });
      } catch (e) { /* never break the page */ }
    }
    ['scroll', 'pointerdown', 'keydown', 'touchstart'].forEach(function (ev) {
      addEventListener(ev, send, { once: true, passive: true });
    });
    setTimeout(function () { if (document.visibilityState === 'visible') send(); }, 4000);
  } catch (e) { /* never break the page */ }
})();
