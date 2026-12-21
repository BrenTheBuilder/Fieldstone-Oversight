// Counts a page view on Fieldstone's own server (no cookies, no personal data; see the privacy policy).
(function () {
  try {
    if (navigator.webdriver) return;
    var u = 'https://fieldstone-oversight-production.up.railway.app/api/visit';
    var d = JSON.stringify({ p: location.pathname, q: location.search, r: document.referrer || '' });
    if (navigator.sendBeacon) navigator.sendBeacon(u, new Blob([d], { type: 'text/plain' }));
    else fetch(u, { method: 'POST', body: d, mode: 'no-cors', keepalive: true });
  } catch (e) { /* never break the page */ }
})();
