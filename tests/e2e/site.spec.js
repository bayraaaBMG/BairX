// End-to-end browser tests (Chromium · desktop / tablet / mobile) against the local static
// server + Firebase Emulator Suite seeded by e2e/seed.js. Production Firebase is blocked at
// the network layer — any attempt to reach it fails the test.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const BANKS = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'banks.json'), 'utf8')).banks;
const OWNER = { email: 'bbayraaa20@gmail.com', password: 'test-owner-pass' };
const USER = { email: 'tester@example.com', password: 'test-user-pass' };
const SHOTS = path.join(__dirname, '..', 'e2e-results', 'screens');
fs.mkdirSync(SHOTS, { recursive: true });

// Matched on the HOSTNAME only — emulator URLs carry these names in their path.
const PROD_HOSTS = /(^|\.)(firestore|identitytoolkit|securetoken|firebasestorage|firebaseinstallations|fcmregistrations)\.googleapis\.com$|cloudfunctions\.net$/;
const PROD_FIREBASE = (url) => { try { return PROD_HOSTS.test(new URL(String(url)).hostname); } catch (e) { return false; } };
// Third-party resources that may legitimately fail offline / be rate-limited; reported, not fatal.
const EXTERNAL_SOFT = /apis\.google\.com|images\.unsplash\.com|(tile|www)\.openstreetmap\.org|overpass-api|fonts\.(googleapis|gstatic)\.com|unpkg\.com|www\.google\.com\/images\/cleardot\.gif/;

