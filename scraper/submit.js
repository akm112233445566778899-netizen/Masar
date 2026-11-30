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

// ---------- الحسابات الجديدة ----------
// الشركات: نسوي لها حساب بكلمة مرور مبدئية تشوفها الإدارة في مِسَار وتعطيها للشركة
// (بريد Supabase المجاني ما يوصل إلا لأعضاء فريق المشروع، فما نعتمد على الإيميل للشركات)
// المدير: يوصله رابط دعوة على إيميله (لأنه عضو في فريق Supabase)
function randomPassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => chars[b % chars.length]).join('');
}

async function setupAccounts(sb) {
  const companies = ok(await sb.from('companies').select('id, email').is('user_id', null).not('email', 'is', null), 'companies');
  for (const c of companies) {
    const password = randomPassword();
    const { data, error } = await sb.auth.admin.createUser({ email: c.email, password, email_confirm: true });
    if (error) { log(`حساب شركة: تعذّر (${error.message})`); continue; }
    ok(await sb.from('companies').update({ user_id: data.user.id, initial_password: password, invited_at: new Date().toISOString() }).eq('id', c.id), 'link user');
    log('انسوى حساب لشركة جديدة.');
  }
  // المراجعين: حساب بكلمة مرور مبدئية + دور reviewer
  const staff = ok(await sb.from('staff').select('id, name, email, role').is('user_id', null), 'staff');
  for (const m of staff) {
    const password = randomPassword();
    const { data, error } = await sb.auth.admin.createUser({ email: m.email, password, email_confirm: true });
    if (error) { log(`حساب مراجع: تعذّر (${error.message})`); continue; }
    ok(await sb.from('admins').upsert({ user_id: data.user.id, role: m.role, name: m.name }), 'admins reviewer');
    ok(await sb.from('staff').update({ user_id: data.user.id, initial_password: password }).eq('id', m.id), 'staff link');
    log('انسوى حساب لمراجع جديد.');
  }
  const admins = ok(await sb.from('admin_invites').select('email').is('user_id', null), 'admin_invites');
  for (const a of admins) {
    const { data, error } = await sb.auth.admin.inviteUserByEmail(a.email, { redirectTo: SITE_URL });
    if (error) { log(`دعوة المدير: تعذّرت (${error.message})`); continue; }
    ok(await sb.from('admins').upsert({ user_id: data.user.id }), 'admins');
    ok(await sb.from('admin_invites').update({ user_id: data.user.id, invited_at: new Date().toISOString() }).eq('email', a.email), 'admin link');
    log('أُرسلت دعوة للمدير.');
  }
}

async function setStatus(sb, id, fields) {
  ok(await sb.from('requests').update(fields).eq('id', id), 'request update');
}

// ---------- التشغيل ----------
const sb = await supa();
if (!sb) { log('Supabase مو مربوط، ما فيه طلبات نرفعها.'); process.exit(0); }
if (!config.newOrderUrl || /ضع/.test(config.newOrderUrl)) { log('رابط «أمر صرف جديد» مو موجود في config.json.'); process.exit(0); }

await setupAccounts(sb).catch((e) => log(`الحسابات: ${e.message}`));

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
