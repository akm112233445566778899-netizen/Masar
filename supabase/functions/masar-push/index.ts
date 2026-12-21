// مِسَار — إشعارات الجوال لتنبيهات فواتير الكهرباء (Web Push)
// يُشغَّل كل يومين من pg_cron (بالسر MASAR_PUSH_SECRET)، أو من مسار نفسه لإرسال إشعار تجربة للمستخدم.
// المستلمون: مالك مسار (إدارة الجمعية) وحساب شركة الكهرباء.
//
// الأسرار المطلوبة في Supabase ← Edge Functions ← Secrets:
//   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, MASAR_PUSH_SECRET

import webpush from 'npm:web-push@3.6.7';
import { createClient } from 'npm:@supabase/supabase-js@2';

const SEC_NAME = 'الشركة السعودية للكهرباء';
const DAY = 86400000;
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const fmt = (n: number) => Number(n || 0).toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = (d: Date) => d.toLocaleDateString('ar-SA-u-ca-gregory-nu-latn', { day: 'numeric', month: 'short', timeZone: 'Asia/Riyadh' });

// اليوم بتوقيت الرياض (منتصف الليل)
function todayRiyadh() {
  const s = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Riyadh' });
  return new Date(`${s}T00:00:00Z`);
}

type Bill = { account_no: string; inv_date: string | null; created_at: string; total: number; current_due: number | null; cutoff_date: string | null; status: string; requests: { status: string } | null };

function buildMessage(bills: Bill[], names: Record<string, string>, missing: number) {
  const now = todayRiyadh();
  const name = (a: string) => names[a] || a;
  const black: string[] = [], red: string[] = [];
  let lateBlack = false;
  for (const b of bills) {
    if (b.cutoff_date) {
      const deadline = new Date(new Date(b.cutoff_date).getTime() - 3 * DAY);
      const late = now > deadline;
      lateBlack ||= late;
      black.push(`${name(b.account_no)} ${fmt(b.current_due ?? b.total)} — ${late ? 'فات موعد السداد!' : `سدّد قبل ${day(deadline)}`}`);
      continue;
    }
    const start = b.inv_date || b.created_at;
    if (start && (now.getTime() - new Date(start).getTime()) / DAY >= 7) {
      const changed = b.current_due != null && Math.round(b.current_due * 100) !== Math.round(b.total * 100);
      red.push(`${name(b.account_no)} ${fmt(b.total)}${changed ? ` ← ${fmt(b.current_due!)} (المبلغ تغيّر)` : ''}`);
    }
  }
  const waiting = bills.filter((b) => ['review1', 'review2'].includes(b.requests?.status || '')).length;
  const failed = bills.filter((b) => ['failed', 'check'].includes(b.requests?.status || '')).length;
  const total = bills.reduce((s, b) => s + Number(b.total), 0);

  if (!bills.length && !missing) return { title: '⚪ فواتير الكهرباء', body: 'كل شي مسدد، ما فيه تنبيهات.', level: 'none' };
  const lines: string[] = [];
  if (black.length) lines.push(`⚫ فصل: ${black.slice(0, 3).join(' · ')}${black.length > 3 ? ` (+${black.length - 3})` : ''}`);
  if (red.length) lines.push(`🔴 أسبوع بدون سداد: ${red.slice(0, 3).join(' · ')}${red.length > 3 ? ` (+${red.length - 3})` : ''}`);
  lines.push(`${bills.length} غير مسددة (${fmt(total)} ريال)${waiting ? ` · ${waiting} بانتظار اعتمادك` : ''}${failed ? ` · ${failed} ما انرفع` : ''}${missing ? ` · ${missing} حساب بدون فاتورة` : ''}`);
  const title = black.length ? `⚫ ${black.length} فاتورة كهرباء عليها تاريخ فصل${lateBlack ? '!' : ''}`
    : red.length ? `🔴 ${red.length} فاتورة كهرباء متأخرة أسبوع` : '⚪ ملخص فواتير الكهرباء';
  return { title, body: lines.join('\n'), level: black.length ? 'black' : red.length ? 'red' : 'normal' };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const body = await req.json().catch(() => ({}));

  // مين يطلب؟ إما الجدولة (السر)، أو مستخدم مسجّل يبي إشعار تجربة لنفسه
  let onlyUser: string | null = null;
  if (req.headers.get('x-masar-secret') !== Deno.env.get('MASAR_PUSH_SECRET')) {
    const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const { data: { user } } = await sb.auth.getUser(jwt);
    if (!user || !body.test) return json({ error: 'forbidden' }, 403);
    onlyUser = user.id;
  }

  webpush.setVapidDetails('mailto:noreply@masar.local', Deno.env.get('VAPID_PUBLIC_KEY')!, Deno.env.get('VAPID_PRIVATE_KEY')!);

  // المستلمون: المالك وحساب شركة الكهرباء
  const [{ data: owners }, { data: sec }] = await Promise.all([
    sb.from('admins').select('user_id').eq('role', 'owner'),
    sb.from('companies').select('user_id').eq('fanar_name', SEC_NAME).not('user_id', 'is', null),
  ]);
  const allowed = new Set([...(owners || []), ...(sec || [])].map((r) => r.user_id));
  if (onlyUser && !allowed.has(onlyUser)) return json({ error: 'not a recipient' }, 403);
  const users = onlyUser ? [onlyUser] : [...allowed];
  const { data: subs } = await sb.from('push_subs').select('*').in('user_id', users.length ? users : ['00000000-0000-0000-0000-000000000000']);

  // التنبيهات
  const month = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Riyadh' }).slice(0, 7);
  const [{ data: bills }, { data: accs }, { data: monthBills }] = await Promise.all([
    sb.from('elec_bills').select('account_no, inv_date, created_at, total, current_due, cutoff_date, status, requests(status)').not('status', 'in', '(paid,cancelled)'),
    sb.from('elec_accounts').select('account_no, se_name, house, active'),
    sb.from('elec_bills').select('account_no').eq('period', month),
  ]);
  const names = Object.fromEntries((accs || []).map((a) => [a.account_no, a.se_name || a.house || a.account_no]));
  const have = new Set((monthBills || []).map((b) => b.account_no));
  const missing = (accs || []).filter((a) => a.active && !have.has(a.account_no)).length;
  const msg = buildMessage((bills || []) as Bill[], names, missing);

  // الجدولة: ما نزعج إذا ما فيه شي
  if (!onlyUser && msg.level === 'none') return json({ sent: 0, skipped: 'nothing to report' });

  const payload = JSON.stringify({
    title: onlyUser ? `✓ تجربة: ${msg.title}` : msg.title,
    body: msg.body, url: 'app.html#elec', tag: 'masar-elec',
  });
  let sent = 0;
  for (const s of subs || []) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 86400, urgency: msg.level === 'black' ? 'high' : 'normal' });
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) await sb.from('push_subs').delete().eq('endpoint', s.endpoint); // اشتراك منتهي
    }
  }
  return json({ sent, subscribers: (subs || []).length, level: msg.level });
});