test.beforeEach(async ({ page }, info) => {
  const problems = { console: [], pageerror: [], prod: [], http: [], soft: [] };
  info.problems = problems;
  await page.route(PROD_FIREBASE, (route) => { problems.prod.push(route.request().url()); route.abort(); });
  page.on('console', (m) => { if (m.type() === 'error') problems.console.push(m.text()); });
  page.on('pageerror', (e) => problems.pageerror.push(String(e)));
  page.on('response', (r) => {
    const u = r.url();
    // Emulator 4xx are not failures by themselves, but record them so a console "400" can be traced.
    if (r.status() >= 400 && /127\.0\.0\.1:(8080|9099|9199|5001)\//.test(u)) {
      info.annotations.push({ type: 'emulator-' + r.status(), description: r.request().method() + ' ' + u.slice(0, 200) });
      console.log('[emulator ' + r.status() + '] ' + info.title + ' ' + r.request().method() + ' ' + u.slice(0, 200));
      // A Firestore Listen long-poll whose session the emulator already dropped (after a
      // navigation) answers 400 — SDK transport noise, it reconnects by itself.
      if (r.status() === 400 && /:8080\/google\.firestore\.v1\.Firestore\/(Listen|Write)\/channel/.test(u)) problems.listen400 = (problems.listen400 || 0) + 1;
      else problems.emuOther = (problems.emuOther || 0) + 1;
    }
    if (r.status() >= 400 && !u.includes(':8080') && !u.includes(':9099') && !u.includes(':9199') && !u.includes(':5001')) {
      (EXTERNAL_SOFT.test(u) ? problems.soft : problems.http).push(r.status() + ' ' + u);
    }
  });
  page.on('requestfailed', (r) => {
    const u = r.url();
    if (PROD_FIREBASE(u)) return;
    // Firestore/Auth emulator long-poll channels are aborted on every navigation — normal.
    if (/127\.0\.0\.1:(8080|9099|9199|5001)\//.test(u) && /ERR_ABORTED/.test(r.failure()?.errorText || '')) return;
    (EXTERNAL_SOFT.test(u) ? problems.soft : problems.http).push('FAILED ' + (r.failure()?.errorText || '') + ' ' + u);
  });
  // Emulator mode (js/firebase-init.js) is switched on per tab session by ?emulator=1.
  await page.goto('/?emulator=1');
  await page.waitForFunction(() => window.BAIRX_EMULATOR === true);
});

test.afterEach(async ({}, info) => {
  const p = info.problems;
  // Known-benign console noise: blocked third-party trackers / favicon etc. are not expected here.
  // "Could not reach Cloud Firestore backend" is the SDK's 10-second emulator latency warning;
  // a real production attempt would show up in p.prod (blocked + recorded) instead.
  const ignore = (t) => /Failed to load resource: net::ERR_(INTERNET_DISCONNECTED|NAME_NOT_RESOLVED|CONNECTION)|unsplash|openstreetmap|overpass|Could not reach Cloud Firestore backend/i.test(t);
  // Ignore exactly as many "400 (Bad Request)" console lines as Listen-channel 400s were seen.
  let listen400 = p.listen400 || 0;
  const consoleErrors = p.console.filter((t) => !ignore(t)).filter((t) => {
    if (listen400 > 0 && /status of 400 \(Bad Request\)/.test(t)) { listen400--; return false; }
    return true;
  });
  if (p.soft.length) info.annotations.push({ type: 'external-soft-failures', description: p.soft.slice(0, 5).join(' | ') });
  expect.soft(p.prod, 'requests to PRODUCTION Firebase').toEqual([]);
  expect.soft(p.pageerror, 'uncaught page errors').toEqual([]);
  expect.soft(p.http, 'HTTP 4xx/5xx or failed same-origin requests').toEqual([]);
  expect.soft(consoleErrors, 'console errors').toEqual([]);
});

// ---------- helpers ----------
async function login(page, u) {
  await page.evaluate(() => openAuth());
  await page.fill('#authEmail', u.email);
  await page.click('#authStep1 .auth-submit-btn');
  await page.fill('#authPassword', u.password);
  await page.click('#authStep3Login .auth-submit-btn');
  await page.waitForFunction((email) => typeof currentUser !== 'undefined' && currentUser && currentUser.email === email, u.email);
  if (u === OWNER) await page.waitForFunction(() => currentUser.role === 'owner');
}
async function route(page, p) {
  await page.evaluate((x) => go(null, x), p);
  await page.waitForFunction((x) => location.pathname + location.search === x, p);
  await page.waitForSelector('#routeContent .route-loading', { state: 'detached' });
}
async function shot(page, info, name) {
  await page.screenshot({ path: path.join(SHOTS, `${info.project.name}-${name}.png`), fullPage: false });
}
async function emulatorDocs(collection) {
  const r = await fetch(`http://127.0.0.1:8080/v1/projects/bairx-fd502/databases/(default)/documents/${collection}?pageSize=300`, { headers: { Authorization: 'Bearer owner' } });
  return ((await r.json()).documents || []).map((d) => ({ id: d.name.split('/').pop(), f: d.fields || {} }));
}
// Firestore REST value <-> plain JS (emulator only).
function fromFs(v) {
  if (!v) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromFs);
  if ('mapValue' in v) return Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, fromFs(x)]));
  return null;
}
function toFs(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toFs) } };
  if (typeof v === 'object') return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, toFs(x)])) } };
  return { stringValue: String(v) };
}
// Makes a test independent of test 1: when no complexStats exist yet, compute them from the
// seeded listings/sales with the SAME builder the Cloud Function uses (js/pricing.js
// buildAllStats) and write them straight into the emulator (admin bearer, never production).
async function ensureStats() {
  if ((await emulatorDocs('complexStats')).some((d) => d.id === 'zaisan-tolt')) return;
  const P = require(path.join(ROOT, 'js', 'pricing.js'));
  const plain = (docs) => docs.map((d) => Object.assign({ id: d.id }, Object.fromEntries(Object.entries(d.f).map(([k, v]) => [k, fromFs(v)]))));
  const listingsRaw = plain(await emulatorDocs('listings')).filter((l) => l.status === 'active');
  const built = P.buildAllStats(
    Object.fromEntries(plain(await emulatorDocs('complexes')).map((c) => [c.id, c])),
    listingsRaw.map((l) => P.normalizeListing(l.id, l)),
    plain(await emulatorDocs('sales')),
    Date.now(), P.ubDate(Date.now()));
  const put = async (p, data) => {
    const r = await fetch(`http://127.0.0.1:8080/v1/projects/bairx-fd502/databases/(default)/documents/${p}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
      body: JSON.stringify({ fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, toFs(v)])) }) });
    if (!r.ok) throw new Error(p + ' ' + r.status);
  };
  for (const id of built.ids) await put('complexStats/' + id, Object.assign({}, built.stats[id], { source: 'test' }));
  await put('siteStats/hotlist', Object.assign({}, built.hotlist, { source: 'test' }));
  await put('siteStats/summary', Object.assign({}, built.summary, { source: 'test' }));
}
async function recompute(page) {
  await login(page, OWNER);
  await page.goto('/crm?tab=sales');
  await page.waitForSelector('#salesComplex');
  await page.click('button:has-text("Статистик одоо шинэчлэх")');
  // First call after the emulator (re)loads functions is a cold start — allow for it.
  await expect(page.locator('#toast')).toContainText('Шинэчлэгдлээ', { timeout: 100000 });
}

// ---------- tests (serial: later ones rely on stats computed by the first) ----------
// Default (non-serial) mode: with workers=1 and fullyParallel=false the tests still run in
// file order, but one failure no longer skips the rest — every failure is collected in a
// single run. Tests that depend on earlier data (stats from test 1, review from test 24)
// still get it because order is preserved.
test.describe.configure({ mode: 'default' });

test('1. Cloud Function (emulator) recomputes complexStats from the CRM button', async ({ page }) => {
  test.setTimeout(150000);
  await recompute(page);
  const stats = await emulatorDocs('complexStats');
  const z = stats.find((s) => s.id === 'zaisan-tolt');
  expect(z, 'complexStats/zaisan-tolt').toBeTruthy();
  expect(Number(z.f.avgPpm2.doubleValue ?? z.f.avgPpm2.integerValue)).toBeCloseTo(4.9, 3);
  expect(Number(z.f.listingCount.integerValue)).toBe(4);
  expect(Number(z.f.growth2023.doubleValue)).toBeCloseTo(0.225, 3);
  const hot = (await emulatorDocs('siteStats')).find((d) => d.id === 'hotlist');
  expect(hot.f.items.arrayValue.values.length).toBe(1);
});

test('2. Home: no bare "0", banks from banks.json, no placeholder phone', async ({ page }, info) => {
  await page.goto('/');
  await expect(page.locator('#banksRow .bank-pill:not(.skeleton-pill)')).toHaveCount(BANKS.length);
  // Every place that prints the bank count (features card, resources card) shows the data's count.
  const countEls = page.locator('[data-bank-count]');
  await expect(countEls).toHaveText(Array((await countEls.count()) || 1).fill(String(BANKS.length)));
  // Home strip shows logo + name only (rates/dates stay in the calculator).
  await expect(page.locator('#banksRow .bp-rate, #banksRow .bp-checked')).toHaveCount(0);
  const zeros = await page.$$eval('.home-cat-tile-count, #heroMiniStats strong', (els) => els.filter((e) => e.offsetParent && e.textContent.trim() === '0').length);
  expect(zeros).toBe(0);
  await expect(page.locator('#homeListingsGrid .listing-card').first()).toBeVisible();
  await expect(page.locator('#userDropPhone')).toHaveText('');
  await shot(page, info, 'home');
});

test('3. Complexes list: averages, insufficient data, district filter', async ({ page }, info) => {
  await route(page, '/complexes');
  await expect(page.locator('.cx-card')).toHaveCount(3);
  await expect(page.locator('.cx-card', { hasText: 'Зайсан Тольт' })).toContainText('4.90 сая ₮/м²');
  await expect(page.locator('.cx-card', { hasText: 'Ногоон нуур' })).toContainText('өгөгдөл хүрэлцээгүй');
  await expect(page.locator('.cx-card .updated-at').first()).toContainText('Шинэчилсэн:');
  await page.selectOption('#cxDistrict', 'khan-uul');
  await expect(page.locator('.cx-card')).toHaveCount(1);
  await shot(page, info, 'complexes');
});

test('4. Complex page: KPIs, growth, recent sales, contact buttons', async ({ page }) => {
  await route(page, '/complex/zaisan-tolt');
  await expect(page.locator('.route-title')).toContainText('Зайсан Тольт');
  await expect(page.locator('.cx-kpi').nth(0)).toContainText('4.90 сая ₮/м²');
  await expect(page.locator('.cx-kpi').nth(3)).toContainText('+22.5%');
  await expect(page.locator('#routeContent .data-table tbody tr')).toHaveCount(8);
  const hrefs = await page.$$eval('.cx-contact .contact-btns a', (as) => as.map((a) => a.getAttribute('href')));
  expect(hrefs[0]).toBe('tel:+97672119435');
  expect(hrefs[1]).toContain('viber://chat?number=%2B97672119435');
  expect(hrefs[2]).toContain('https://wa.me/97672119435');
  expect(hrefs[3]).toContain('sms:+97672119435');
  await expect(page.locator('#routeContent .home-listings-grid .listing-card')).toHaveCount(4);
  await expect(page.locator('#routeContent .home-listings-grid .badge.demo')).toHaveCount(0);
});

test('5. Hot list: ≥15% below average, reason shown, room filter', async ({ page }, info) => {
  await route(page, '/hotlist');
  await expect(page.locator('.hot-card')).toHaveCount(1);
  await expect(page.locator('.hot-badge')).toHaveText('−18%');
  await expect(page.locator('.hot-why')).toContainText('Хотхоны дунджаас 18% доогуур');
  await expect(page.locator('.method-note')).toContainText('15%');
  await shot(page, info, 'hotlist');
  await page.click('#hotRooms .chip[data-r="3"]');
  await expect(page.locator('.hot-card')).toHaveCount(0);
  await expect(page.locator('#hotGrid .home-empty-title')).toBeVisible();
});

test('6. Valuation without contact details: complex data, district benchmark only, no data → agent request', async ({ page }, info) => {
  await ensureStats();
  await route(page, '/valuation');
  // No name/phone in the main flow.
  await expect(page.locator('#valForm input[autocomplete="tel"], #valForm input[autocomplete="name"]')).toHaveCount(0);
  const ask = async (district, khoroo, place) => {
    await page.selectOption('#valDistrict', district);
    await page.fill('#valKhoroo', khoroo);
    await page.fill('#valComplexName', place);
    await page.fill('#valArea', '151');
    await page.selectOption('#valRooms', '2');
    await page.click('#valSubmit');
    await expect(page.locator('#valResult .route-loading')).toHaveCount(0);
  };

  // 1) Complex with data — Зайсан Тольт (ТЕСТ): 4 listings 4.0–5.4 сая/м² → quartiles × 151 м².
  await ask('khan-uul', '15', 'Зайсан Тольт (ТЕСТ)');
  const L = page.locator('#valResult .val-listing');
  await expect(L.locator('.val-main')).toHaveText('717 сая ₮ – 793 сая ₮');
  await expect(L).toContainText('Хотхон: Зайсан Тольт (ТЕСТ)');
  await expect(L).toContainText('4 зар');
  await expect(L).toContainText('Эх сурвалж');
  await expect(L).toContainText('татсан');
  const D = page.locator('#valResult .val-deal');
  await expect(D).toContainText('Хэлцлийн үнээр');
  await expect(D).toContainText('хэлцэл');
  await expect(page.locator('#valResult')).not.toContainText('±10%');
  await expect(page.locator('#valAgentForm')).toHaveCount(0);
  await shot(page, info, 'valuation-complex');

  // 2) Unknown complex, empty khoroo → district benchmark named as such.
  await ask('sukhbaatar', '5', 'Шинэ хотхон ТЕСТ');
  await expect(L).toContainText('Дүүргийн жишиг: Сүхбаатар');
  await expect(L.locator('.val-fallback')).toContainText('дүүргийн жишгийг');
  await expect(L).toContainText('3 зар');
  await expect(page.locator('#valResult .val-missing')).toContainText('хэлцэл'); // too few deals → said so, no range
  await expect(page.locator('#valAgentForm')).toHaveCount(0);
  await shot(page, info, 'valuation-district');

  // 3) No data anywhere → no estimate, only then the agent request (contact details asked here).
  await ask('nalaikh', '2', 'Налайх, 2-р хороо, 14-р байр');
  await expect(page.locator('#valResult .val-main')).toHaveCount(0);
  await expect(page.locator('#valResult')).toContainText('хангалттай өгөгдөл алга');
  await expect(page.locator('#valAgentForm')).toBeVisible();
  const name = 'Үнэлгээ ' + test.info().project.name;
  await page.fill('#valAgentName', name);
  await page.fill('#valAgentPhone', '9911 2233');
  await page.check('#valAgentConsent');
  await page.click('#valAgentSubmit');
  await expect(page.locator('#valAgentForm .lead-success')).toBeVisible();
  const lead = (await emulatorDocs('leads')).find((x) => x.f.name?.stringValue === name);
  expect(lead.f.type.stringValue).toBe('valuation');
  expect(lead.f.district.stringValue).toBe('nalaikh');
  expect(lead.f.note.stringValue).toContain('Налайх, 2-р хороо, 14-р байр');
  expect(Number(lead.f.areaM2.integerValue)).toBe(151);
  expect(lead.f.complexId).toBeUndefined(); // no catalogue id — the address still reaches the admin
  await shot(page, info, 'valuation-nodata');
});

test('7. Growth table and budget-to-m² use only deal data', async ({ page }) => {
  await route(page, '/growth');
  await expect(page.locator('#routeContent tr', { hasText: 'Зайсан Тольт' })).toContainText('+22.5%');
  await expect(page.locator('#routeContent tr', { hasText: 'Олимп тауэр' })).toContainText('өгөгдөл хүрэлцээгүй');
  await route(page, '/budget?b=500');
  await expect(page.locator('#budgetTable tbody tr')).toHaveCount(1); // only complexes with ≥3 deals
  await expect(page.locator('#budgetTable tbody tr')).toContainText('102 м²');
});

test('8. Budget landing pages /b/*: real listings only, SEO meta', async ({ page }) => {
  await route(page, '/b/250-500');
  await expect(page).toHaveTitle(/250–500 сая/);
  expect(await page.getAttribute('link[rel="canonical"]', 'href')).toBe('https://bairx.vercel.app/b/250-500');
  expect(await page.getAttribute('meta[name="description"]', 'content')).toContain('250–500');
  await expect(page.locator('#routeContent .home-listings-grid .listing-card')).toHaveCount(7);
  await expect(page.locator('#routeContent .home-listings-grid .badge.demo')).toHaveCount(0);
  await route(page, '/b/r2');
  await expect(page.locator('#routeContent .home-empty-title')).toBeVisible();
  await route(page, '/b/nope');
  await expect(page.locator('.route-title')).toHaveText('Хуудас олдсонгүй');
});

test('9. Listings: "Зах зээлээс хямд" = hot-list rule; listing detail contact buttons', async ({ page }) => {
  await ensureStats(); // own data — no dependency on test 1
  await page.goto('/#listings');
  // beforeEach already loaded the page (a hash change does not reload) — re-read the stats.
  await page.evaluate(() => loadPriceData(true));
  await page.waitForFunction(() => typeof priceData !== 'undefined' && priceData.stats.size > 0);
  await page.evaluate(() => { activeFilterToggles = ['below']; applyListingFilter(); });
  await expect(page.locator('#listingsGrid .listing-card')).toHaveCount(1);
  await expect(page.locator('#listingsGrid .badge.hot')).toContainText('−18%');
  await page.evaluate(() => openListingByFsId('test-listing-1'));
  await expect(page.locator('.ld-mi-stat-label', { hasText: 'Хотхоны дундаж 1м²' })).toBeVisible();
  await page.evaluate(() => { const l = listings.find((x) => x.firestoreId === 'test-listing-1'); revealPhone(String(l.id)); });
  const hrefs = await page.$$eval('.ld-contact-box .contact-btns a', (as) => as.map((a) => a.getAttribute('href')));
  expect(hrefs).toEqual(expect.arrayContaining(['tel:+97699112233']));
  expect(hrefs.length).toBe(4);
});

test('10. Natural-language search fills the filters', async ({ page }) => {
  await page.goto('/');
  await page.fill('#hSearchKeyword', '500 сая хүртэл 3 өрөө');
  await page.click('.hs-search-btn');
  await page.waitForFunction(() => location.hash === '#listings');
  await expect(page.locator('#fPriceMax')).toHaveValue('500');
  await expect(page.locator('#fRooms')).toHaveValue('3');
  await expect(page.locator('#filterCountLabel')).toContainText('зар олдлоо');
});

test('11. Privacy + opt-out form (consent required)', async ({ page }) => {
  await route(page, '/privacy');
  await expect(page.locator('.route-body h3')).toHaveCount(6);
  await route(page, '/optout');
  await page.fill('#ooListing', 'https://bairx.vercel.app/#listing-1');
  await page.fill('#ooName', 'Тест');
  await page.fill('#ooPhone', '88112233');
  await page.click('#ooSubmit');
  await expect(page.locator('.lead-success')).toHaveCount(0);
  await page.check('#ooConsent');
  await page.click('#ooSubmit');
  await expect(page.locator('.lead-success')).toContainText('Хүсэлт хүлээн авлаа');
});

test('12. Alerts: signed-in user saves an e-mail alert', async ({ page }) => {
  await login(page, USER);
  await route(page, '/alerts');
  await page.fill('#alBudget', '400');
  await page.selectOption('#alRooms', '2');
  await page.check('input[name="alCh"][value="email"]');
  await page.check('#alConsent');
  await page.click('#alSubmit');
  // The same test user runs on every device project, so alerts accumulate across projects.
  await expect(page.locator('#myAlerts .alert-row', { hasText: '400 сая ₮ хүртэл' }).first()).toBeVisible();
});

test('13. CRM: lead pipeline, bulk sales paste, image upload (compressed)', async ({ page }, info) => {
  await login(page, OWNER);
  await page.goto('/crm');
  await page.waitForSelector('#crmBody .admin-tabs');
  // Pick whichever status tab has leads (earlier tests/runs may have moved them).
  for (const label of ['Шинэ', 'Холбогдсон', 'Хаагдсан']) {
    if (await page.locator('.crm-row').count()) break;
    await page.click(`#crmBody .mytab:has-text("${label}")`);
    await page.waitForTimeout(800);
  }
  await expect(page.locator('.crm-row').first()).toBeVisible();
  await shot(page, info, 'crm');
  const first = page.locator('.crm-row').first();
  const cur = await first.locator('select[id^="crmStatus_"]').inputValue();
  await first.locator('select[id^="crmStatus_"]').selectOption(cur === 'contacted' ? 'closed' : 'contacted');
  await first.locator('button:has-text("Хадгалах")').click();
  await expect(page.locator('#toast')).toContainText('Хадгалагдлаа');

  await page.click('.mytab:has-text("Хэлцэл (paste)")');
  // nogoon-nuur has <3 listings, so extra deals here never change other tests' expectations.
  await page.selectOption('#salesComplex', 'nogoon-nuur');
  await page.fill('#salesPaste', '2026-10-01, 410, 70, 2\n2026-10-15\t600\t101\t3\nбуруу мөр');
  await expect(page.locator('#salesPreview')).toContainText('2 мөр зөв');
  page.once('dialog', (d) => d.accept());
  await page.click('#crmBody button:has-text("Хадгалах")');
  await expect(page.locator('#salesExisting tbody tr', { hasText: '2026-10-15' }).first()).toBeVisible();
  await expect(page.locator('#salesExisting tbody tr', { hasText: '2026-10-01' }).first()).toBeVisible();

  await page.click('.mytab:has-text("Хотхон & зураг")');
  await page.selectOption('#cxEditSel', 'zaisan-tolt');
  // 2400×1800 PNG generated in-page so the ≤1600px compression path is exercised.
  const pngB64 = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 2400; c.height = 1800; const g = c.getContext('2d'); g.fillStyle = '#1E5BFF'; g.fillRect(0, 0, 2400, 1800); return c.toDataURL('image/png').split(',')[1]; });
  await page.setInputFiles('#imgFiles', { name: 'big.png', mimeType: 'image/png', buffer: Buffer.from(pngB64, 'base64') });
  await page.click('#crmBody button:has-text("Оруулах")');
  await expect(page.locator('#imgProgress')).toContainText('1/1 зураг оруулагдлаа', { timeout: 30000 });
  const dims = await page.locator('#cxPhotosPreview img').first().evaluate((img) => new Promise((res) => { if (img.complete) res([img.naturalWidth, img.naturalHeight]); else img.onload = () => res([img.naturalWidth, img.naturalHeight]); }));
  expect(Math.max(...dims)).toBeLessThanOrEqual(1600);
});

