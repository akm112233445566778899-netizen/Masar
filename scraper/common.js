// مِسَار — الأدوات المشتركة: الإعدادات، الدخول لفنار، رمز التحقق، الجلسة المحفوظة، إغلاق النوافذ المنبثقة.
// تنبيه: سجلات GitHub Actions مكشوفة، لذلك ما نطبع أي بيانات فواتير، فقط أعداد.

import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { toLatinDigits } from '../site/core.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const config = JSON.parse(await fs.readFile(process.env.MASAR_CONFIG || path.join(ROOT, 'config.json'), 'utf8'));
export const DEBUG = process.env.MASAR_DEBUG === '1';
export const DEBUG_DIR = path.join(ROOT, 'debug');

export function need(name) {
  const v = process.env[name];
  if (!v) throw new Error(`المتغير ${name} غير موجود. أضفه في Settings → Secrets → Actions.`);
  return v;
}

export const log = (...a) => console.log('[مسار]', ...a);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- وضع الفحص: نحفظ هيكل الصفحة بدون أي بيانات ----------
export async function dumpStructure(page, name) {
  if (!DEBUG) return;
  await fs.mkdir(DEBUG_DIR, { recursive: true });
  const keepWords = [...Object.values(config.fields || {}), ...(config.orders?.tabs || []),
    config.orders?.showDetailsText, config.orders?.hideDetailsText].filter(Boolean);
  const skeleton = await page.evaluate((keepWords) => {
    const KEEP_WORDS = new Set(keepWords);
    const KEEP_TEXT = new Set(['TH', 'LABEL', 'BUTTON', 'A', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'OPTION', 'LEGEND']);
    const clone = document.documentElement.cloneNode(true);
    clone.querySelectorAll('script, style, svg, noscript, img, link, meta').forEach((n) => n.remove());
    clone.querySelectorAll('input, textarea').forEach((n) => { n.removeAttribute('value'); n.textContent = ''; });
    const walker = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT);
    const texts = [];
    while (walker.nextNode()) texts.push(walker.currentNode);
    for (const t of texts) {
      const parent = t.parentElement;
      const raw = t.textContent.trim().replace(/[:：]$/, '').trim();
      const keep = KEEP_WORDS.has(raw) || (parent && KEEP_TEXT.has(parent.tagName) && !parent.closest('td') && !/\d{3,}/.test(raw));
      if (!t.textContent.trim()) continue;
      t.textContent = keep ? t.textContent.trim().slice(0, 40) : '•';
    }
    // نحذف الخصائص اللي ممكن تحمل بيانات
    clone.querySelectorAll('*').forEach((el) => {
      for (const attr of [...el.attributes]) {
        if (/^(title|alt|href|data-(?!testid|test|col|field|name))/i.test(attr.name)) el.removeAttribute(attr.name);
      }
    });
    return clone.outerHTML;
  }, keepWords);
  if (process.env.MASAR_PRINT_STRUCTURE && /orders|details/.test(name)) {
    // يطبع جزء الهيكل حول أول بطاقة في السجل (القيم كلها ممسوحة بـ •)
    const at = skeleton.search(/عرض التفاصيل|إخفاء التفاصيل/);
    const from = Math.max(0, at - 3500);
    console.log(`----- هيكل ${name} (toggle at ${at}) -----`);
    console.log(at < 0 ? skeleton.slice(-6000) : skeleton.slice(from, at + 4500));
    console.log('----- نهاية الهيكل -----');
  }
  const file = path.join(DEBUG_DIR, `${name}.html`);
  await fs.writeFile(file, `<!-- URL path: ${new URL(page.url()).pathname} -->\n${skeleton}`);
  log(`حُفظ هيكل الصفحة (بدون بيانات): debug/${name}.html`);
}

