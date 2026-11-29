// تعبئة نموذج «أمر صرف جديد» في فنار وضغط «رفع الأمر»
import { config, sleep, dismissOverlays, dumpStructure } from './common.js';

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

export async function submitOne(page, req, files) {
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
    for (let w = 0; w < 40; w++) {
      await sleep(500);
      let text = '';
      let errs = [];
      try {
        text = await page.evaluate(() => document.body.innerText);
        errs = await visibleErrors(page);
      } catch {
        await page.waitForLoadState('domcontentloaded').catch(() => {});
        continue; // الصفحة تتنقل
      }
      const moved = page.url() !== startUrl;
      if (errs.length && !moved) {
        throw Object.assign(new Error(`فنار رفض الطلب: ${errs.join(' / ')}`), { safe: true });
      }
      if (moved || /تم رفع|تم إنشاء|بنجاح/.test(text)) {
        const m = text.match(/\b20\d{8}\b/g);
        return { orderNo: m ? m[m.length - 1] : null };
      }
    }
    throw new Error('ضغطنا «رفع الأمر» وما تأكدنا من النتيجة');
  } catch (e) {
    if (e.safe) throw e;
    throw Object.assign(e, { clicked: true });
  }
}