test('14. Admin dashboard and loan calculator still work', async ({ page }) => {
  await login(page, OWNER);
  await page.goto('/#admin');
  await expect(page.locator('.admin-nav-item')).toHaveCount(7);
  // On tablet/mobile the admin nav is an off-canvas sidebar behind the menu button.
  if (await page.locator('.admin-topbar-menu-btn').isVisible()) await page.click('.admin-topbar-menu-btn');
  await page.click('.admin-nav-item:has-text("Үнэ, лид, хэлцэл")');
  await expect(page.locator('#adminSectionContent a[href="/crm"]')).toBeVisible();
  await page.goto('/#calc');
  await expect(page.locator('#bankTabs .bank-tab')).toHaveCount(BANKS.length + 1);
  const firstVerified = BANKS.findIndex((b) => b.verified && /\d/.test(b.annualRateText));
  await page.click(`#bankTabs .bank-tab[data-idx="${firstVerified}"]`);
  await expect(page.locator('#monthlyAmt')).toContainText('₮');
  await expect(page.locator('#bankInfoCard')).toContainText('Шалгасан:');
});

test('15. Add listing wizard opens for a signed-in user and requires consent', async ({ page }) => {
  await login(page, USER);
  await page.evaluate(() => openAddListing());
  await expect(page.locator('#modal.open')).toBeVisible();
  const src = await page.evaluate(() => submitListing.toString());
  expect(src).toContain("consentGiven('addConsent')");
});

test('16. Mobile/tablet chrome: bottom nav call button, mobile menu', async ({ page }, info) => {
  test.skip(info.project.name === 'desktop', 'mobile chrome only');
  await page.goto('/');
  await expect(page.locator('#mbn-call')).toBeVisible();
  await page.click('.mobile-toggle');
  await expect(page.locator('#mobileMenu a[href="/hotlist"]')).toBeVisible();
  await page.click('#mobileMenu a[href="/hotlist"]');
  await expect(page.locator('.route-title')).toContainText('хямд');
  await shot(page, info, 'mobile-hotlist');
});

