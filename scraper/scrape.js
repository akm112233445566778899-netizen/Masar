// مِسَار — يقرأ كل أوامر الصرف من فنار مع مراحلها.
// إذا Supabase مربوط: يحفظها هناك وكل شركة تشوف أوامرها بس. وإذا مو مربوط: يكتب site/data.json مثل قبل.

import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { encryptJSON, normText, normCompany } from '../site/core.js';
import {
  ROOT, config, DEBUG, DEBUG_DIR, need, log, sleep, dumpStructure, dismissOverlays, openFanar,
} from './common.js';
import { supa, ok } from './supabase.js';

const OUT = process.env.MASAR_OUT || path.join(ROOT, 'site', 'data.json');

// ---------- قراءة بطاقات أوامر الصرف ----------
const O = config.orders;
const F = config.fields;
const LABELS = Object.values(F);
let detailsDumped = false;

// في وضع الفحص: نسجّل شكل ردود الـ API (أسماء الحقول وأنواعها فقط، بدون قيم)
const apiShapes = {};
function shapeOf(v, depth = 0) {
  if (depth > 6) return '…';
  if (Array.isArray(v)) return v.length ? [`len=${v.length}`, shapeOf(v[0], depth + 1)] : [];
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shapeOf(x, depth + 1)]));
  return v === null ? 'null' : typeof v;
}
function watchApi(page) {
  if (!DEBUG) return;
  page.on('response', async (res) => {
    try {
      if (!/json/i.test(res.headers()['content-type'] || '')) return;
      const u = new URL(res.url());
      apiShapes[`${res.request().method()} ${u.pathname}`] = shapeOf(await res.json());
    } catch { /* تجاهل */ }
  });
}

async function countToggles(page) {
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return page.getByText(new RegExp(`${esc(O.showDetailsText)}|${esc(O.hideDetailsText)}`)).count();
}

async function loadAllCards(page) {
  let last = -1;
  let stable = 0;
  for (let k = 0; k < 300 && stable < 3; k++) {
    const n = await countToggles(page);
    if (n === last) stable++; else { stable = 0; last = n; }
    await page.evaluate(() => {
      window.scrollTo(0, document.body.scrollHeight);
      document.querySelectorAll('*').forEach((el) => { if (el.scrollHeight > el.clientHeight + 50) el.scrollTop = el.scrollHeight; });
      window.dispatchEvent(new Event('scroll'));
    });
    const more = page.getByRole('button', { name: /عرض المزيد|تحميل المزيد|المزيد/ }).first();
    if ((await more.count()) && (await more.isVisible())) await more.click().catch(() => {});
    await sleep(700);
  }
  return last;
}

async function clickTab(page, label) {
  return page.evaluate((label) => {
    const norm = (s) => (s || '').replace(/[0-9٠-٩\u064B-\u065F\u0670]/g, '').replace(/\s+/g, ' ').trim();
    const btn = [...document.querySelectorAll('button, [role=tab], a')].find((b) => norm(b.innerText) === norm(label));
    if (!btn) return { found: false };
    const m = (btn.innerText || '').match(/[0-9]+/);
    btn.click();
    return { found: true, count: m ? Number(m[0]) : null };
  }, label);
}

async function dumpFirstDetails(page) {
  if (!DEBUG || detailsDumped) return;
  detailsDumped = true;
  const btn = page.getByText(O.showDetailsText, { exact: false }).first();
  if (!(await btn.count())) return;
  await clickToggle(btn).catch(() => {});
  await sleep(2500);
  await dumpStructure(page, '3-details');
  const hide = page.getByText(O.hideDetailsText, { exact: false }).first();
  if (await hide.count()) await clickToggle(hide).catch(() => {});
  await sleep(500);
}

// "عرض التفاصيل" في فنار نص ما ينضغط؛ اللي ينضغط هو رأس البطاقة (role=button). نضغطه، وإذا ما فيه نضغط النص بالقوة
async function clickToggle(t) {
  await dismissOverlays(t.page());
  await t.scrollIntoViewIfNeeded({ timeout: 5000 }).catch(() => {});
  const header = t.locator('xpath=ancestor::*[@role="button" or self::button][1]');
  const target = (await header.count()) ? header : t;
  try {
    return await target.click({ timeout: 5000, force: target === t });
  } catch {
    await dismissOverlays(t.page());
    return target.click({ timeout: 5000, force: true });
  }
}

