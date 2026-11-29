// تعبئة نموذج «أمر صرف جديد» في فنار وضغط «رفع الأمر»
import { config, sleep, dismissOverlays, dumpStructure } from './common.js';
import { normAmount } from '../site/core.js';

const N = config.newOrder;

// ---------- تعبئة النموذج ----------
async function pickHouse(page, house) {
  const input = page.getByPlaceholder(N.housePlaceholder).first();
  // قائمة الدور في فنار ممكن تكون datalist (قائمة المتصفح) أو قائمة داخل الصفحة
  const listed = await input.evaluate((el) => (el.list ? [...el.list.options].map((o) => (o.value || o.textContent).trim()) : null));
  if (listed) {
    if (!listed.includes(house)) throw new Error(`الدار «${house}» مو موجودة في قائمة فنار`);
    await input.click();
    await input.fill(house);
    await input.dispatchEvent('change');
    await input.press('Tab');
    await sleep(1500);
    return;
  }
  await input.click();
  await input.fill(house);
  await sleep(800);
  const opt = page.getByText(house, { exact: true }).filter({ visible: true });
  const n = await opt.count();
  if (!n) throw new Error(`الدار «${house}» مو موجودة في قائمة فنار`);
  await opt.nth(n - 1).click();
  await sleep(1200);
}

async function pickType(page, code) {
  // نوع الطلب: قائمة تتعبّى بعد اختيار الدار. ندوّر على الخيار اللي فيه رقم البند
  for (let w = 0; w < 30; w++) {
    const found = await page.evaluate((code) => {
      for (const sel of document.querySelectorAll('select')) {
        const o = [...sel.options].find((x) => x.textContent.includes(code));
        if (o) return { ok: true, value: o.value, label: o.textContent.trim() };
      }
      return { ok: false };
    }, code);
    if (found.ok) {
      const sel = page.locator('select').filter({ has: page.locator('option', { hasText: code }) }).first();
      await sel.selectOption(found.value);
      return found.label;
    }
    await sleep(300);
  }
  throw new Error(`نوع الطلب ${code} مو موجود لهذي الدار`);
}

async function visibleErrors(page) {
  return page.evaluate(() => [...document.querySelectorAll('body *')]
    .filter((e) => !e.children.length && e.offsetParent !== null)
    .filter((e) => {
      const c = getComputedStyle(e).color.match(/\d+/g)?.map(Number) || [];
      return c.length >= 3 && c[0] > 150 && c[1] < 90 && c[2] < 90; // نص أحمر
    })
    .map((e) => e.textContent.trim()).filter((t) => t && t.length < 160));
}


// ---------- التأكد من وصول الأمر: ندوّر عليه في قائمة أوامر الصرف ----------
async function openOrdersList(page) {
  await page.goto(config.ordersUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle').catch(() => {});
  await sleep(3000);
  await dismissOverlays(page);
}

async function maxOrderNo(page) {
  return page.evaluate(() => Math.max(0, ...((document.body.innerText.match(/\b20\d{8}\b/g) || []).map(Number))));
}

export async function latestOrderNo(page) {
  await openOrdersList(page);
  return maxOrderNo(page);
}

async function findNewOrder(page, req, beforeMax) {
  const houseBase = req.house.split(' - ')[0].trim();
  const want = normAmount(String(req.amount));
  const scan = () => page.evaluate(({ beforeMax, houseBase }) => {
    const out = [];
    for (const el of document.querySelectorAll('[role="button"], button')) {
      const t = el.innerText || '';
      const m = t.match(/\b(20\d{8})\b/);
      if (!m || Number(m[1]) <= beforeMax || !t.includes(houseBase)) continue;
      const a = t.match(/المبلغ[:\s]*([\d,٬٫.]+)/) || t.match(/([\d,٬٫.]+)\s*ريال/);
      out.push({ no: m[1], amount: a ? a[1] : '' });
    }
    return out;
  }, { beforeMax, houseBase });
  for (let attempt = 0; attempt < 3; attempt++) {
    await openOrdersList(page);
    let hits = await scan();
    if (!hits.length) {
      // الأوامر الجديدة تبدأ من المرحلة الأولى
      const tab = page.getByRole('button', { name: /المرحلة الأولى/ }).first();
      if (await tab.count()) { await tab.click().catch(() => {}); await sleep(2500); hits = await scan(); }
    }
    const hit = hits.find((h) => normAmount(h.amount) === want);
    if (hit) return hit.no;
    await sleep(5000);
  }
  return null;
}

export async function submitOne(page, req, files) {
  const beforeMax = await latestOrderNo(page);
  await page.goto(config.newOrderUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle').catch(() => {});
  await sleep(1500);
  await dismissOverlays(page);
  await dumpStructure(page, '4-new-order');

  await pickHouse(page, req.house);
  await pickType(page, req.request_type || N.defaultType);
  await page.getByPlaceholder(N.descriptionPlaceholder).first().fill(req.description);
  await page.getByPlaceholder(N.beneficiaryPlaceholder).first().fill(req.beneficiary);
  if (files.length) await page.locator('input[type=file]').first().setInputFiles(files);
  await page.getByPlaceholder(N.amountPlaceholder).first().fill(String(req.amount));
  await sleep(800);

  const pre = await visibleErrors(page);
  if (pre.length) throw Object.assign(new Error(`فنار رفض البيانات: ${pre.join(' / ')}`), { safe: true });

  const startUrl = page.url();
  await dismissOverlays(page);
  const button = page.getByRole('button', { name: N.submitText }).first();
  await button.click({ timeout: 10_000 });

  // من هنا أي خطأ يعتبر «ضغطنا»، وما نعيد المحاولة تلقائياً أبداً (عشان ما يتكرر الأمر في فنار)
  try {
    for (let w = 0; w < 16; w++) {
      await sleep(500);
      let errs = [];
      try { errs = await visibleErrors(page); } catch { await page.waitForLoadState('domcontentloaded').catch(() => {}); continue; }
      if (errs.length && page.url() === startUrl) {
        throw Object.assign(new Error(`فنار رفض الطلب: ${errs.join(' / ')}`), { safe: true });
      }
    }
    const orderNo = await findNewOrder(page, req, beforeMax);
    if (orderNo) return { orderNo };
    throw new Error('ضغطنا «رفع الأمر» وما لقينا الأمر في قائمة فنار');
  } catch (e) {
    if (e.safe) throw e;
    throw Object.assign(e, { clicked: true });
  }
}