test('17. PWA: service worker active with the current cache version, manifest OK', async ({ page }) => {
  await page.goto('/');
  const keys = await page.evaluate(async () => { await navigator.serviceWorker.ready; await new Promise((r) => setTimeout(r, 1500)); return caches.keys(); });
  const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8').match(/const CACHE = '([^']+)'/)[1];
  expect(keys).toContain(sw);
  expect(keys.filter((k) => k.startsWith('bairx-') && k !== sw)).toEqual([]);
  const m = await page.request.get('/manifest.json');
  expect(m.status()).toBe(200);
});

test('18. No broken internal links (home, footer, route pages)', async ({ page }) => {
  test.setTimeout(240000);
  const hrefs = new Set();
  for (const p of ['/', '/complexes', '/hotlist', '/b/250', '/market', '/complex/zaisan-tolt', '/agents']) {
    await page.goto(p, { waitUntil: 'domcontentloaded' });
    // Firestore keeps a long-poll open, so "networkidle" never fires — wait for content.
    await page.waitForSelector('#routeContent .route-loading', { state: 'detached' }).catch(() => {});
    await page.waitForTimeout(1500);
    (await page.$$eval('a[href^="/"]', (as) => as.map((a) => a.getAttribute('href')))).forEach((h) => hrefs.add(h.split('#')[0] || '/'));
  }
  const bad = [];
  for (const h of hrefs) { const r = await page.request.get(h); if (r.status() !== 200) bad.push(r.status() + ' ' + h); }
  expect(bad).toEqual([]);
});

// ---------- Phase 1: home market block, building chart, /market, short paths ----------
test('19. Home market block: real stats, building chart, hot list, FAQ', async ({ page }, info) => {
  await page.goto('/');
  await page.waitForSelector('#homeMarket .mk-stats');
  // Building chart: only complexes whose average is usable; tallest (most expensive) first.
  const blds = page.locator('#homeMarket .sky-bld');
  await expect(blds.first()).toBeVisible();
  await expect(blds.first()).toHaveAttribute('aria-label', /Олимп тауэр.*: 6\.00 сая ₮\/м²/);
  await expect(page.locator('#homeMarket .sky-bld[href="/complex/zaisan-tolt"]')).toHaveAttribute('aria-label', /Зайсан Тольт.*: 4\.90 сая ₮\/м²/);
  const prices = await blds.evaluateAll((els) => els.map((e) => parseFloat(e.querySelector('.sky-price').textContent)));
  expect(prices).toEqual([...prices].sort((a, b) => b - a)); // expensive → cheap
  await expect(page.locator('#homeMarket .sky-bld', { hasText: 'Ногоон нуур' })).toHaveCount(0);
  // Stats strip comes from siteStats/summary written by the Cloud Function in test 1.
  const summary = (await emulatorDocs('siteStats')).find((d) => d.id === 'summary').f;
  await expect(page.locator('#homeMarket .mk-stat').nth(1).locator('strong')).toHaveText(String(summary.complexCount.integerValue));
  await expect(page.locator('#homeMarket .hot-mini')).toHaveCount(1);
  await expect(page.locator('#homeFaq .faq-item')).toHaveCount(6);
  await shot(page, info, 'home-market');
});

test('20. /market: chart, district and listing-vs-deal tables; building click opens complex', async ({ page }, info) => {
  await route(page, '/market');
  await expect(page.locator('#routeContent h1')).toHaveText('Орон сууцны зах зээл');
  await expect(page.locator('#routeContent .data-table').first()).toBeVisible();
  await expect(page.locator('#routeContent .data-table', { hasText: 'Хэлцлийн 1 м² (12 сар)' })).toContainText('Зайсан Тольт');
  await shot(page, info, 'market');
  await page.locator('#routeContent .sky-bld[href="/complex/zaisan-tolt"]').click();
  await page.waitForURL(/\/complex\/zaisan-tolt$/);
  await expect(page.locator('#routeContent h1')).toContainText('Зайсан Тольт');
});

test('21. Short paths open the existing pages and survive a refresh', async ({ page }) => {
  for (const [p, id] of [['/listings', 'listings'], ['/rent', 'rent'], ['/loan', 'calc'], ['/new-projects', 'newdev']]) {
    const r = await page.goto(p);
    expect(r.status(), p).toBe(200);
    await expect(page.locator('#' + id)).toHaveClass(/page-active/);
  }
});

// ---------- Phase 2: complex extras, Select, agents, reviews, search request, other pages ----------
test('22. Complex page: building info, map, min/max, deal history, sale/rent split, agent', async ({ page }, info) => {
  await route(page, '/complex/zaisan-tolt');
  await expect(page.locator('#routeContent .cx-info')).toContainText('Тест Девелопмент ХХК');
  await expect(page.locator('#routeContent .cx-map iframe')).toHaveAttribute('src', /openstreetmap\.org\/export\/embed\.html.*marker=47\.8864,106\.9057/);
  await expect(page.locator('#routeContent .cx-kpi', { hasText: 'хамгийн бага' })).toContainText('4.00 сая ₮/м²');
  await expect(page.locator('#routeContent .cx-kpi', { hasText: 'хамгийн өндөр' })).toContainText('5.40 сая ₮/м²');
  expect(await page.locator('#routeContent .ph-svg rect').count()).toBeGreaterThanOrEqual(2);
  await expect(page.locator('#routeContent .home-listings-grid .listing-card')).toHaveCount(4);
  await expect(page.locator('#cxHot .hot-mini')).toHaveCount(1);
  await expect(page.locator('#cxAgents .ag-card')).toContainText('Тест Агент');
  await shot(page, info, 'complex-extras');
});

test('23. BairX Select, agents list and agent profile (approved reviews only)', async ({ page }) => {
  await route(page, '/featured');
  await expect(page.locator('#routeContent .listing-card')).toHaveCount(2);
  await route(page, '/agents');
  await expect(page.locator('#routeContent .ag-card')).toHaveCount(1);
  await route(page, '/agent/test-agent');
  await expect(page.locator('#routeContent .ag-facts')).toContainText('42');
  await expect(page.locator('#routeContent .ag-social a', { hasText: 'Telegram' })).toHaveAttribute('href', 'https://t.me/bairx_test');
  await expect(page.locator('#routeContent .listing-card')).toHaveCount(1);
  await expect(page.locator('#routeContent .rv-card')).toHaveCount(1);
  await expect(page.locator('#routeContent')).not.toContainText('шалгагдаагүй сэтгэгдэл');
});

test('24. Reviews: public sees approved only; a new review is saved as pending', async ({ page }) => {
  await route(page, '/reviews');
  await expect(page.locator('#routeContent .rv-card')).toHaveCount(1);
  await page.fill('#rvName', 'E2E Шүүмжлэгч');
  await page.selectOption('#rvRating', '4');
  await page.fill('#rvText', 'E2E сэтгэгдэл ' + test.info().project.name);
  await page.check('#rvConsent');
  await page.click('#rvSubmit');
  await expect(page.locator('#rvForm .lead-success')).toBeVisible();
  const r = (await emulatorDocs('reviews')).find((d) => d.f.text?.stringValue === 'E2E сэтгэгдэл ' + test.info().project.name);
  expect(r.f.status.stringValue).toBe('pending');
  expect(Number(r.f.rating.integerValue)).toBe(4);
});

test('25. Search request ("Хайлтаа даатгах") becomes a structured CRM lead', async ({ page }) => {
  await route(page, '/search-request?agent=test-agent');
  await expect(page.locator('#routeContent .route-lead')).toContainText('Тест Агент');
  const name = 'E2E Хайгч ' + test.info().project.name;
  await page.fill('#srName', name);
  await page.fill('#srPhone', '99887766');
  await page.fill('#srBudget', '450');
  await page.fill('#srDown', '120');
  await page.selectOption('#srFin', 'loan');
  await page.selectOption('#srDistrict', 'khan-uul');
  await page.selectOption('#srRooms', '3');
  await page.fill('#srAreaMin', '70');
  await page.fill('#srNote', 'Сургуультай ойр');
  await page.check('#srConsent');
  await page.click('#srSubmit');
  await expect(page.locator('#srForm .lead-success')).toBeVisible();
  const l = (await emulatorDocs('leads')).find((d) => d.f.name?.stringValue === name);
  expect(l.f.type.stringValue).toBe('search_request');
  expect(l.f.financing.stringValue).toBe('loan');
  expect(Number(l.f.downPayment.integerValue)).toBe(120);
  expect(l.f.agentSlug.stringValue).toBe('test-agent');
  expect(l.f.notifyMatches.booleanValue).toBe(true);
});

test('26. Deals, commercial, terms, contact and shareable listing URLs', async ({ page }) => {
  await route(page, '/transactions');
  expect(await page.locator('#routeContent .data-table tbody tr').count()).toBeGreaterThan(5);
  await route(page, '/o/office');
  await expect(page.locator('#routeContent .listing-card')).toHaveCount(1);
  await route(page, '/terms');
  await expect(page.locator('#routeContent h1')).toHaveText('Үйлчилгээний нөхцөл');
  await route(page, '/contact');
  await expect(page.locator('#routeContent h1')).toBeVisible();
  const r = await page.goto('/listing/test-listing-1');
  expect(r.status()).toBe(200);
  await expect(page.locator('#modal')).toHaveClass(/open/);
  await expect(page).toHaveTitle(/ТЕСТ зар 1/);
});

test('27. Home: BairX Select, agents, search-request CTA and approved reviews', async ({ page }, info) => {
  await page.goto('/');
  await page.waitForSelector('#homeExtras .sr-cta');
  await expect(page.locator('#homeExtras .listing-card')).toHaveCount(2);
  await expect(page.locator('#homeExtras .ag-card')).toHaveCount(1);
  await expect(page.locator('#homeExtras .rv-card')).toHaveCount(1);
  await shot(page, info, 'home-extras');
});

// ---------- Phase 3: CRM pipeline, tasks, deals, reports, agents, reviews, home config, import, stats ----------
test('28. CRM: 8-stage pipeline, follow-up task from a lead, overdue reminder, done', async ({ page }) => {
  await login(page, OWNER);
  await page.goto('/crm');
  await page.waitForSelector('#crmBody .crm-stages');
  for (const s of ['Шинэ хүсэлт', 'Холбогдсон', 'Санал болгосон', 'Үзлэг товлосон', 'Үнэ тохиролцож буй', 'Гэрээ', 'Амжилттай хаасан', 'Цуцлагдсан']) {
    await expect(page.locator('#crmBody .crm-stages .mytab', { hasText: s })).toHaveCount(1);
  }
  await page.click('.mytab:has-text("Даалгавар")');
  const title = 'E2E follow-up ' + test.info().project.name;
  await page.fill('#tkTitle', title);
  await page.selectOption('#tkKind', 'followup');
  await page.fill('#tkDue', '2020-01-01T10:00');
  await page.click('#tkSave');
  const row = page.locator('.crm-row', { hasText: title });
  await expect(row).toHaveClass(/is-late/);
  await row.locator('button:has-text("Дууссан")').click();
  await expect(page.locator('.crm-row.is-done', { hasText: title })).toBeVisible();
});

test('29. CRM: register a deal with commission; reports and manager view', async ({ page }) => {
  await login(page, OWNER);
  await page.goto('/crm?tab=deals');
  await page.waitForSelector('#dlComplex');
  await page.selectOption('#dlComplex', 'nogoon-nuur');
  await page.fill('#dlPrice', '410');
  await page.fill('#dlArea', '70');
  await page.fill('#dlPct', '2');
  await expect(page.locator('#dlCommission')).toContainText('8.20 сая ₮');
  await page.click('#dlSave');
  await expect(page.locator('#toast')).toContainText('Хэлцэл бүртгэгдлээ');
  const s = (await emulatorDocs('sales')).find((d) => d.f.commission && Number(d.f.commission.doubleValue) === 8.2);
  expect(s, 'sale with commission').toBeTruthy();
  await page.goto('/crm/manager');
  await page.waitForSelector('#crmBody .funnel');
  await expect(page.locator('#crmBody .mk-stat').first()).not.toContainText('—');
});

test('30. CRM: agent profile saved by staff (hidden agent stays off the public list)', async ({ page }) => {
  await login(page, OWNER);
  await page.goto('/crm?tab=agents');
  await page.waitForSelector('#agName');
  const name = 'E2E Агент ' + test.info().project.name;
  await page.fill('#agName', name);
  await page.fill('#agPhone', '99112244');
  await page.fill('#agDeals', '7');
  await page.selectOption('#agActive', '0');
  await page.click('#agSave');
  await expect(page.locator('#toast')).toContainText('Агент хадгалагдлаа');
  const a = (await emulatorDocs('agents')).find((d) => d.f.name?.stringValue === name);
  expect(a.f.active.booleanValue).toBe(false);
  expect(Number(a.f.dealsClosed.integerValue)).toBe(7);
  await route(page, '/agents');
  await expect(page.locator('#routeContent .ag-card', { hasText: name })).toHaveCount(0);
});

test('31. CRM: review moderation and home-page section switch', async ({ page }) => {
  await login(page, OWNER);
  await page.goto('/crm?tab=reviews');
  const mine = page.locator('.crm-row', { hasText: 'E2E сэтгэгдэл ' + test.info().project.name });
  await expect(mine).toBeVisible();
  await mine.locator('button:has-text("Татгалзах")').click();
  await expect(page.locator('#toast')).toContainText('Татгалзлаа');
  await page.goto('/crm?tab=home');
  await page.waitForSelector('.cfg-grid');
  await page.fill('#cfgFeatured', 'no-such-listing');
  await page.click('#cfgSave');
  await expect(page.locator('#cfgMsg')).toContainText('no-such-listing');
  await page.fill('#cfgFeatured', 'test-listing-5, test-listing-1');
  await page.uncheck('.cfg-grid input[data-sec="faq"]');
  await page.click('#cfgSave');
  await expect(page.locator('#toast')).toContainText('Хадгалагдлаа');
  await page.goto('/');
  await page.waitForSelector('#homeMarket .mk-stats');
  await expect(page.locator('#homeFaq .faq-item')).toHaveCount(0);
  await page.goto('/crm?tab=home');
  await page.waitForSelector('.cfg-grid');
  await page.check('.cfg-grid input[data-sec="faq"]');
  await page.click('#cfgSave');
  await expect(page.locator('#toast')).toContainText('Хадгалагдлаа');
});

test('32. CRM: CSV import with validation, duplicate scan, manual stats recompute', async ({ page }) => {
  test.setTimeout(120000);
  await login(page, OWNER);
  await page.goto('/crm?tab=import');
  await page.waitForSelector('#imKind');
  await page.selectOption('#imKind', 'sales');
  const csv = 'complex,date,price,area,rooms\nНогоон нуур (ТЕСТ),2026-09-01,250,60,2\nnogoon-nuur,2026-09-12,260,62,2\nnogoon-nuur,bad-date,1,0,1\n';
  await page.setInputFiles('#imFile', { name: 'sales.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await page.click('#crmBody button[onclick="crmImportPreview()"]');
  await expect(page.locator('#imPreview')).toContainText('2 мөр бэлэн');
  await expect(page.locator('#imPreview')).toContainText('1 мөр алдаатай');
  await page.click('#imGo');
  await expect(page.locator('#imPreview .lead-success')).toContainText('2 мөр');
  await page.click('#crmBody button[onclick="crmFindDuplicates()"]');
  await expect(page.locator('#dupOut')).toContainText('идэвхтэй зараас');
  await page.goto('/crm?tab=stats');
  await page.click('#stRun');
  await expect(page.locator('#stOut')).toContainText('хотхон');
  await page.click('#stOut button:has-text("Хадгалах")');
  await expect(page.locator('#stOut .lead-success')).toBeVisible({ timeout: 30000 });
  const sum = (await emulatorDocs('siteStats')).find((d) => d.id === 'summary');
  expect(sum.f.source.stringValue).toBe('manual');
  const z = (await emulatorDocs('complexStats')).find((d) => d.id === 'zaisan-tolt');
  expect(Number(z.f.avgPpm2.doubleValue ?? z.f.avgPpm2.integerValue)).toBeCloseTo(4.9, 3);
});

// ---------- Phase 4: assistant, content studio, honest integration status ----------
test('33. BairX assistant answers from BairX data only', async ({ page }) => {
  await page.goto('/');
  await page.click('.bxa-fab');
  await expect(page.locator('#bxAssist')).toHaveClass(/open/);
  await expect(page.locator('#bxAssist .bxa-badge')).toContainText('AI холбогдоогүй');
  await page.fill('#bxAssistIn', 'Зайсан Тольт хотхоны м2 үнэ');
  await page.click('#bxAssist button[type="submit"]');
  await expect(page.locator('#bxAssistLog .bxa-msg.bot').last()).toContainText('4.90 сая ₮/м²');
  await page.fill('#bxAssistIn', '600 сая хүртэл 2 өрөө');
  await page.click('#bxAssist button[type="submit"]');
  await expect(page.locator('#bxAssistLog .bxa-msg.bot').last()).toContainText('зар олдлоо');
});

test('34. Content studio: template texts + integrations shown as not connected', async ({ page }) => {
  await login(page, OWNER);
  await page.goto('/admin/studio');
  await page.waitForSelector('#stuId');
  await page.fill('#stuId', 'test-listing-4');
  await page.click('#studioRoot button:has-text("Үүсгэх")');
  await expect(page.locator('#stu_desc')).toHaveValue(/худалдана/);
  await expect(page.locator('#stu_social')).toHaveValue(/#BairX/);
  await expect(page.locator('#stu_reels')).toHaveValue(/0–3 сек/);
  // Independent of test 1: the explanation must match whatever stats exist right now —
  // a discount vs the complex average when complexStats/zaisan-tolt is there, otherwise an
  // explicit "data insufficient" (never an invented comparison).
  await expect(page.locator('#stu_explain')).toHaveValue(/1 м²-ийн үнэ 4\.00 сая ₮.*мэргэжлийн үнэлгээ биш/);
  const hasStats = (await emulatorDocs('complexStats')).some((d) => d.id === 'zaisan-tolt');
  await expect(page.locator('#stu_explain')).toHaveValue(hasStats ? /дунджаас \d+% хямд/ : /өгөгдөл хүрэлцээгүй/);
  await expect(page.locator('#studioRoot tr', { hasText: 'Telegram' })).toContainText('Холбогдоогүй');
  await expect(page.locator('#studioRoot tr', { hasText: 'Web Push' })).toContainText('Холбогдоогүй');
});

test('35. A regular user cannot open staff tools', async ({ page }) => {
  await login(page, USER);
  await page.goto('/admin/studio');
  await expect(page.locator('#studioRoot')).not.toContainText('Үүсгэх');
  await page.goto('/crm?tab=stats');
  await expect(page.locator('#crmRoot')).not.toContainText('Урьдчилан тооцоолох');
});

// ---------- Regression: loan calculator early-payoff savings must not leak between banks ----------
test('36. Loan calc: Голомт → ХААН (хүү тодорхойгүй) → Бэлэн мөнгө → Голомт: no stale savings; cash screen hides the loan', async ({ page }) => {
  await page.evaluate(() => showPage('calc'));
  await page.waitForFunction(() => document.getElementById('bankTabs')?.children.length > 0);
  await page.evaluate(() => { document.getElementById('priceSlider').value = 195; calculate(); document.getElementById('extraSlider').value = 500; });
  const khan = await page.evaluate(() => banks.findIndex((b) => /Хаан/.test(b.name) && !b.verified));
  await page.evaluate(() => selectBank(0));
  await expect(page.locator('#savedInterest')).toHaveText(/^\d+\.\d сая ₮$/);
  const golomtSaved = await page.locator('#savedInterest').innerText();
  expect(khan, 'ХААН банк (хүү тодорхойгүй) banks.json-д байх ёстой').toBeGreaterThanOrEqual(0);
  // ХААН: rate unknown → the previous bank's savings must be gone.
  await page.evaluate((i) => selectBank(i), khan);
  // ХААН: Zary.mn reference range shown right away (labelled), no stale savings from Голомт.
  await expect(page.locator('#monthlyAmt')).toHaveText(/^[\d,]+ – [\d,]+ ₮$/);
  await expect(page.locator('#monthlyRateNote')).toContainText('Урьдчилсан тооцоо');
  await expect(page.locator('#heroRateEntry .manual-rate-input')).toBeVisible();
  await expect(page.locator('#savedInterest')).toHaveText('—');
  await expect(page.locator('#savedTime')).toHaveText('—');
  // Бэлэн мөнгө: only the amount paid up front; every loan element hidden.
  await page.evaluate(() => selectBank(-1));
  await expect(page.locator('#monthlyHeroLabel')).toHaveText('Шууд төлөх дүн');
  await expect(page.locator('#monthlyAmt')).toHaveText('195,000,000 ₮');
  for (const id of ['downRow', 'termRow', 'rateRow', 'breakdownWrap', 'summaryRows', 'earlyPayoffPanel']) {
    await expect(page.locator('#' + id), id + ' бэлэн мөнгөний горимд нуугдана').toBeHidden();
  }
  // Back to Голомт: loan fields return and are recomputed with the chosen conditions.
  await page.evaluate(() => selectBank(0));
  await expect(page.locator('#monthlyHeroLabel')).toHaveText('Сарын төлбөр');
  for (const id of ['downRow', 'termRow', 'rateRow', 'summaryRows', 'earlyPayoffPanel']) await expect(page.locator('#' + id)).toBeVisible();
  await expect(page.locator('#monthlyAmt')).toHaveText(/^[\d,]+ ₮$/);
  await expect(page.locator('#savedInterest')).toHaveText(golomtSaved);
});

test('37. Bank status, dates and count come from banks.json (tab = card = strip)', async ({ page }) => {
  const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'banks.json'), 'utf8'));
  await page.evaluate(() => showPage('calc'));
  await page.waitForFunction(() => document.getElementById('bankTabs')?.children.length > 0);
  // Count: registered bank products only — "Бэлэн мөнгө" is not a bank; no hand-written "4".
  for (const t of await page.locator('[data-bank-count]').allInnerTexts()) expect(t).toBe(String(data.banks.length));
  expect(await page.locator('body').innerText()).not.toContain('4 банкны');
  await expect(page.locator('#bankTabs .bank-tab')).toHaveCount(data.banks.length + 1);
  for (let i = 0; i < data.banks.length; i++) {
    const b = data.banks[i];
    const want = b.verified && b.checkedAt ? 'Шалгасан: ' + b.checkedAt : (b.referenceTerms ? 'Жишиг хүү · албан тариф баталгаажаагүй' : 'Нөхцөлийг баталгаажуулж чадсангүй');
    await expect(page.locator(`#bankTabs .bank-tab[data-idx="${i}"]`)).toContainText(want);
    await page.evaluate((x) => selectBank(x), i);
    await expect(page.locator('#bankInfoCard .bank-info-head')).toContainText(want);
    await expect(page.locator('#bankInfoCard .bank-info-source')).toHaveAttribute('href', b.sourceUrl);
    if (!b.verified) await expect(page.locator(`#bankTabs .bank-tab[data-idx="${i}"]`)).not.toContainText('Шалгасан:');
  }
  // Never a guessed "the bank did not publish a rate".
  expect(await page.locator('#calc').innerText()).not.toContain('хүү нийтлэгдээгүй');
  await page.evaluate(() => showPage('home'));
  await expect(page.locator('#banksRow .bank-pill')).toHaveCount(data.banks.length);
  await expect(page.locator('body')).not.toContainText('бодит цагийн');
});

test('38. Bank comparison: 195 сая / 60 сая, shortfall (40% demo), exact minimum, unknown rate, term limit, input kept', async ({ page }, info) => {
  const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'banks.json'), 'utf8'));
  await page.evaluate(() => showPage('calc'));
  await page.waitForFunction(() => document.getElementById('bankTabs')?.children.length > 0);
  // The 40%-minimum demo product from the spec: 195,000,000 ₮ with 60,000,000 ₮ down.
  const demo = await page.evaluate(() => downRequirementText(evaluateProduct({ name: 'Демо', productName: 'Демо', verified: true, annualRateText: '16.8–21.6%', downPaymentText: '40%-иас багагүй', loanTermText: '240 сар хүртэл' }, 195e6, 60e6, 20)));
  expect(demo).toBe('Шаардлагатай: 78,000,000 ₮ · Дутуу: 18,000,000 ₮');

  await page.fill('#priceInput', '195000000');
  await page.fill('#downInput', '60000000');
  await page.locator('#downInput').blur();
  await page.evaluate(() => { document.getElementById('termSlider').value = 20; calculate(); });
  const golomt = data.banks.findIndex((b) => b.name === 'Голомт Банк');
  const gMin = parseInt(data.banks[golomt].downPaymentText.match(/(\d+)\s*%/)[1], 10);
  const gReq = Math.round(195e6 * gMin / 100);
  const fmtN = (n) => Math.round(n).toLocaleString('en-US');
  const gWant = 60e6 >= gReq ? `Шаардлагатай: ${fmtN(gReq)} ₮ · Урьдчилгааны доод шаардлага хангагдсан` : `Шаардлагатай: ${fmtN(gReq)} ₮ · Дутуу: ${fmtN(gReq - 60e6)} ₮`;
  await page.evaluate((i) => selectBank(i), golomt);
  await expect(page.locator('#downReqNotice')).toHaveText(gWant);
  // Switching banks never rewrites the buyer's own 60 сая ₮.
  await page.evaluate(() => selectBank(1));
  await expect(page.locator('#downInput')).toHaveValue('60,000,000');
  await page.evaluate((i) => selectBank(i), golomt);
  await expect(page.locator('#downInput')).toHaveValue('60,000,000');

  await page.click('#bankCompareBtn');
  await expect(page.locator('#bankCompare .bc-card')).toHaveCount(data.banks.length);
  await expect(page.locator('#bankCompare .bc-head')).toContainText('хүсэж буй зээл 135,000,000 ₮');
  await expect(page.locator('#bankCompare .bc-head')).toContainText('зээл батлагдсан гэсэн үг биш');
  const gCard = page.locator('#bankCompare .bc-card', { hasText: 'Голомт Банк' });
  await expect(gCard).toContainText(gWant);
  await expect(gCard).toContainText('Амины орон сууцны зээл');
  const pmt = (P, a, n) => { const r = a / 100 / 12, f = Math.pow(1 + r, n); return P * r * f / (f - 1); };
  await expect(gCard).toContainText(`${fmtN(pmt(135e6, 16.8, 240))} – ${fmtN(pmt(135e6, 21.6, 240))} ₮`);
  await expect(gCard).toContainText(data.banks[golomt].feeText);
  await expect(gCard.locator('a').last()).toHaveAttribute('href', data.banks[golomt].sourceUrl);
  // Unconfirmed official tariff: a labelled reference range when one is on file, otherwise an
  // empty payment with the reason — always with the optional field for the buyer's own rate.
  for (const b of data.banks.filter((x) => !x.verified)) {
    const c = page.locator('#bankCompare .bc-card', { hasText: b.name });
    if (b.referenceTerms) {
      await expect(c.locator('.bc-amount')).toHaveText(/^[\d,]+ – [\d,]+ ₮$/);
      await expect(c).toContainText('Урьдчилсан тооцоо');
    } else {
      await expect(c.locator('.bc-empty')).toHaveText('—');
      await expect(c).toContainText('Албан хүүг баталгаажуулж чадаагүй');
    }
    await expect(c.locator('.manual-rate-input')).toHaveValue('');
  }
  await expect(page.locator('#bankCompare .bc-type', { hasText: 'Хөнгөлөлттэй ипотек (6%)' }).first()).toBeVisible();
  await shot(page, info, 'bank-compare');

  // Exactly the minimum (from the data) meets the requirement — reported as that, not approval.
  await page.fill('#downInput', String(gReq));
  await page.locator('#downInput').blur();
  await expect(page.locator('#downReqNotice')).toHaveText(`Шаардлагатай: ${fmtN(gReq)} ₮ · Урьдчилгааны доод шаардлага хангагдсан`);
  await expect(gCard).toContainText('Урьдчилгааны доод шаардлага хангагдсан');
  // Desired term longer than the bank's 240-month maximum → reason shown, 20 years used.
  await page.evaluate(() => { document.getElementById('termSlider').value = 25; calculate(); });
  await expect(page.locator('#termLimitNotice')).toContainText('дээд хугацаа 20 жил');
  await expect(gCard).toContainText('Хүссэн 25 жил нь банкны дээд хугацаа 20 жилээс урт');

  // Product type: confirmed from the official page → shown with its source; otherwise said so.
  for (const b of data.banks) {
    const c = page.locator('#bankCompare .bc-card', { hasText: b.name });
    if (!b.productType) await expect(c.locator('.bc-type')).toHaveText('Бүтээгдэхүүний төрөл баталгаажаагүй');
    if (b.productTypeSource) await expect(c.locator(`a[href="${b.productTypeSource}"]`, { hasText: 'Төрлийг албан хуудсаар ' + b.productTypeCheckedAt })).toBeVisible();
  }

  // Nothing floats over the cards: the assistant button steps aside while the panel is open,
  // and the LAST card's amount, notes and source link are on top and clickable.
  await expect(page.locator('.bxa-fab')).toBeHidden();
  const last = page.locator('#bankCompare .bc-card').last();
  for (const target of [last.locator('.bc-rows dd').nth(2), last.locator('.bc-rows .bc-why').first(), last.locator('.bc-rows a').last()]) {
    await target.scrollIntoViewIfNeeded();
    await expect(target).toBeVisible();
    const onTop = await target.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const pts = [[r.left + 4, r.top + r.height / 2], [r.left + r.width / 2, r.top + r.height / 2], [r.right - 4, r.top + r.height / 2]];
      return pts.every(([x, y]) => { const hit = document.elementFromPoint(x, y); return hit && (hit === el || el.contains(hit) || hit.contains(el)); });
    });
    expect(onTop, 'бусад элемент халхлаагүй').toBe(true);
  }
  await last.locator('.bc-rows a').last().click({ trial: true });
  await shot(page, info, 'bank-compare-last-card');
});