// يفتح تفاصيل كل بطاقة ويقرأ الخانات حسب عناوينها (مو حسب تصميم الصفحة)
async function readCards(page, deadline) {
  await dumpFirstDetails(page);
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // أصغر عنصر مكتوب عليه "عرض التفاصيل" أو "إخفاء التفاصيل" — نضغطه بضغطة ماوس حقيقية
  const toggles = page.getByText(new RegExp(`${esc(O.showDetailsText)}|${esc(O.hideDetailsText)}`));
  const n = await toggles.count();
  const results = [];
  let failed = 0;
  let timedOut = false;

  const inCard = (el, { o, labels, mode }) => {
    // البطاقة = أكبر عنصر فوق الزر ما فيه إلا زر تفاصيل واحد (عشان نشمل التفاصيل اللي تنفتح تحت رأس البطاقة)
    const toggleCount = (x) => ((x.innerText || '').split(o.showDetailsText).length - 1)
      + ((x.innerText || '').split(o.hideDetailsText).length - 1);
    let card = el;
    while (card.parentElement && card.parentElement !== document.body && toggleCount(card.parentElement) <= 1) card = card.parentElement;
    if (mode === 'has') return (card.innerText || '').includes(o.detailsMarker);
    const esc2 = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const els = [card, ...card.querySelectorAll('*')];
    const texts = els.map((e) => (e.innerText || '').trim());
    const out = {};
    for (const lab of labels) {
      const re = new RegExp(`^${esc2(lab)}\\s*[:：]\\s*([^\\n]+)`);
      let best = null;
      const offer = (v) => {
        v = (v || '').split('\n').map((x) => x.trim()).filter(Boolean)[0] || '';
        if (v && (best === null || v.length < best.length)) best = v;
      };
      els.forEach((e, i) => {
        const t = texts[i];
        if (!t || t.length > 400) return;
        if (t === lab || t === `${lab}:` || t === `${lab} :`) {
          const sib = e.nextElementSibling && (e.nextElementSibling.innerText || '').trim();
          if (sib) return offer(sib);
          const p = (e.parentElement && e.parentElement.innerText || '').trim();
          if (p.startsWith(lab)) offer(p.slice(lab.length).replace(/^[\s:：]+/, ''));
          return;
        }
        const m = t.match(re);
        if (m) offer(m[1]);
      });
      if (best !== null) out[lab] = best;
    }
    // مراحل الاعتماد: كل مربع فيه عنوان (اعتماد/إقفال) وتحته قيمة
    const stages = [];
    const seen = new Set();
    card.querySelectorAll('*').forEach((e) => {
      const kids = [...e.children];
      if (kids.length !== 2 || kids[0].children.length) return;
      const lab = (kids[0].innerText || '').trim();
      if (!lab || lab.length > 40 || seen.has(lab) || !/اعتماد|إقفال|الإقفال|اقفال/.test(lab)) return;
      seen.add(lab);
      const val = (kids[1].innerText || '').split('\n').map((x) => x.trim()).filter(Boolean).join(' • ')
        .replace(/(\s*•\s*)+/g, ' • ').replace(/^•\s*|\s*•$/g, '').trim();
      stages.push({ label: lab, value: val });
    });
    out.__stages = stages;
    return out;
  };
  const args = (mode) => ({ o: O, labels: LABELS, mode });

  for (let i = 0; i < n; i++) {
    if (Date.now() > deadline) { timedOut = true; break; }
    const t = toggles.nth(i);
    try {
      let open = await t.evaluate(inCard, args('has'));
      for (let attempt = 0; attempt < 2 && !open; attempt++) {
        if ((await t.innerText()).includes(O.showDetailsText)) await clickToggle(t);
        for (let w = 0; w < 40 && !open; w++) {
          await sleep(150);
          open = await t.evaluate(inCard, args('has'));
        }
      }
      if (!open) failed++;
      results.push(await t.evaluate(inCard, args('read')));
      if (open && (await t.innerText()).includes(O.hideDetailsText)) await clickToggle(t).catch(() => {});
    } catch {
      failed++;
    }
    // إذا أول 5 بطاقات كلها ما انفتحت، نوقف بدل ما نضيّع الوقت
    if (i === 4 && failed === 5) throw new Error('ما قدرت أفتح «عرض التفاصيل» في أول 5 أوامر. شغّل وضع الفحص وأرسل ملف masar-debug.');
  }
  return { results, failed, timedOut, total: n };
}

