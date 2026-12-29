import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';
import { openDb } from '../server/db.js';
import { cleanPath, metrics, recordVisit, source, initVisits } from '../server/visits.js';

const quiet = { warn() {}, error() {}, log() {} };
const UA = 'Mozilla/5.0 (iPhone) Safari';

function serve(metricsToken = 'tok-123') {
  const pub = mkdtempSync(join(tmpdir(), 'fs-pub-'));
  writeFileSync(join(pub, 'index.html'), 'ok');
  const db = openDb(':memory:');
  const app = createApp({ stripe: null, db, mailer: { configured: false }, log: quiet,
    config: { publicDir: pub, siteUrl: 'https://site.test', downloadDir: pub, purchasesEnabled: false, prices: {}, metricsToken } });
  return new Promise((r) => { const s = app.listen(0, () => r({ base: `http://127.0.0.1:${s.address().port}`, db,
    close: () => { s.close(); s.closeAllConnections(); } })); });
}

const beacon = (base, body, { origin = 'https://fieldstoneoversight.com', ua = UA } = {}) =>
  fetch(`${base}/api/visit`, { method: 'POST', headers: { 'content-type': 'text/plain', origin, 'user-agent': ua }, body: JSON.stringify(body) });

test('a person counts once a day; pages, sources and views add up', () => {
  const db = openDb(':memory:');
  const salt = initVisits(db);
  const now = new Date();
  recordVisit(db, { salt, ip: '1.1.1.1', ua: UA, path: '/services.html', search: '', referrer: 'https://www.linkedin.com/feed', now });
  recordVisit(db, { salt, ip: '1.1.1.1', ua: UA, path: '/services', search: '', referrer: '', now });
  recordVisit(db, { salt, ip: '1.1.1.1', ua: UA, path: '/', search: '', referrer: '', now });
  recordVisit(db, { salt, ip: '2.2.2.2', ua: UA, path: '/', search: '?utm_source=Nextdoor', referrer: '', now });
  const m = metrics(db, 30);
  assert.deepEqual(m.daily.map((d) => [d.views, d.visitors]), [[4, 2]]);
  assert.deepEqual(m.pages.find((p) => p.path === '/services'), { path: '/services', views: 2, visitors: 1 });
  assert.deepEqual(m.sources.map((s) => s.source).sort(), ['linkedin', 'nextdoor']);
  assert.equal(initVisits(db), salt);                       // the salt is kept, so a restart doesn't double count
});

test('paths and sources are cleaned', () => {
  assert.equal(cleanPath('/index.html'), '/');
  assert.equal(cleanPath('/download/abcDEF123'), '/download/:token');
  assert.equal(source('', 'https://fieldstoneoversight.com/about'), 'direct');
  assert.equal(source('', 'not a url'), 'direct');
});

test('beacons count only from our own pages and real browsers; metrics need the token', async () => {
  const s = await serve();
  try {
    assert.equal((await beacon(s.base, { p: '/', r: '' })).status, 204);
    await beacon(s.base, { p: '/' }, { origin: 'https://evil.example' });
    await beacon(s.base, { p: '/' }, { ua: 'Googlebot/2.1' });
    await beacon(s.base, { p: '/' }, { origin: '' });
    assert.equal((await fetch(`${s.base}/api/metrics`)).status, 404);
    assert.equal((await fetch(`${s.base}/api/metrics`, { headers: { 'x-metrics-token': 'wrong-1' } })).status, 404);
    const m = await (await fetch(`${s.base}/api/metrics?days=7`, { headers: { 'x-metrics-token': 'tok-123' } })).json();
    assert.equal(m.daily[0].visitors, 1);
    assert.equal(m.daily[0].views, 1);
  } finally { s.close(); }
});

test('no token configured: metrics stay hidden', async () => {
  const s = await serve('');
  try { assert.equal((await fetch(`${s.base}/api/metrics`, { headers: { 'x-metrics-token': '' } })).status, 404); }
  finally { s.close(); }
});

test('metrics carry an order-health summary with no emails', () => {
  const db = openDb(':memory:');
  initVisits(db);
  const add = db.prepare("INSERT INTO orders (session_id, slug, status, amount, email, created_at, paid_at, emailed_at) VALUES (?, 's', ?, ?, 'a@b.co', datetime('now', ?), ?, ?)");
  add.run('s1', 'paid', 2900, '-1 day', new Date().toISOString(), 'x');
  add.run('s2', 'pending', 2900, '-3 hours', null, null);
  add.run('s3', 'flagged', 2900, '-1 day', null, null);
  add.run('s4', 'paid', 4900, '-2 hours', '2026-01-01 00:00:00', null);
  const o = metrics(db, 30).orders;
  assert.equal(o.paid.n, 2);
  assert.equal(o.paid.cents, 7800);
  assert.equal(o.stale_pending, 1);
  assert.equal(o.flagged, 1);
  assert.equal(o.unsent, 1);
  assert.ok(!JSON.stringify(o).includes('@'));
});