test('39. Listings: pill counts, result label and visible cards agree (category, district, reset, hidden demo)', async ({ page }) => {
  const agree = async (cat) => {
    const cards = await page.locator('#listingsGrid .listing-card').count();
    await expect(page.locator('#filterCountLabel')).toHaveText(new RegExp('^' + cards + ' зар'));
    await expect(page.locator('#cnt-' + cat)).toHaveText(String(cards));
    return cards;
  };
  await page.evaluate(() => showPage('listings'));
  // Wait for the seeded Firestore listings too (demo listings render first) — measure a settled list.
  await page.waitForFunction(() => listings.filter((l) => l.firestoreId && /^test-/.test(l.firestoreId)).length >= 9);
  await page.waitForSelector('#listingsGrid .listing-card');
  const all = await agree('all');
  await page.click('.filter-bar .filter-pill[data-cat="apartment"]');
  const apt = await agree('apartment');
  expect(apt).toBeLessThanOrEqual(all);
  await page.click('.filter-bar .filter-pill[data-cat="all"]');
  await page.selectOption('#fDistrict', 'khan-uul');
  await page.evaluate(() => applyListingFilter());
  const kh = await agree('all');
  expect(kh).toBeLessThan(all);
  await page.evaluate(() => resetFilters());
  expect(await agree('all')).toBe(all);
  // A listing that disappears after the first render (e.g. hidden by an admin): counts follow.
  await page.evaluate(() => {
    const i = listings.findIndex((l) => l.firestoreId);
    listings.splice(i, 1);
    renderListings(getFilteredListings());
  });
  expect(await agree('all')).toBe(all - 1);
});

