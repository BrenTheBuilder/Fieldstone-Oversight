// First-party visit counts (operator 2026-12-20: "add visitor counter"). No cookies and no personal data: a visitor is
// a salted hash of (day, IP, user agent) kept only until the next day, so a person counts once a day. The public site
// (GitHub Pages) reports page views with a beacon (public/visit.js); the brain reads totals from /api/metrics with
// its own token (METRICS_TOKEN). Counts only.
import { createHash, randomBytes } from 'node:crypto';

const BOTS = /bot|crawl|spider|slurp|preview|facebookexternalhit|embedly|curl|python-requests|httpx|headless|lighthouse|monitor|uptime|wget|go-http/i;
const OWN = new Set(['fieldstoneoversight.com', 'www.fieldstoneoversight.com', 'fieldstone-oversight-production.up.railway.app']);
const ALIASES = {
  't.co': 'x.com', 'instagram.com': 'instagram', 'facebook.com': 'facebook', 'linkedin.com': 'linkedin', 'lnkd.in': 'linkedin',
  'threads.net': 'threads', 'youtube.com': 'youtube', 'tiktok.com': 'tiktok', 'google.com': 'google', 'bing.com': 'bing',
  'duckduckgo.com': 'duckduckgo', 'reddit.com': 'reddit', 'nextdoor.com': 'nextdoor',
};

export function initVisits(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS site_seen (day TEXT NOT NULL, vid TEXT NOT NULL, path TEXT NOT NULL, PRIMARY KEY (day, vid, path));
    CREATE TABLE IF NOT EXISTS site_visits (day TEXT NOT NULL, path TEXT NOT NULL, views INTEGER NOT NULL DEFAULT 0,
      visitors INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, path));
    CREATE TABLE IF NOT EXISTS site_sources (day TEXT NOT NULL, source TEXT NOT NULL, visitors INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, source));
    CREATE TABLE IF NOT EXISTS site_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  let row = db.prepare("SELECT value FROM site_settings WHERE key = 'visit_salt'").get();
  if (!row) {
    db.prepare("INSERT OR IGNORE INTO site_settings (key, value) VALUES ('visit_salt', ?)").run(randomBytes(32).toString('hex'));
    row = db.prepare("SELECT value FROM site_settings WHERE key = 'visit_salt'").get();
  }
  return row.value;
}

export function isOwnOrigin(origin) {
  try { return OWN.has(new URL(origin).hostname.toLowerCase()); } catch { return false; }
}

export function countable(ua) {
  return Boolean(ua) && !BOTS.test(ua);
}

export function source(search, referrer) {
  let utm = '';
  try { const q = new URLSearchParams(search || ''); utm = (q.get('utm_source') || q.get('ref') || '').trim().toLowerCase(); } catch { /* ignore */ }
  if (utm) return utm.slice(0, 40);
  let host = '';
  try { host = new URL(referrer).hostname.toLowerCase(); } catch { return 'direct'; }
  if (!host || OWN.has(host)) return 'direct';
  for (const p of ['www.', 'm.', 'l.', 'lm.']) if (host.startsWith(p)) host = host.slice(p.length);
  return (ALIASES[host] || host).slice(0, 60);
}

export function cleanPath(path) {
  let p = String(path || '/').split('?')[0].split('#')[0];
  p = p.replace(/\.html$/, '').replace(/\/index$/, '/').replace(/\/+$/, '') || '/';
  if (!p.startsWith('/')) p = '/' + p;
  return p.replace(/\/download\/[^/]+/, '/download/:token').replace(/[^\w\-/.:]/g, '').slice(0, 80) || '/';
}

export function recordVisit(db, { salt, ip, ua, path, search, referrer, now = new Date() }) {
  const day = now.toISOString().slice(0, 10);
  const vid = createHash('sha256').update(`${salt}|${day}|${ip}|${ua}`).digest('hex').slice(0, 16);
  const p = cleanPath(path);
  const newPage = db.prepare('INSERT OR IGNORE INTO site_seen (day, vid, path) VALUES (?, ?, ?)').run(day, vid, p).changes;
  const newDay = db.prepare("INSERT OR IGNORE INTO site_seen (day, vid, path) VALUES (?, ?, '*')").run(day, vid).changes;
  db.prepare('INSERT INTO site_visits (day, path, views, visitors) VALUES (?, ?, 1, ?) ON CONFLICT (day, path) DO UPDATE SET '
    + 'views = views + 1, visitors = visitors + excluded.visitors').run(day, p, newPage);
  if (newDay) {
    db.prepare('INSERT INTO site_sources (day, source, visitors) VALUES (?, ?, 1) ON CONFLICT (day, source) DO UPDATE SET '
      + 'visitors = visitors + 1').run(day, source(search, referrer));
  }
  const yesterday = new Date(now.getTime() - 86400000).toISOString().slice(0, 10);
  db.prepare('DELETE FROM site_seen WHERE day < ?').run(yesterday);
}

export function metrics(db, days = 30) {
  const n = Math.max(1, Math.min(Number(days) || 30, 365));
  const since = new Date(Date.now() - (n - 1) * 86400000).toISOString().slice(0, 10);
  const daily = db.prepare('SELECT v.day AS day, SUM(v.views) AS views, COALESCE((SELECT SUM(visitors) FROM site_sources o '
    + 'WHERE o.day = v.day), 0) AS visitors FROM site_visits v WHERE v.day >= ? GROUP BY v.day ORDER BY v.day').all(since);
  const pages = db.prepare('SELECT path, SUM(views) AS views, SUM(visitors) AS visitors FROM site_visits WHERE day >= ? '
    + 'GROUP BY path ORDER BY 2 DESC LIMIT 25').all(since);
  const sources = db.prepare('SELECT source, SUM(visitors) AS visitors FROM site_sources WHERE day >= ? GROUP BY source '
    + 'ORDER BY 2 DESC LIMIT 20').all(since);
  const plain = (rows) => rows.map((r) => ({ ...r }));
  return { daily: plain(daily), pages: plain(pages), sources: plain(sources), orders: orderSummary(db, since) };
}

// Order health for the owner's brain (2026-12-29): counts and amounts only, never an email or a session id.
// stale_pending: checkouts started over an hour ago that never completed or expired (a missed webhook);
// unsent: paid orders whose download email never went out.
export function orderSummary(db, since) {
  const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'orders'").get();
  if (!has) return null;
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  return {
    paid: one("SELECT COUNT(*) AS n, COALESCE(SUM(amount), 0) AS cents FROM orders WHERE status = 'paid' AND date(created_at) >= ?", since),
    failed: one("SELECT COUNT(*) AS n FROM orders WHERE status = 'failed' AND date(created_at) >= ?", since).n,
    flagged: one("SELECT COUNT(*) AS n FROM orders WHERE status = 'flagged'").n,
    stale_pending: one("SELECT COUNT(*) AS n FROM orders WHERE status = 'pending' AND created_at < datetime('now', '-1 hour') AND created_at > datetime('now', '-2 days')").n,
    unsent: one("SELECT COUNT(*) AS n FROM orders WHERE status = 'paid' AND emailed_at IS NULL AND paid_at < datetime('now', '-15 minutes')").n,
    last_paid_at: (one("SELECT MAX(paid_at) AS t FROM orders WHERE status = 'paid'") || {}).t || null,
  };
}
