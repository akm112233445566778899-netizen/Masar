// مِسَار — يرفع طلبات الشركات من Supabase إلى فنار (نموذج «أمر صرف جديد») باسم صاحب الحساب.
// قاعدة الأمان: ما نرفع نفس الطلب مرتين أبداً. إذا ضغطنا «رفع الأمر» وما تأكدنا من النتيجة،
// الطلب يصير «يحتاج تحقق» وما نعيده تلقائياً.

import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { config, log, openFanar } from './common.js';
import { submitOne } from './fanar-form.js';
import { supa, ok } from './supabase.js';

const SITE_URL = process.env.MASAR_SITE_URL || config.siteUrl;

// ---------- دعوة الشركات الجديدة (إيميل لاختيار كلمة المرور) ----------
async function inviteCompanies(sb) {
  const pending = ok(await sb.from('companies').select('id, email').is('user_id', null).not('email', 'is', null), 'companies');
  for (const c of pending) {
    const { data, error } = await sb.auth.admin.inviteUserByEmail(c.email, { redirectTo: SITE_URL });
    if (error) { log(`دعوة شركة: تعذّرت (${error.message})`); continue; }
    ok(await sb.from('companies').update({ user_id: data.user.id, invited_at: new Date().toISOString() }).eq('id', c.id), 'link user');
    log('أُرسلت دعوة لشركة جديدة.');
  }
}

async function setStatus(sb, id, fields) {
  ok(await sb.from('requests').update(fields).eq('id', id), 'request update');
}

// ---------- التشغيل ----------
const sb = await supa();
if (!sb) { log('Supabase مو مربوط، ما فيه طلبات نرفعها.'); process.exit(0); }
if (!config.newOrderUrl || /ضع/.test(config.newOrderUrl)) { log('رابط «أمر صرف جديد» مو موجود في config.json.'); process.exit(0); }

await inviteCompanies(sb).catch((e) => log(`دعوات الشركات: ${e.message}`));

const pending = ok(await sb.from('requests').select('*').eq('status', 'pending').order('created_at').limit(10), 'requests');
if (!pending.length) { log('ما فيه طلبات جديدة.'); process.exit(0); }
log(`طلبات جديدة: ${pending.length}`);

const browser = await chromium.launch({ headless: true });
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'masar-'));
try {
  const s = await openFanar(browser, config.newOrderUrl);
  for (const req of pending) {
    // نحجز الطلب: إذا شغّلة ثانية أخذته قبلنا نتركه
    const claimed = ok(await sb.from('requests').update({ status: 'submitting' }).eq('id', req.id).eq('status', 'pending').select('id'), 'claim');
    if (!claimed.length) continue;
    const files = [];
    try {
      for (const p of req.files || []) {
        const { data, error } = await sb.storage.from('invoices').download(p);
        if (error) throw Object.assign(new Error(`تعذّر تحميل المرفق: ${error.message}`), { safe: true });
        const f = path.join(tmp, `${req.id}-${path.basename(p)}`);
        await fs.writeFile(f, Buffer.from(await data.arrayBuffer()));
        files.push(f);
      }
      const r = await submitOne(s.page, req, files);
      await setStatus(sb, req.id, { status: 'submitted', fanar_order_no: r.orderNo, submitted_at: new Date().toISOString(), error: null });
      log(`طلب انرفع لفنار${r.orderNo ? ' برقم' : ''}.`);
    } catch (e) {
      if (e.clicked) {
        await setStatus(sb, req.id, { status: 'check', error: e.message });
        log('طلب يحتاج تحقق يدوي (ضغطنا رفع وما تأكدنا).');
      } else {
        await setStatus(sb, req.id, { status: 'failed', error: e.message.slice(0, 300) });
        log(`طلب ما انرفع: ${e.message.slice(0, 120)}`);
      }
    }
  }
} catch (err) {
  console.error('[مسار] خطأ:', err.message);
  // أي طلب محجوز وما كمل نرجعه «فشل» عشان يبان للشركة
  await sb.from('requests').update({ status: 'failed', error: `خطأ في الاتصال بفنار: ${err.message.slice(0, 200)}` }).eq('status', 'submitting');
  process.exitCode = 1;
} finally {
  await browser.close();
  await fs.rm(tmp, { recursive: true, force: true });
}