test('40. 400 сая / 120 сая / 240 сар: official-rate banks compute directly; unconfirmed bank uses the buyer\'s own rate (per product, session only)', async ({ page }, info) => {
  const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'banks.json'), 'utf8'));
  // Independent annuity formula — the expected numbers are NOT taken from the app.
  const pmt = (P, a, n) => { const r = a / 100 / 12, f = Math.pow(1 + r, n); return P * r * f / (f - 1); };
  const fmtN = (n) => Math.round(n).toLocaleString('en-US');
  const idx = (re) => data.banks.findIndex((b) => re.test(b.name));
  const golomt = idx(/Голомт/), tdb = idx(/Худалдаа Хөгжлийн/), capitron = idx(/Капитрон/), khan = idx(/Хаан/);

  await page.evaluate(() => showPage('calc'));
  await page.waitForFunction(() => document.getElementById('bankTabs')?.children.length > 0);
  await page.fill('#priceInput', '400000000');
  await page.fill('#downInput', '120000000');
  await page.locator('#downInput').blur();
  await page.evaluate(() => { document.getElementById('termSlider').value = 20; calculate(); });
  await expect(page.locator('#termVal')).toHaveText('240 сар (20 жил)');

  // 1) Official rate (range) — Голомт 16.8% at the bottom of its published range.
  await page.evaluate((i) => selectBank(i), golomt);
  await expect(page.locator('#monthlyAmt')).toHaveText(fmtN(pmt(280e6, 16.8, 240)) + ' ₮');
  await expect(page.locator('#monthlyRateNote')).toHaveText('Албан хүү 16.8%');
  await expect(page.locator('#loanAmt')).toHaveText('280,000,000₮');

  // 2) Official tiered rate — ХХБ: 120/400 = 30.0% down → "20.0%–30.0%" tier → 20.40%.
  const tier = data.banks[tdb].rateTiers.find((t) => 30 >= t.downMinPct && (t.downMaxPct == null || 30 <= t.downMaxPct));
  await page.evaluate((i) => selectBank(i), tdb);
  await expect(page.locator('#monthlyAmt')).toHaveText(fmtN(pmt(280e6, tier.rate, 240)) + ' ₮');
  await expect(page.locator('#monthlyRateNote')).toContainText(tier.label);
  await expect(page.locator('#monthlyRateNote')).toContainText(String(tier.rate).replace(/0+$/, ''));

  // 3) Капитрон now has an official, sourced rate (нийтийн орон сууц 20.40–24.00%, 180 сар max).
  await page.evaluate((i) => selectBank(i), capitron);
  await expect(page.locator('#termLimitNotice')).toContainText('дээд хугацаа 15 жил');
  await expect(page.locator('#monthlyAmt')).toHaveText(fmtN(pmt(280e6, 20.4, 180)) + ' ₮');
  await expect(page.locator('#manualRateInput')).toHaveCount(0);

  // 4) ХААН: official tariff unconfirmed → the Zary.mn reference range appears at once (monthly
  // rate 1.7–1.8% used directly), clearly labelled; the annual-rate field is optional.
  // Picked the way a visitor does it — a tab click — so the mobile scroll-to-field runs.
  const pmtM = (P, r, n) => { const f = Math.pow(1 + r, n); return P * r * f / (f - 1); };
  const zRange = `${fmtN(pmtM(280e6, 0.017, 240))} – ${fmtN(pmtM(280e6, 0.018, 240))} ₮`;
  await page.locator(`#bankTabs .bank-tab[data-idx="${khan}"]`).click();
  await expect(page.locator('#monthlyAmt')).toHaveText(zRange);
  await expect(page.locator('#monthlyRateNote')).toContainText('Урьдчилсан тооцоо');
  await expect(page.locator('#heroRateEntry #manualRateInput')).toHaveValue('');
  await expect(page.locator('#heroRateEntry .manual-rate-label')).toContainText('ЖИЛИЙН');
  await expect(page.locator('#heroRateEntry .manual-rate-suffix')).toHaveText('% / жил');
  await expect(page.locator('#manualRateInput')).toBeInViewport();
  await expect(page.locator('#bankInfoCard')).not.toContainText(/zary/i);
  await expect(page.locator('#bankInfoCard')).toContainText('Баталгаажаагүй');
  expect((await page.locator('#bankInfoCard').innerText()).match(/Тодорхойгүй/g) || []).toHaveLength(0);
  expect(await page.locator('#bankInfoCard').innerText()).not.toMatch(/captcha|404|Хуудас олдсонгүй/i);
  await expect(page.locator('#downReqNotice')).toContainText('Жишиг нөхцөлийн 20%-ийн урьдчилгаа');
  await expect(page.locator('#downReqNotice')).toContainText('албан нөхцөл биш');
  await expect(page.locator('#totalInterestRow')).toBeHidden();
  await page.fill('#manualRateInput', '18');
  const k18 = fmtN(pmt(280e6, 18, 240)) + ' ₮';
  await expect(page.locator('#monthlyAmt')).toHaveText(k18);
  await expect(page.locator('#monthlyRateNote')).toContainText('Таны оруулсан жилийн хүүгээр тооцов (18%)');
  // "5 жил тутам хувьсах" → first-period payment only; no whole-term interest or savings.
  await expect(page.locator('#monthlyHeroLabel')).toHaveText('Оруулсан хүүгээр тооцсон эхний үеийн сарын төлбөр');
  await expect(page.locator('#totalInterestRow')).toBeHidden();
  await expect(page.locator('#totalPayRow')).toBeHidden();
  await expect(page.locator('#savedInterest')).toHaveText('—');

  // Same inputs → same amount in the comparison card; editing the rate updates both.
  await page.click('#bankCompareBtn');
  const kCard = page.locator('#bankCompare .bc-card', { hasText: 'Хаан Банк' });
  await expect(kCard.locator('.bc-amount')).toHaveText(k18);
  await expect(kCard).toContainText('Таны оруулсан жилийн хүүгээр тооцов (18%)');
  await expect(kCard.locator('.manual-rate-input')).toHaveValue('18');
  await kCard.locator('.manual-rate-input').fill('19.5');
  const k195 = fmtN(pmt(280e6, 19.5, 240)) + ' ₮';
  await expect(kCard.locator('.bc-amount')).toHaveText(k195);
  await expect(page.locator('#monthlyAmt')).toHaveText(k195);
  await expect(page.locator('#manualRateInput')).toHaveValue('19.5');
  // Golomt's card is unaffected by the rate typed for ХААН.
  const gCard = page.locator('#bankCompare .bc-card', { hasText: 'Голомт Банк' });
  await expect(gCard.locator('.bc-amount')).toHaveText(`${fmtN(pmt(280e6, 16.8, 240))} – ${fmtN(pmt(280e6, 21.6, 240))} ₮`);
  await shot(page, info, 'user-rate');

  // The typed rate belongs to ХААН's product only — another unconfirmed product never inherits it,
  // and it is never written into the bank data.
  const leak = await page.evaluate(() => evaluateProduct({ name: 'Өөр банк', productName: 'Орон сууцны зээл', verified: false, annualRateText: 'Тодорхойгүй', downPaymentText: 'Тодорхойгүй', loanTermText: 'Тодорхойгүй' }, 400e6, 120e6, 20).rate);
  expect(leak).toBeNull();
  expect(await page.evaluate(() => banks.find((b) => /Хаан/.test(b.name)).annualRateText)).toBe('Тодорхойгүй');

  // Clearing the buyer's rate brings the Zary.mn reference range back, in both views.
  await kCard.locator('.manual-rate-input').fill('');
  await expect(kCard.locator('.bc-amount')).toHaveText(zRange);
  await expect(page.locator('#monthlyAmt')).toHaveText(zRange);

  // Cash mode hides every loan field, including the rate field.
  await page.evaluate(() => selectBank(-1));
  await expect(page.locator('#monthlyAmt')).toHaveText('400,000,000 ₮');
  for (const id of ['downRow', 'termRow', 'rateRow', 'rateUnverifiedNotice', 'heroRateEntry', 'summaryRows', 'earlyPayoffPanel']) await expect(page.locator('#' + id)).toBeHidden();
});