// ---------- رمز التحقق عبر GitHub Issue ----------
async function gh(apiPath, opts = {}) {
  const repo = need('GITHUB_REPOSITORY');
  const res = await fetch(`https://api.github.com/repos/${repo}${apiPath}`, {
    ...opts,
    headers: {
      Authorization: `Bearer ${need('GITHUB_TOKEN')}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
    },
  });
  if (!res.ok) throw new Error(`GitHub API ${res.status}: ${await res.text()}`);
  return res.json();
}

async function askForOtp() {
  const owner = process.env.GITHUB_REPOSITORY_OWNER || '';
  const minutes = config.otp.waitMinutes || 8;
  const issue = await gh('/issues', {
    method: 'POST',
    body: JSON.stringify({
      title: '🔐 مِسَار يحتاج رمز التحقق من فنار',
      body: `${owner ? `@${owner} ` : ''}فنار طلب رمز تحقق.\n\nاكتب الرمز اللي وصلك **كتعليق هنا** خلال ${minutes} دقائق، والأداة تكمل لحالها.`,
    }),
  });
  log(`أُنشئت تذكرة لطلب الرمز: #${issue.number}`);
  const deadline = Date.now() + minutes * 60_000;
  try {
    while (Date.now() < deadline) {
      await sleep(10_000);
      const comments = await gh(`/issues/${issue.number}/comments`);
      for (const c of comments) {
        if (!['OWNER', 'MEMBER', 'COLLABORATOR'].includes(c.author_association)) continue;
        const m = toLatinDigits(c.body).match(/\b\d{4,8}\b/);
        if (m) return m[0];
      }
    }
    throw new Error('ما وصل رمز التحقق في الوقت المحدد.');
  } finally {
    await gh(`/issues/${issue.number}`, { method: 'PATCH', body: JSON.stringify({ state: 'closed' }) }).catch(() => {});
  }
}

// ---------- إغلاق النوافذ المنبثقة (مثل إعلان الإصدار الجديد في فنار) اللي تغطي الصفحة وتمنع الضغط ----------
export async function dismissOverlays(page) {
  try {
    const dialogs = page.locator('[role="dialog"][aria-modal="true"], .release-announce').filter({ visible: true });
    if (!(await dialogs.count())) return;
    const close = dialogs.first().getByRole('button', { name: /إغلاق|اغلاق|حسنا|حسناً|تم|فهمت|تخطي|تخطّي|لاحقا|لاحقاً|متابعة|close|ok|got it|skip|dismiss|×|✕/i }).first();
    if (await close.count()) await close.click({ timeout: 3000 }).catch(() => {});
    await page.keyboard.press('Escape').catch(() => {});
    await sleep(300);
    // إذا لسا موجودة نخفيها (ما نحذفها، لأن حذفها يخرّب صفحة فنار)
    const removed = await page.evaluate(() => {
      let n = 0;
      document.querySelectorAll('[role="dialog"][aria-modal="true"], .release-announce').forEach((el) => {
        const st = getComputedStyle(el);
        if (st.display !== 'none' && (st.position === 'fixed' || el.classList.contains('release-announce'))) {
          el.style.setProperty('display', 'none', 'important');
          el.style.setProperty('pointer-events', 'none', 'important');
          n++;
        }
      });
      document.body.style.overflow = '';
      document.documentElement.style.overflow = '';
      return n;
    });
    log(`أغلقنا نافذة منبثقة تغطي الصفحة${removed ? ` (${removed})` : ''}.`);
  } catch { /* تجاهل */ }
}

// ---------- الدخول ----------
export async function firstVisible(page, selector, timeout) {
  const loc = page.locator(selector).filter({ visible: true }).first();
  await loc.waitFor({ state: 'visible', timeout });
  return loc;
}

// يضغط زر الإرسال: أولاً حسب الإعدادات، بعدين حسب النص المكتوب على الزر، وأخيراً Enter
export async function submitForm(page, selector, field) {
  await dismissOverlays(page);
  const byCss = page.locator(selector).filter({ visible: true }).first();
  if (await byCss.count()) return byCss.click();
  const byText = page.getByRole('button', { name: /دخول|تسجيل|متابعة|تحقق|تأكيد|إرسال|login|log in|sign in|submit|continue|verify/i })
    .filter({ visible: true }).first();
  if (await byText.count()) return byText.click();
  log('ما لقيت زر الدخول، نضغط Enter.');
  return field.press('Enter');
}

export async function login(page) {
  log('فتح صفحة الدخول…');
  await page.goto(config.loginUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle').catch(() => {});
  await dumpStructure(page, '1-login');
  const loginHref = page.url();

  await (await firstVisible(page, config.login.username, 30_000)).fill(need('FANAR_USER'));
  const pass = await firstVisible(page, config.login.password, 10_000);
  await pass.fill(need('FANAR_PASS'));
  await submitForm(page, config.login.submit, pass);

  const loggedIn = config.login.loggedInSelector
    ? page.locator(config.login.loggedInSelector).first().waitFor({ timeout: 45_000 })
    : page.waitForURL((u) => u.href !== loginHref, { timeout: 45_000 });

  const result = await Promise.any([
    loggedIn.then(() => 'ok'),
    page.locator(config.otp.input).filter({ visible: true }).first().waitFor({ timeout: 45_000 }).then(() => 'otp'),
  ]).catch(() => 'fail');

  if (result === 'fail') {
    await dumpStructure(page, '1b-login-failed');
    throw new Error('فشل تسجيل الدخول. تأكد من اسم المستخدم وكلمة المرور، أو شغّل وضع الفحص.');
  }
  if (result === 'otp') {
    log('فنار طلب رمز تحقق…');
    await dumpStructure(page, '1c-otp');
    const code = await askForOtp();
    const otpField = await firstVisible(page, config.otp.input, 10_000);
    await otpField.fill(code);
    await submitForm(page, config.otp.submit, otpField);
    await page.waitForLoadState('networkidle').catch(() => {});
    await sleep(3000);
  }
  log('تم الدخول.');
}

// ---------- حفظ جلسة الدخول (مشفّرة بكلمة المرور) عشان ما يُطلب رمز التحقق كل مرة ----------
const SESSION_FILE = path.join(ROOT, '.masar-session.enc');
const sessionKey = () => crypto.scryptSync(need('FANAR_PASS'), 'masar-session-v1', 32);

export async function loadSession() {
  try {
    const box = JSON.parse(await fs.readFile(SESSION_FILE, 'utf8'));
    const d = crypto.createDecipheriv('aes-256-gcm', sessionKey(), Buffer.from(box.iv, 'base64'));
    d.setAuthTag(Buffer.from(box.tag, 'base64'));
    return JSON.parse(Buffer.concat([d.update(Buffer.from(box.data, 'base64')), d.final()]).toString('utf8'));
  } catch {
    return null;
  }
}

export async function saveSession(context) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', sessionKey(), iv);
  const data = Buffer.concat([c.update(JSON.stringify(await context.storageState()), 'utf8'), c.final()]);
  await fs.writeFile(SESSION_FILE, JSON.stringify({ iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') }));
}

export async function onLoginPage(page) {
  if (/\/login\b/i.test(new URL(page.url()).pathname)) return true;
  return (await page.locator(config.login.password).filter({ visible: true }).count()) > 0;
}

// يفتح متصفح فنار: يجرب الجلسة المحفوظة، وإذا ما نفعت يدخل من جديد
export async function openFanar(browser, startUrl) {
  const saved = process.env.MASAR_FRESH_LOGIN ? null : await loadSession();
  const newContext = (state) => browser.newContext({
    locale: 'ar-SA', timezoneId: 'Asia/Riyadh', viewport: { width: 1400, height: 900 }, ...(state ? { storageState: state } : {}),
  });
  const s = { context: await newContext(saved), page: null, usedSaved: false };
  s.page = await s.context.newPage();
  let needLogin = !process.env.MASAR_SKIP_LOGIN;
  if (saved && needLogin) {
    await s.page.goto(startUrl, { waitUntil: 'domcontentloaded' });
    await s.page.waitForLoadState('networkidle').catch(() => {});
    await sleep(2000);
    needLogin = await onLoginPage(s.page);
    s.usedSaved = !needLogin;
    log(needLogin ? 'الجلسة المحفوظة انتهت، ندخل من جديد.' : 'دخلنا بالجلسة المحفوظة بدون رمز تحقق.');
  }
  if (needLogin) await login(s.page);
  await saveSession(s.context);
  s.relogin = async () => {
    await s.context.close();
    s.context = await newContext(null);
    s.page = await s.context.newPage();
    s.usedSaved = false;
    await login(s.page);
    await saveSession(s.context);
  };
  return s;
}