function toRecord(d, tab) {
  const r = {};
  for (const [key, label] of Object.entries(F)) r[key] = d[label] ?? '';
  if (!r.status) r.status = tab || '';
  r.stages = d.__stages || [];
  return r;
}

async function readAllOrders(page) {
  watchApi(page);
  log('فتح صفحة أوامر الصرف…');
  await page.goto(config.ordersUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle').catch(() => {});
  await sleep(2000);
  await dismissOverlays(page);
  await dumpStructure(page, '2-orders');

  const deadline = Date.now() + (O.maxMinutes || 20) * 60_000;
  const byId = new Map();
  let usedTabs = false;

  const collect = async (tab) => {
    await loadAllCards(page);
    const res = await readCards(page, deadline);
    res.results.forEach((d, i) => {
      const rec = toRecord(d, tab);
      byId.set(rec.orderNo || `${tab}#${i}`, rec);
    });
    log(`${tab || 'الصفحة'}: ${res.results.length} أمر${res.failed ? ` (${res.failed} ما انفتحت تفاصيلها)` : ''}`);
    return res.timedOut;
  };

  for (const tab of O.tabs || []) {
    if (Date.now() > deadline) { log('انتهى الوقت المسموح، نكمل باللي انقرأ.'); break; }
    await dismissOverlays(page);
    const r = await clickTab(page, tab);
    if (!r.found) { log(`ما لقيت تبويب: ${tab}`); continue; }
    usedTabs = true;
    if (r.count === 0) { log(`${tab}: 0`); continue; }
    await page.waitForLoadState('networkidle').catch(() => {});
    await sleep(1500);
    if (await collect(tab)) { log('انتهى الوقت المسموح، نكمل باللي انقرأ.'); break; }
  }
  if (!usedTabs) await collect('');

  if (DEBUG) {
    await fs.mkdir(DEBUG_DIR, { recursive: true });
    await fs.writeFile(path.join(DEBUG_DIR, 'api-shapes.json'), JSON.stringify(apiShapes, null, 2));
    const all = [...byId.values()];
    const filled = Object.fromEntries(Object.keys(F).map((k) => [k, all.filter((r) => r[k]).length]));
    log(`الخانات المقروءة (عدد الأوامر اللي فيها قيمة): ${JSON.stringify(filled)}`);
  }
  return [...byId.values()];
}

// ---------- بناء ملف البيانات: كل أوامر الصرف مع مراحلها ----------
// إذا فيه سر MASAR_ADMIN_PASS: البيانات تتشفّر والصفحة تطلب كلمة مرور. وإذا ما فيه: الصفحة مفتوحة.
const ITERATIONS = 300000;
async function buildData(all, isMaint) {
  const rows = all.map((o) => ({
    no: o.orderNo, company: o.company, amount: o.amount, description: o.description, department: o.department,
    status: o.status, updated: o.updated, submitted: o.submitted, m: isMaint(o), stages: o.stages || [],
  }));
  const updatedAt = new Date().toISOString();
  let data;
  const pass = process.env.MASAR_ADMIN_PASS;
  if (pass) {
    const salt = crypto.randomBytes(16);
    const material = await globalThis.crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
    const key = await globalThis.crypto.subtle.deriveKey(
      { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt'],
    );
    data = { v: 3, enc: true, salt: salt.toString('base64'), iterations: ITERATIONS, updatedAt, ...(await encryptJSON(key, rows)) };
  } else {
    data = { v: 3, enc: false, updatedAt, rows };
  }
  await fs.mkdir(path.dirname(OUT), { recursive: true });
  await fs.writeFile(OUT, JSON.stringify(data));
  const withStages = rows.filter((r) => r.stages.length).length;
  log(`تم: ${rows.length} أمر صرف (${rows.filter((r) => r.m).length} صيانة، ${withStages} فيها مراحل الاعتماد)${pass ? '، مشفّرة بكلمة مرور' : ''}.`);
}

// ---------- حفظ الأوامر في Supabase وربط كل أمر بشركته ----------
async function syncSupabase(sb, rows) {
  const companies = ok(await sb.from('companies').select('id, fanar_name'), 'companies');
  const keys = companies.map((c) => ({ id: c.id, key: normCompany(c.fanar_name || '') })).filter((c) => c.key);
  const now = new Date().toISOString();
  let linked = 0;
  const recs = rows.filter((r) => r.no).map((r) => {
    const k = normCompany(r.company || '');
    const hit = k ? keys.find((c) => k === c.key || k.includes(c.key)) : null;
    if (hit) linked++;
    return { ...r, company_id: hit ? hit.id : null, synced_at: now };
  });
  for (let i = 0; i < recs.length; i += 200) {
    ok(await sb.from('orders').upsert(recs.slice(i, i + 200), { onConflict: 'no' }), 'orders upsert');
  }
  log(`Supabase: ${recs.length} أمر صرف، منها ${linked} مربوطة بشركات مسجّلة.`);
}

// ---------- قائمة الدور من نموذج «أمر صرف جديد» (للقائمة المنسدلة في مِسَار) ----------
async function syncHouses(sb, page) {
  if (!config.newOrderUrl || /ضع/.test(config.newOrderUrl)) return;
  try {
    await page.goto(config.newOrderUrl, { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle').catch(() => {});
    await sleep(1500);
    await dismissOverlays(page);
    const input = page.getByPlaceholder(config.newOrder.housePlaceholder).first();
    await input.waitFor({ timeout: 20_000 });
    const listed = await input.evaluate((el) => (el.list ? [...el.list.options].map((o) => (o.value || o.textContent).trim()).filter(Boolean) : null));
    if (listed && listed.length) {
      const now0 = new Date().toISOString();
      ok(await sb.from('houses').upsert([...new Set(listed)].map((name) => ({ name, updated_at: now0 })), { onConflict: 'name' }), 'houses');
      log(`قائمة الدور: ${new Set(listed).size}.`);
      return;
    }
    const leafTexts = () => page.evaluate(() => [...document.querySelectorAll('body *')]
      .filter((e) => !e.children.length).map((e) => (e.textContent || '').trim()).filter((t) => t && t.length < 80));
    const before = new Set(await leafTexts());
    await page.getByPlaceholder(config.newOrder.housePlaceholder).first().click();
    await sleep(1500);
    const after = await leafTexts();
    const houses = [...new Set(after.filter((t) => !before.has(t) && /^(دار|إدارة|ادارة|حي|مركز|مجمع)/.test(t)))];
    if (houses.length < 3) { log(`قائمة الدور: ما انقرأت (${houses.length}).`); return; }
    const now = new Date().toISOString();
    ok(await sb.from('houses').upsert(houses.map((name) => ({ name, updated_at: now })), { onConflict: 'name' }), 'houses');
    log(`قائمة الدور: ${houses.length}.`);
    await page.keyboard.press('Escape').catch(() => {});
  } catch (e) {
    log(`قائمة الدور: تعذّر قراءتها (${e.message.slice(0, 80)}).`);
  }
}

// ---------- التشغيل ----------
const browser = await chromium.launch({ headless: true });
try {
  const s = await openFanar(browser, config.ordersUrl);
  let all;
  try {
    all = await readAllOrders(s.page);
  } catch (err) {
    // الجلسة القديمة أحياناً تفتح الصفحة بس ما تفتح التفاصيل: ندخل من جديد ونعيد مرة وحدة
    if (!s.usedSaved || !/عرض التفاصيل/.test(err.message)) throw err;
    log('الجلسة المحفوظة قديمة وما تفتح التفاصيل، ندخل من جديد…');
    await s.relogin();
    all = await readAllOrders(s.page);
  }
  if (!all.length) throw new Error('ما انقرأ أي أمر صرف — ما راح نحدّث الصفحة عشان ما تنمسح البيانات القديمة.');
  const only = config.onlyMaintenance;
  const wanted = (only?.contains || []).map(normText);
  const isMaint = (o) => {
    const v = normText(o[only?.field || 'description']);
    return !!v && wanted.some((w) => v.includes(w));
  };
  const sb = await supa();
  if (sb) {
    const rows = all.map((o) => ({
      no: o.orderNo, company: o.company, amount: o.amount, description: o.description, department: o.department,
      status: o.status, updated: o.updated, submitted: o.submitted, m: isMaint(o), stages: o.stages || [],
    }));
    await syncSupabase(sb, rows);
    await syncHouses(sb, s.page);
    // ما ننشر ملف بيانات عام: البيانات صارت في Supabase وكل شركة تشوف حقها بس
    await fs.rm(OUT, { force: true });
  } else {
    await buildData(all, isMaint);
  }
} catch (err) {
  console.error('[مسار] خطأ:', err.message);
  process.exitCode = 1;
} finally {
  await browser.close();
}