test('41. No demo content on the public site; empty / loading / error states are distinct', async ({ page }) => {
  // Real data only: every listing in memory comes from Firestore (or the visitor's own submission).
  await page.evaluate(() => showPage('listings'));
  await page.waitForFunction(() => listingsLoadState === 'ready' && listings.length > 0);
  expect(await page.evaluate(() => listings.filter((l) => l.isDemo || !(l.firestoreId || l.userSubmitted)).length)).toBe(0);
  expect(await page.evaluate(() => Object.keys(sellerData).every((id) => listings.some((l) => String(l.id) === id)))).toBe(true);
  for (const where of ['home', 'listings', 'rent', 'feed']) {
    await page.evaluate((w) => showPage(w), where);
    await expect(page.locator('.badge.demo:visible')).toHaveCount(0);
    expect(await page.locator('body').innerText(), where).not.toMatch(/Жишээ зар|Demo зар|Туршилтын хувилбар|demo горимд/);
  }
  await expect(page.locator('#betaBar')).toHaveCount(0);
  await page.evaluate(() => showPage('feed'));
  await expect(page.locator('#feedPosts')).toContainText('Одоогоор пост байхгүй');
  await expect(page.locator('.promoted-card')).toHaveCount(0);

  // An empty catalogue reads "Одоогоор зар байхгүй" on every listing surface — and nothing
  // ever refills it with sample cards.
  await page.evaluate(() => {
    listings.length = 0; listingsLoadState = 'ready';
    renderHomeListings(); renderFeaturedListings(); renderListings(getFilteredListings()); renderRentListings(); updateCatPillCounts();
  });
  for (const grid of ['#homeListingsGrid', '#homeFeaturedGrid', '#listingsGrid', '#rentGrid']) {
    await expect(page.locator(grid)).toContainText('Одоогоор зар байхгүй');
    await expect(page.locator(grid + ' .listing-card')).toHaveCount(0);
  }
  await expect(page.locator('#cnt-all')).toHaveText('0');
  await expect(page.locator('#filterCountLabel')).toHaveText('Одоогоор зар байхгүй');
  await expect(page.locator('#rentFilterCountLabel')).toHaveText('Одоогоор зар байхгүй');
  // Still loading is not "0 listings"; a failed load says so and offers a retry.
  await page.evaluate(() => { listingsLoadState = 'loading'; renderHomeListings(); renderListings(getFilteredListings()); });
  await expect(page.locator('#homeListingsGrid')).toContainText('Зар ачаалж байна');
  await expect(page.locator('#homeListingsGrid')).not.toContainText('Одоогоор зар байхгүй');
  await page.evaluate(() => { showPage('listings'); listingsLoadState = 'error'; renderListings(getFilteredListings()); });
  await expect(page.locator('#listingsGrid')).toContainText('Зар ачаалахад алдаа гарлаа');
  await expect(page.locator('#listingsGrid button', { hasText: 'Дахин оролдох' })).toBeVisible();
});

test('42. ХААН via Zary.mn reference: 160/32/300 → 2,189,936–2,314,970 ₮; 400/40 shortfall; detail = comparison', async ({ page }, info) => {
  await page.evaluate(() => showPage('calc'));
  await page.waitForFunction(() => document.getElementById('bankTabs')?.children.length > 0);
  const khan = await page.evaluate(() => banks.findIndex((b) => /Хаан/.test(b.name)));
  // 160,000,000 ₮ · 32,000,000 ₮ down · 300 months (25 years — the Zary maximum).
  await page.fill('#priceInput', '160000000');
  await page.fill('#downInput', '32000000');
  await page.locator('#downInput').blur();
  await page.evaluate(() => { document.getElementById('termSlider').value = 25; calculate(); });
  await page.locator(`#bankTabs .bank-tab[data-idx="${khan}"]`).click();
  await expect(page.locator('#monthlyAmt')).toHaveText('2,189,936 – 2,314,970 ₮');
  await expect(page.locator('#monthlyRateNote')).toContainText('Урьдчилсан тооцоо');
  await expect(page.locator('#monthlyRateNote')).toContainText('сарын хүү 1.7%–1.8%');
  await expect(page.locator('#termLimitNotice')).toBeHidden();
  await page.click('#bankCompareBtn');
  const kCard = page.locator('#bankCompare .bc-card', { hasText: 'Хаан Банк' });
  await expect(kCard.locator('.bc-amount')).toHaveText('2,189,936 – 2,314,970 ₮');
  await expect(kCard).toContainText('Урьдчилсан тооцоо');

  // 400,000,000 ₮ with only 40,000,000 ₮ down: the buyer's 40 сая stays; Zary's 20% is 40 сая short.
  await page.fill('#priceInput', '400000000');
  await page.fill('#downInput', '40000000');
  await page.locator('#downInput').blur();
  await expect(page.locator('#downInput')).toHaveValue('40,000,000');
  await expect(page.locator('#downReqNotice')).toHaveText('Жишиг нөхцөлийн 20%-ийн урьдчилгаанд 40,000,000 ₮ дутна');
  await expect(kCard).toContainText('Жишиг нөхцөлийн 20%-ийн урьдчилгаанд 40,000,000 ₮ дутна');
  const pmtM = (P, r, n) => { const f = Math.pow(1 + r, n); return P * r * f / (f - 1); };
  const fmtN = (n) => Math.round(n).toLocaleString('en-US');
  const want = `${fmtN(pmtM(360e6, 0.017, 300))} – ${fmtN(pmtM(360e6, 0.018, 300))} ₮`;
  await expect(page.locator('#monthlyAmt')).toHaveText(want);
  await expect(kCard.locator('.bc-amount')).toHaveText(want);
  // Switching away and back keeps the buyer's own numbers.
  await page.evaluate(() => selectBank(0));
  await page.locator(`#bankTabs .bank-tab[data-idx="${khan}"]`).click();
  await expect(page.locator('#downInput')).toHaveValue('40,000,000');
  await expect(page.locator('#monthlyAmt')).toHaveText(want);
  // The official tariff fields are untouched — the reference lives apart.
  expect(await page.evaluate(() => { const b = banks.find((x) => /Хаан/.test(x.name)); return [b.verified, b.annualRateText, b.downPaymentText]; })).toEqual([false, 'Тодорхойгүй', 'Тодорхойгүй']);
  await shot(page, info, 'khan-zary');
});

test('43. Home banks strip: one row, logo + name only, swipe on touch / arrows on desktop, official links', async ({ page }, info) => {
  const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'banks.json'), 'utf8'));
  await page.evaluate(() => showPage('home'));
  const pills = page.locator('#banksRow .bank-pill:not(.skeleton-pill)');
  await expect(pills).toHaveCount(data.banks.length);
  // One row — never wraps.
  const tops = await pills.evaluateAll((els) => [...new Set(els.map((e) => Math.round(e.getBoundingClientRect().top)))]);
  expect(tops).toHaveLength(1);
  // Logo + name only; each links to the bank's official page.
  for (let i = 0; i < data.banks.length; i++) {
    const p = pills.nth(i);
    expect((await p.textContent()).replace(/\s+/g, ' ').trim()).toBe(data.banks[i].short + ' ' + data.banks[i].name);
    await expect(p).toHaveAttribute('href', data.banks[i].sourceUrl);
    await expect(p).toHaveAttribute('target', '_blank');
  }
  const row = page.locator('#banksRow');
  const m = await row.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth, ox: getComputedStyle(el).overflowX, touch: matchMedia('(hover: none)').matches }));
  expect(m.ox).toBe('auto');
  if (m.sw > m.cw + 2) {
    if (m.touch) {
      // Touch: no arrows, the row itself scrolls sideways.
      await expect(page.locator('#banksNext')).toBeHidden();
      await row.evaluate((el) => { el.scrollLeft = 200; });
      expect(await row.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
    } else {
      // Pointer: arrow buttons scroll the row.
      await expect(page.locator('#banksNext')).toBeVisible();
      await expect(page.locator('#banksPrev')).toBeDisabled();
      await page.click('#banksNext');
      await expect.poll(() => row.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
      await expect(page.locator('#banksPrev')).toBeEnabled();
    }
  } else {
    await expect(page.locator('#banksNext')).toBeHidden();
  }
  // A narrower desktop window: the row no longer fits → arrows appear and scroll it.
  if (!m.touch) {
    await page.setViewportSize({ width: 820, height: 800 });
    await expect(page.locator('#banksNext')).toBeVisible();
    await expect(page.locator('#banksPrev')).toBeDisabled();
    expect(await pills.evaluateAll((els) => new Set(els.map((e) => Math.round(e.getBoundingClientRect().top))).size)).toBe(1);
    await page.click('#banksNext');
    await expect.poll(() => row.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
    await expect(page.locator('#banksPrev')).toBeEnabled();
    await page.locator('#banks').scrollIntoViewIfNeeded();
    await shot(page, info, 'banks-strip-narrow');
    await page.setViewportSize({ width: 1366, height: 900 });
  }
  await page.locator('#banks').scrollIntoViewIfNeeded();
  await shot(page, info, 'banks-strip');
  // The calculator keeps its own full bank tabs (rate · check date).
  await page.evaluate(() => showPage('calc'));
  await expect(page.locator('#bankTabs .bank-tab').first()).toContainText('Шалгасан:');
});
