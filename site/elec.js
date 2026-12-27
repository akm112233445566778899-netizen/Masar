// مِسَار — قسم الكهرباء
// استيراد إكسل تسهيل + فواتير PDF ← حفظ الفواتير ← إنشاء أوامر صرف (طلب لكل فاتورة) ← متابعة الحالة والتنبيهات.
// الطلبات تنشأ بانتظار الاعتماد النهائي (source = 'electricity')، وتمر على نفس دورة الاعتماد والرفع لفنار.

import { normText, toLatinDigits } from './core.js';

const SEC_NAME = 'الشركة السعودية للكهرباء';
const ELEC_TYPE = '3130017'; // الخدمات العامة (كهرباء - ماء - هاتف)
const MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const DAY = 86400000;
const RED_AFTER_DAYS = 7;     // فاتورة ما انسددت بعد أسبوع
const CUTOFF_MARGIN_DAYS = 3; // السداد قبل الفصل بـ 3 أيام

let ctx;            // { sb, me, esc, fmtDate, toast }
let houses = [];    // أسماء الدور في فنار
let accounts = {};  // account_no → row
let secCompany = null;
let preview = [];   // نتيجة قراءة الإكسل قبل الحفظ
let pdfFiles = [];

const $ = (id) => document.getElementById(id);
const r2 = (n) => Math.round(Number((Number(n) || 0).toFixed(8)) * 100) / 100; // 18.495 → 18.50 مثل الفاتورة
const fmt = (n) => Number(n || 0).toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const today0 = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
const dstr = (d) => (d ? new Date(d).toLocaleDateString('ar-SA-u-ca-gregory-nu-latn', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const periodLabel = (p) => { const [y, m] = (p || '').split('-'); return m ? `${MONTHS[Number(m) - 1]} ${y}` : p; };
const thisPeriod = () => new Date().toISOString().slice(0, 7);
const accKey = (s) => toLatinDigits(String(s ?? '')).replace(/\D/g, '');

// ---------- الواجهة ----------
export function elecHtml() {
  return `
  <div id="tElec" class="tab hidden">
    <div class="panel">
      <div style="display:flex;gap:10px;align-items:end;flex-wrap:wrap">
        <div style="flex:1;min-width:180px"><label for="ePeriod">الشهر</label><input id="ePeriod" type="month"></div>
        <div class="elec-sub" style="display:flex;gap:6px;flex-wrap:wrap">
          <button type="button" class="btn small" data-esub="eBills">الفواتير والتنبيهات</button>
          <button type="button" class="btn small owner-only" data-esub="eImport" style="background:#6b766f">استيراد من تسهيل</button>
          <button type="button" class="btn small" data-esub="eAccounts" style="background:#6b766f">الحسابات المرجعية</button>
        </div>
      </div>
      <div id="eSummary" class="meta" style="margin:12px 0 0"></div>
    </div>

    <div id="eBills" class="esub">
      <div id="eAlerts" class="list" style="margin-top:12px"></div>
      <div class="meta"><span id="eBillsCount"></span><span>
        <button class="linkbtn owner-only" id="eMakeAll" type="button">إنشاء أوامر صرف للفواتير الجاهزة</button> ·
        <button class="linkbtn owner-only" id="eApproveAll" type="button">اعتماد أوامر صرف الشهر</button> ·
        <button class="linkbtn" id="eRefresh" type="button">تحديث</button></span></div>
      <div class="list" id="eBillsList"></div>
    </div>

    <div id="eImport" class="esub hidden">
      <div class="panel" style="margin-top:12px">
        <b>استيراد فواتير الشهر</b>
        <div class="hint">ارفع ملفات الإكسل اللي طلّعها تسهيل، ومعها ملفات PDF للفواتير. كل فاتورة تنربط بملفها برقم الحساب. ينشأ <b>طلب صرف واحد لكل دار</b> يجمع كل حساباتها، ومرفق فيه فواتيرها وإكسلها.</div>
        <div class="grid2">
          <div><label for="eXlsx">ملفات إكسل تسهيل (ملف لكل دار، أو ملف واحد)</label><input id="eXlsx" type="file" accept=".xlsx,.xls" multiple></div>
          <div><label for="ePdfs">فواتير PDF</label><input id="ePdfs" type="file" accept=".pdf" multiple></div>
        </div>
        <button class="btn" id="eRead" type="button">قراءة الملفات</button>
        <p class="msg" id="eImpMsg"></p>
      </div>
      <div id="ePreview"></div>
    </div>

    <div id="eAccounts" class="esub hidden">
      <div class="panel owner-only" style="margin-top:12px">
        <b>إضافة حسابات</b>
        <div class="hint">الصق سطر لكل حساب: رقم الحساب، ثم اسم الحساب في موقع الكهرباء، ثم رقم العداد (اختياري). مفصولة بمسافة جدول (Tab) أو فاصلة.</div>
        <textarea id="eAccPaste" dir="rtl" placeholder="30173270539	دار الرمال	KFM2020660124003"></textarea>
        <button class="btn" id="eAccAdd" type="button">إضافة وربط بالدور</button>
        <p class="msg" id="eAccMsg"></p>
      </div>
      <div class="meta"><span id="eAccCount"></span><input id="eAccQ" type="search" placeholder="بحث بالاسم أو رقم الحساب" style="max-width:260px;padding:6px 10px"></div>
      <div class="panel" style="overflow-x:auto"><table><thead><tr><th>الحساب في الكهرباء</th><th>الدار في فنار</th><th>متوقع له فاتورة</th></tr></thead><tbody id="eAccList"></tbody></table></div>
      <datalist id="eHouses"></datalist>
    </div>
  </div>`;
}

export function initElec(c) {
  ctx = c;
  $('ePeriod').value = thisPeriod();
  document.querySelectorAll('[data-esub]').forEach((b) => b.addEventListener('click', () => openSub(b.dataset.esub)));
  document.querySelectorAll('#tElec .owner-only').forEach((el) => el.classList.toggle('hidden', !ctx.me.owner));
  $('ePeriod').addEventListener('change', () => loadBills());
  $('eRefresh').addEventListener('click', () => loadBills());
  $('eRead').addEventListener('click', () => readFiles().catch((e) => impMsg(e.message, 'err')));
  $('eAccAdd').addEventListener('click', () => addAccounts().catch((e) => accMsg(e.message, 'err')));
  $('eAccQ').addEventListener('input', renderAccounts);
  $('eMakeAll').addEventListener('click', () => makeRequestsForPeriod());
  $('eApproveAll').addEventListener('click', () => approvePeriod());
}

export async function openElec() {
  await loadBase();
  openSub('eBills');
}

function openSub(id) {
  document.querySelectorAll('#tElec .esub').forEach((s) => s.classList.add('hidden'));
  $(id).classList.remove('hidden');
  document.querySelectorAll('[data-esub]').forEach((b) => { b.style.background = b.dataset.esub === id ? '' : '#6b766f'; });
  if (id === 'eBills') loadBills();
  if (id === 'eAccounts') renderAccounts();
}

const impMsg = (t, cls = '') => { $('eImpMsg').className = `msg ${cls}`; $('eImpMsg').textContent = t; };
const accMsg = (t, cls = '') => { $('eAccMsg').className = `msg ${cls}`; $('eAccMsg').textContent = t; };

async function loadBase() {
  const { sb } = ctx;
  const [{ data: h }, { data: a, error }, { data: cs }] = await Promise.all([
    sb.from('houses').select('name').order('name'),
    sb.from('elec_accounts').select('*').order('se_name'),
    sb.from('companies').select('id, name, fanar_name').eq('fanar_name', SEC_NAME).limit(1),
  ]);
  if (error) throw new Error(/elec_accounts/.test(error.message) ? 'جداول الكهرباء مو موجودة في قاعدة البيانات. شغّل ملف supabase/electricity.sql مرة وحدة.' : error.message);
  houses = (h || []).map((x) => x.name);
  accounts = Object.fromEntries((a || []).map((x) => [x.account_no, x]));
  secCompany = cs?.[0] || null;
  $('eHouses').innerHTML = houses.map((n) => `<option value="${ctx.esc(n)}"></option>`).join('');
}

// ---------- ربط اسم الحساب في الكهرباء بالدار في فنار ----------
// «دار الفرقان 1» و«دار الفرقان 2» ← «دار الفرقان». نشيل الأرقام والكلمات العامة ونقارن.
const STOP = new Set(['دار', 'جديد', 'الجديد', 'القديم', 'قديم', 'غرب', 'شرق', 'شمال', 'جنوب', 'بنات', 'بنين']);
const words = (s) => normText(s).replace(/\d+/g, ' ').split(' ').filter((w) => w.length > 1 && !STOP.has(w));
export function suggestHouse(seName, list = houses) {
  const w = words(seName);
  if (!w.length) return '';
  let best = '', score = 0;
  for (const h of list) {
    const hw = words(h);
    const hit = w.filter((x) => hw.some((y) => y === x || (x.length > 3 && (y.startsWith(x) || x.startsWith(y))))).length;
    const s = hit / w.length - Math.abs(hw.length - w.length) * 0.01;
    if (hit && s > score) { best = h; score = s; }
  }
  return score >= 0.5 ? best : '';
}

// ---------- قراءة إكسل تسهيل ----------
const nh = (t) => normText(t).replace(/\s/g, '');
function cellNum(c) {
  if (!c) return null;
  if (typeof c.v === 'number') return c.v;
  const n = Number(toLatinDigits(String(c.v ?? '')).replace(/[,٬\s]/g, ''));
  return Number.isFinite(n) && String(c.v ?? '').trim() !== '' ? n : null;
}
function cellDate(c, XLSX) {
  if (!c || c.v == null || c.v === '') return null;
  if (c.v instanceof Date) return `${c.v.getFullYear()}-${String(c.v.getMonth() + 1).padStart(2, '0')}-${String(c.v.getDate()).padStart(2, '0')}`;
  if (typeof c.v === 'number') { const d = XLSX.SSF.parse_date_code(c.v); return d ? `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}` : null; }
  const s = toLatinDigits(String(c.v)).trim();
  let m = s.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return null;
}

export function parseTaseel(wb, XLSX) {
  const ws = wb.Sheets[wb.SheetNames[0]];
  const range = XLSX.utils.decode_range(ws['!ref']);
  const at = (r, c) => ws[XLSX.utils.encode_cell({ r, c })];
  let hr = -1; const col = {};
  for (let r = range.s.r; r <= Math.min(range.e.r, range.s.r + 20) && hr < 0; r++) {
    for (let c = range.s.c; c <= range.e.c; c++) if (nh(at(r, c)?.v) === 'البيان') { hr = r; break; }
  }
  if (hr < 0) throw new Error('ما لقيت صف العناوين (عمود «البيان») في الملف. تأكد إنه ملف تسهيل.');
  for (let c = range.s.c; c <= range.e.c; c++) {
    const k = nh(at(hr, c)?.v);
    if (!k) continue;
    if (k === 'البيان') col.statement = c;
    else if (k === 'رقمالحساب') col.account = c;
    else if (k === 'رقمالفاتوره') col.inv = c;
    else if (k === 'التاريخ') col.date = c;
    else if (k === 'الكهرباء') col.elec = c;
    else if (k === 'الاجمالي') col.total = c;
    else if (k.includes('ضريبه') && k.includes('مشتريات')) col.vat = c;
  }
  if (col.elec == null) throw new Error('ما لقيت عمود «الكهرباء» في الملف.');
  // نسبة الضريبة: رقم أصغر من 1 في صف «رقم البند» فوق العناوين، وإلا 15%
  let rate = 0.15;
  if (hr > 0) for (let c = range.s.c; c <= range.e.c; c++) { const v = at(hr - 1, c)?.v; if (typeof v === 'number' && v > 0 && v < 1) rate = v; }

  const out = [];
  for (let r = hr + 1; r <= range.e.r; r++) {
    const amount = cellNum(at(r, col.elec));
    if (!(amount > 0)) continue;
    const statement = String(at(r, col.statement)?.v ?? '').trim();
    const st = toLatinDigits(statement);
    let account = col.account != null ? accKey(at(r, col.account)?.v) : '';
    if (!account) account = (st.match(/حساب\s*(?:رقم)?\s*[:\-]?\s*(\d{6,})/) || st.match(/\b(3\d{10})\b/) || [])[1] || '';
    const inv = col.inv != null ? toLatinDigits(String(at(r, col.inv)?.v ?? '')).trim() : '';
    const prev = Number((st.match(/رصيد\s*سابق\s*([\d.]+)/) || [])[1] || 0);
    // الضريبة: الرقم المحفوظ إن وجد، وإلا نحسبها من معادلة النموذج
    const vc = col.vat != null ? at(r, col.vat) : null;
    let vat = typeof vc?.v === 'number' ? vc.v : null;
    if (vat == null) {
      // الضريبة على مبلغ الشهر فقط، والرصيد السابق بدون ضريبة. نأخذه من معادلة الخلية،
      // وإذا الملف ما فيه قيم محسوبة للمعادلات (مثل ملفات تسهيل) نأخذه من البيان «شامل رصيد سابق X»
      const f = String(vc?.f || '');
      const m = f.match(/^\(?\s*\$?[A-Z]+\$?\d+\s*-\s*([\d.]+)\s*\)?\s*\*/);
      vat = (amount - (m ? Number(m[1]) : prev)) * rate;
    }
    const tc = col.total != null ? at(r, col.total) : null;
    vat = r2(vat);
    const total = typeof tc?.v === 'number' && tc.v > 0 ? tc.v : r2(amount) + vat;
    out.push({ row: r + 1, statement, account, inv, date: col.date != null ? cellDate(at(r, col.date), XLSX) : null, amount: r2(amount), vat: r2(vat), total: r2(total), prev });
  }
  return out;
}

// ---------- ربط كل فاتورة بملف PDF ----------
async function pdfText(file) {
  try {
    const pdfjs = await import('https://esm.sh/pdfjs-dist@4.6.82/build/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = 'https://esm.sh/pdfjs-dist@4.6.82/build/pdf.worker.min.mjs';
    const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
    const page = await doc.getPage(1);
    const tc = await page.getTextContent();
    return toLatinDigits(tc.items.map((i) => i.str).join(' '));
  } catch { return ''; }
}

async function matchPdfs(items, files) {
  const used = new Set();
  const byName = (f, key) => key && accKey(f.name).includes(key);
  for (const it of items) {
    const f = files.find((x) => !used.has(x) && (byName(x, it.account) || byName(x, accKey(it.inv))));
    if (f) { it.file = f; used.add(f); }
  }
  const rest = files.filter((f) => !used.has(f));
  if (rest.length && items.some((i) => !i.file)) {
    impMsg('جاري قراءة ملفات PDF للربط…');
    for (const f of rest) {
      const t = (await pdfText(f)).replace(/\s/g, '');
      const it = items.find((i) => !i.file && ((i.account && t.includes(i.account)) || (accKey(i.inv).length >= 6 && t.includes(accKey(i.inv)))));
      if (it) { it.file = f; used.add(f); }
    }
  }
  return files.filter((f) => !used.has(f));
}

async function readFiles() {
  const xfs = [...$('eXlsx').files];
  if (!xfs.length) return impMsg('اختر ملف الإكسل.', 'err');
  impMsg('جاري قراءة الإكسل…');
  await loadBase();
  const XLSX = await import('https://esm.sh/xlsx@0.18.5');
  const items = [];
  for (const xf of xfs) {
    const wb = XLSX.read(await xf.arrayBuffer(), { type: 'array', cellFormula: true });
    try { parseTaseel(wb, XLSX).forEach((it) => items.push({ ...it, xfile: xf })); }
    catch (e) { throw new Error(`${xf.name}: ${e.message}`); }
  }
  if (!items.length) return impMsg('ما لقيت فواتير كهرباء في الملف (عمود «الكهرباء» فاضي).', 'err');
  pdfFiles = [...$('ePdfs').files];
  const extra = await matchPdfs(items, pdfFiles);

  // الشهر: الأكثر تكراراً في تواريخ الفواتير، وإلا الشهر المختار
  const counts = {};
  items.forEach((i) => { if (i.date) counts[i.date.slice(0, 7)] = (counts[i.date.slice(0, 7)] || 0) + 1; });
  const period = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] || $('ePeriod').value || thisPeriod();
  $('ePeriod').value = period;

  // الموجود من قبل (منع التكرار)
  const keys = items.filter((i) => i.account && i.inv);
  const { data: existing } = keys.length
    ? await ctx.sb.from('elec_bills').select('account_no, inv_no, status').in('account_no', [...new Set(keys.map((i) => i.account))])
    : { data: [] };
  const exist = new Set((existing || []).map((e) => `${e.account_no}|${e.inv_no}`));
  const seen = new Set();
  for (const it of items) {
    it.period = period;
    const acc = accounts[it.account];
    it.seName = acc?.se_name || it.statement.replace(/سداد فاتورة كهرباء/, '').replace(/-?\s*حساب رقم.*$/, '').trim();
    it.house = acc?.house || suggestHouse(it.seName);
    it.problems = [];
    if (!it.account) it.problems.push('بدون رقم حساب');
    if (!it.inv) it.problems.push('بدون رقم فاتورة');
    if (!it.file) it.problems.push('ما لقيت ملف PDF');
    if (it.file && it.file.size > 4 * 1024 * 1024) it.problems.push('الملف أكبر من 4MB');
    const k = `${it.account}|${it.inv}`;
    it.dup = exist.has(k) || seen.has(k);
    seen.add(k);
  }
  preview = items;
  impMsg(`قريت ${items.length} فاتورة كهرباء لشهر ${periodLabel(period)}.${extra.length ? ` ${extra.length} ملف PDF ما انربط بأي فاتورة.` : ''}`, 'ok');
  renderPreview(extra);
}

function renderPreview(extra = []) {
  const { esc } = ctx;
  const groups = {};
  preview.forEach((it, i) => { (groups[it.house || '— بدون دار —'] ||= []).push([it, i]); });
  const ok = preview.filter((i) => !i.dup && !i.problems.length && i.house && houses.includes(i.house));
  const sum = ok.reduce((s, i) => s + i.total, 0);
  $('ePreview').innerHTML = `
    <div class="meta"><span>${ok.length} فاتورة جاهزة من ${preview.length} — الإجمالي ${fmt(sum)} ريال</span></div>
    <div class="list">${Object.entries(groups).sort().map(([h, rows]) => `
      <article class="row">
        <div class="rtop"><div class="rtitle">${esc(h)}${rows.length > 1 ? `<span class="tag">${rows.length} حسابات</span>` : ''}</div>
          <div class="amount">${fmt(rows.reduce((s, [it]) => s + it.total, 0))} ريال</div></div>
        <table style="margin-top:8px"><thead><tr><th>الحساب</th><th>الفاتورة</th><th>المبلغ</th><th>الدار في فنار</th><th></th></tr></thead><tbody>
        ${rows.map(([it, i]) => `<tr>
          <td>${esc(it.seName)}<div class="hint" dir="ltr" style="text-align:right">${esc(it.account || '—')}</div></td>
          <td dir="ltr" style="text-align:right">${esc(it.inv || '—')}<div class="hint">${esc(it.date || '')}</div></td>
          <td>${fmt(it.total)}<div class="hint">${fmt(it.amount)} + ض ${fmt(it.vat)}</div></td>
          <td><input data-house="${i}" list="eHouses" value="${esc(it.house || '')}" placeholder="اختر الدار" style="padding:6px 8px;min-width:150px"></td>
          <td>${it.dup ? '<span class="pill">موجودة من قبل</span>'
            : it.problems.length ? `<span class="pill bad">${esc(it.problems.join('، '))}</span>`
            : !houses.includes(it.house) ? '<span class="pill bad">اختر الدار</span>'
            : '<span class="pill ok">جاهزة</span>'}</td>
        </tr>`).join('')}
        </tbody></table>
      </article>`).join('')}
    </div>
    ${extra.length ? `<div class="panel" style="margin-top:10px"><b>ملفات ما انربطت:</b> <span class="hint">${extra.map((f) => esc(f.name)).join('، ')}</span></div>` : ''}
    <label class="check" style="margin-top:14px"><input type="checkbox" id="eAlsoReq" checked> أنشئ طلبات الصرف مباشرة بعد الحفظ، طلب لكل دار (تنتظر اعتمادك النهائي قبل الرفع لفنار)</label>
    <button class="btn" id="eSave" type="button">حفظ ${ok.length} فاتورة</button>
    <p class="msg" id="eSaveMsg"></p>`;
  $('ePreview').querySelectorAll('[data-house]').forEach((inp) => inp.addEventListener('change', () => {
    const it = preview[Number(inp.dataset.house)];
    it.house = inp.value.trim();
    // نفس الحساب مكرر؟ نحدثه كله
    preview.forEach((x) => { if (x.account && x.account === it.account) x.house = it.house; });
    renderPreview(extra);
  }));
  $('eSave').addEventListener('click', () => saveBills().catch((e) => { $('eSaveMsg').className = 'msg err'; $('eSaveMsg').textContent = e.message; $('eSave').disabled = false; }));
}

// ---------- حفظ الفواتير ----------
async function ensureSec() {
  if (secCompany) return secCompany;
  const { data, error } = await ctx.sb.from('companies').insert({ name: SEC_NAME, fanar_name: SEC_NAME }).select('id, name, fanar_name').single();
  if (error) throw new Error('تعذّر تجهيز المستفيد (الشركة السعودية للكهرباء): ' + error.message);
  secCompany = data;
  return data;
}

async function saveBills() {
  const { sb } = ctx;
  const msg = (t, cls = '') => { $('eSaveMsg').className = `msg ${cls}`; $('eSaveMsg').textContent = t; };
  const ready = preview.filter((i) => !i.dup && !i.problems.length && i.house && houses.includes(i.house));
  if (!ready.length) return msg('ما فيه فواتير جاهزة للحفظ.', 'err');
  $('eSave').disabled = true;
  const sec = await ensureSec();

  // الحسابات: نضيف الجديد ونحدث ربط الدار
  const accRows = [...new Map(ready.map((i) => [i.account, {
    account_no: i.account, se_name: accounts[i.account]?.se_name || i.seName, house: i.house,
    meter_no: accounts[i.account]?.meter_no || null, active: true, updated_at: new Date().toISOString(),
  }])).values()];
  { const { error } = await sb.from('elec_accounts').upsert(accRows); if (error) throw new Error('حفظ الحسابات: ' + error.message); }

  // ملفات إكسل تسهيل: كل ملف يُرفع مرة وحدة، ويُرفق مع طلب الدار اللي فيه فواتيرها
  const excelPaths = new Map();
  for (const xf of new Set(ready.map((i) => i.xfile).filter(Boolean))) {
    const path = `${sec.id}/elec/${ready[0].period}/taseel-${Date.now().toString(36)}-${excelPaths.size + 1}.xlsx`;
    const ux = await sb.storage.from('invoices').upload(path, xf, { contentType: xf.type || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    if (ux.error) throw new Error(`رفع ملف الإكسل ${xf.name}: ${ux.error.message}`);
    excelPaths.set(xf, path);
  }

  const saved = [];
  for (const [n, it] of ready.entries()) {
    msg(`جاري رفع الفواتير (${n + 1}/${ready.length})…`);
    const path = `${sec.id}/elec/${it.period}/${it.account}-${accKey(it.inv) || Date.now()}.pdf`;
    const up = await sb.storage.from('invoices').upload(path, it.file, { contentType: 'application/pdf', upsert: true });
    if (up.error) throw new Error(`رفع فاتورة ${it.seName}: ${up.error.message}`);
    const { data, error } = await sb.from('elec_bills').insert({
      account_no: it.account, inv_no: it.inv, period: it.period, inv_date: it.date,
      amount: it.amount, vat: it.vat, total: it.total, file_path: path, excel_path: excelPaths.get(it.xfile) || null,
    }).select('*').single();
    if (error) throw new Error(`حفظ فاتورة ${it.seName}: ${error.message}`);
    saved.push(data);
  }
  let made = 0;
  if ($('eAlsoReq').checked) made = await makeRequests(saved, msg);
  await loadBase();
  msg(`تم ✓ انحفظت ${saved.length} فاتورة${made ? ` وانشأ ${made} طلب صرف (طلب لكل دار) بانتظار اعتمادك في «الطلبات»` : ''}.`, 'ok');
  preview = []; $('eXlsx').value = ''; $('ePdfs').value = '';
  setTimeout(() => { $('ePreview').innerHTML = ''; openSub('eBills'); }, 1800);
}

// ---------- إنشاء أوامر الصرف: طلب واحد لكل دار ----------
// الدار اللي لها أكثر من حساب: كل حساباتها في طلب صرف واحد، ومرفق فيه كل فواتيرها وإكسلها.
export function description(house, bills, accs = accounts) {
  const [y, m] = bills[0].period.split('-');
  const month = `${MONTHS[Number(m) - 1]} ${y}`;
  if (bills.length === 1) {
    const b = bills[0];
    return `سداد فاتورة كهرباء - ${house} - حساب رقم ${b.account_no} - فاتورة رقم ${b.inv_no} - شهر ${month}`;
  }
  const list = bills.map((b) => `${accs[b.account_no]?.se_name || ''} حساب ${b.account_no} فاتورة ${b.inv_no}`.trim()).join('، ');
  return `سداد فواتير كهرباء - ${house} - ${bills.length} حسابات - شهر ${month}: ${list}`;
}

export function groupForRequests(bills, accs = accounts, houseList = houses) {
  const groups = new Map();
  for (const b of bills) {
    if (b.status !== 'imported' || b.request_id) continue;
    const house = accs[b.account_no]?.house;
    if (!house || !houseList.includes(house)) continue;
    const k = `${house}|${b.period}`;
    if (!groups.has(k)) groups.set(k, { house, bills: [] });
    groups.get(k).bills.push(b);
  }
  return [...groups.values()];
}

async function makeRequests(bills, msg = () => {}) {
  const { sb } = ctx;
  const sec = await ensureSec();
  await loadBase();
  const groups = groupForRequests(bills);
  let made = 0;
  for (const g of groups) {
    msg(`جاري إنشاء طلبات الصرف (${made + 1}/${groups.length})…`);
    const id = crypto.randomUUID();
    const files = [...g.bills.map((b) => b.file_path), ...new Set(g.bills.map((b) => b.excel_path))].filter(Boolean);
    const { error } = await sb.from('requests').insert({
      id, company_id: sec.id, house: g.house, request_type: ELEC_TYPE, source: 'electricity',
      description: description(g.house, g.bills), beneficiary: SEC_NAME,
      amount: r2(g.bills.reduce((s, b) => s + Number(b.total), 0)), files,
    });
    if (error) throw new Error(`طلب صرف ${g.house}: ${error.message}`);
    const u = await sb.from('elec_bills').update({ status: 'requested', request_id: id, updated_at: new Date().toISOString() })
      .in('id', g.bills.map((b) => b.id)).eq('status', 'imported');
    if (u.error) throw new Error(u.error.message);
    made++;
  }
  return made;
}

async function makeRequestsForPeriod() {
  const { data, error } = await ctx.sb.from('elec_bills').select('*').eq('period', $('ePeriod').value).eq('status', 'imported');
  if (error) return alert(error.message);
  if (!data.length) return alert('ما فيه فواتير جاهزة بدون أمر صرف في هذا الشهر.');
  const n0 = groupForRequests(data).length;
  if (!n0) return alert('الفواتير الجاهزة ما لها دار مربوطة في فنار. اربطها من «الحسابات المرجعية».');
  if (!confirm(`إنشاء ${n0} طلب صرف (طلب لكل دار) لـ ${data.length} فاتورة؟ بتنتظر اعتمادك النهائي قبل الرفع لفنار.`)) return;
  try { const n = await makeRequests(data); ctx.toast(`انشأ ${n} طلب صرف`, 'بانتظار اعتمادك في «الطلبات»'); } catch (e) { alert(e.message); }
  loadBills();
}

// اعتماد نهائي جماعي بعد مراجعة ملخص الشهر (المالك فقط، عن طريق نفس دالة الاعتماد)
async function approvePeriod() {
  const { sb } = ctx;
  const { data, error } = await sb.from('elec_bills').select('total, request_id, requests!inner(status)').eq('period', $('ePeriod').value).eq('requests.status', 'review2');
  if (error) return alert(error.message);
  if (!data.length) return alert('ما فيه أوامر صرف كهرباء بانتظار اعتمادك في هذا الشهر.');
  const sum = data.reduce((s, b) => s + Number(b.total), 0);
  const reqIds = [...new Set(data.map((b) => b.request_id))];
  if (!confirm(`اعتماد ${reqIds.length} طلب صرف كهرباء لشهر ${periodLabel($('ePeriod').value)} بإجمالي ${fmt(sum)} ريال، ورفعها لفنار باسمك؟`)) return;
  let ok = 0; const fails = [];
  for (const rid of reqIds) {
    const { error: e } = await sb.rpc('decide_request', { p_id: rid, p_action: 'approve', p_note: null });
    if (e) fails.push(e.message); else ok++;
  }
  ctx.toast(`اعتُمد ${ok} أمر صرف كهرباء`, fails.length ? `تعذّر ${fails.length}: ${fails[0]}` : 'بتنرفع لفنار خلال دقائق');
  loadBills();
}

// ملخص التنبيهات عند الدخول (للإدارة ولحساب شركة الكهرباء)
export async function elecAlertsSummary(sb) {
  const { data, error } = await sb.from('elec_bills').select('*').neq('status', 'paid').neq('status', 'cancelled');
  if (error || !data) return null;
  const now = today0();
  const al = data.map((b) => billAlert(b, now)).filter(Boolean);
  const black = al.filter((a) => a.level === 'black'), red = al.filter((a) => a.level === 'red');
  if (!black.length && !red.length) return null;
  return {
    title: black.length ? `⚫ ${black.length} فاتورة كهرباء عليها تاريخ فصل` : `🔴 ${red.length} فاتورة كهرباء مر عليها أسبوع بدون سداد`,
    sub: [black.some((a) => a.late) ? 'فات آخر موعد للسداد لبعضها!' : '', black.length && red.length ? `و${red.length} متأخرة أسبوع` : '', red.some((a) => a.changed) ? 'بعض المبالغ تغيّرت' : ''].filter(Boolean).join(' · '),
  };
}

// ---------- مراحل أمر الصرف في فنار ----------
const REJ = /رفض|مرفوض|إعادة|اعادة|ارجاع|إرجاع/;
export const fanarRejected = (o) => !!o && (REJ.test(o.status || '') || (o.stages || []).some((s) => REJ.test(s.value || '')));
export const rejectedStage = (o) => (o?.stages || []).find((s) => REJ.test(s.value || ''));
const stageState = (v) => (!v || v.trim() === '—' ? 'wait' : REJ.test(v) ? 'bad' : 'ok');
export function fanarBlock(o, esc) {
  if (!o) return '';
  const rej = fanarRejected(o);
  const done = /مكتمل|مقفل|تم الإقفال|منتهي/.test(o.status || '');
  const cls = rej ? 'bad' : done ? 'ok' : 'info';
  const stages = (o.stages || []).map((s) => {
    const st = stageState(s.value);
    const icon = st === 'ok' ? '✅' : st === 'bad' ? '⛔' : '⏳';
    const [who, verdict, when] = String(s.value || '').split('•').map((x) => x.trim());
    return `<li style="margin:4px 0;${st === 'bad' ? 'color:var(--bad);font-weight:700' : st === 'wait' ? 'color:var(--muted)' : ''}">${icon} ${esc(s.label)}${st === 'wait' ? ' — لم تصل بعد' : ` — ${esc(who || '')}${verdict ? ` (${esc(verdict)})` : ''}${when ? ` <span class="hint">${esc(when)}</span>` : ''}`}</li>`;
  }).join('');
  return `<details style="margin-top:10px" ${rej ? 'open' : ''}>
    <summary style="cursor:pointer"><span class="pill ${cls}" style="margin:0">فنار ${esc(o.no)}: ${esc(o.status || '—')}</span>${o.updated ? ` <span class="hint">آخر تحديث ${esc(o.updated)}</span>` : ''}</summary>
    <ul style="list-style:none;padding:0;margin:8px 0 0">${stages || '<li class="hint">ما فيه مراحل مسجّلة</li>'}</ul>
  </details>`;
}

// ---------- الفواتير والتنبيهات ----------
// ⚫ تاريخ فصل: لازم السداد قبله بـ 3 أيام · 🔴 مر أسبوع وما انسددت · حساب ما له فاتورة هالشهر
export function billAlert(b, now = today0()) {
  if (b.status === 'paid' || b.status === 'cancelled') return null;
  if (b.cutoff_date) {
    const deadline = new Date(new Date(b.cutoff_date).getTime() - CUTOFF_MARGIN_DAYS * DAY);
    return { level: 'black', deadline, late: now > deadline };
  }
  const start = b.inv_date || b.created_at;
  if (start && (now - new Date(start)) / DAY >= RED_AFTER_DAYS) return { level: 'red', changed: b.current_due != null && r2(b.current_due) !== r2(b.total) };
  return null;
}

async function loadBills() {
  if (!$('eBillsList')) return;
  const { sb, esc } = ctx;
  const period = $('ePeriod').value || thisPeriod();
  $('eBillsList').innerHTML = '<div class="empty">جاري التحميل…</div>';
  try { await loadBase(); } catch (e) { $('eBillsList').innerHTML = `<div class="empty">${esc(e.message)}</div>`; $('eSummary').textContent = ''; $('eAlerts').innerHTML = ''; return; }
  const [{ data: bills, error }, { data: open }] = await Promise.all([
    sb.from('elec_bills').select('*, requests(status, fanar_order_no, reject_reason)').eq('period', period).order('account_no'),
    sb.from('elec_bills').select('*').neq('status', 'paid').neq('status', 'cancelled').lt('period', period),
  ]);
  if (error) { $('eBillsList').innerHTML = `<div class="empty">تعذّر التحميل: ${esc(error.message)}</div>`; return; }

  // حالة كل أمر صرف في فنار (يتحدث كل ساعة من مزامنة مسار)
  const nos = [...new Set(bills.map((b) => b.requests?.fanar_order_no).filter(Boolean))];
  const { data: ords } = nos.length ? await sb.from('orders').select('no, status, updated, stages').in('no', nos) : { data: [] };
  const fanar = Object.fromEntries((ords || []).map((o) => [o.no, o]));

  const active = Object.values(accounts).filter((a) => a.active);
  const have = new Set(bills.map((b) => b.account_no));
  const missing = active.filter((a) => !have.has(a.account_no));
  const paid = bills.filter((b) => b.status === 'paid').length;
  const req = bills.filter((b) => b.status === 'requested').length;
  const total = bills.reduce((s, b) => s + Number(b.total), 0);
  $('eSummary').innerHTML = `<span>${periodLabel(period)}: ${bills.length} فاتورة من ${active.length} حساب — ${fmt(total)} ريال</span>
    <span>جاهزة ${bills.length - paid - req} · عليها أمر صرف ${req} · مسددة ${paid}${missing.length ? ` · <b style="color:var(--bad)">ناقصة ${missing.length}</b>` : ''}</span>`;

  // ملخص فنار: كم أمر في كل حالة، والمرفوض بالأحمر
  const fz = Object.values(fanar);
  const rejected = fz.filter(fanarRejected);
  const byStatus = {};
  fz.forEach((o) => { byStatus[o.status || '—'] = (byStatus[o.status || '—'] || 0) + 1; });
  if (fz.length) $('eSummary').innerHTML += `<span style="flex-basis:100%">فنار: ${Object.entries(byStatus).map(([k, n]) => `${esc(k)} ${n}`).join(' · ')}</span>`;

  // التنبيهات: فواتير الشهر + المتأخر من الأشهر السابقة
  const all = [...new Map([...(open || []), ...bills].map((b) => [b.id, b])).values()];
  const blacks = all.map((b) => [b, billAlert(b)]).filter(([, a]) => a?.level === 'black').sort((a, b) => a[1].deadline - b[1].deadline);
  const reds = all.map((b) => [b, billAlert(b)]).filter(([, a]) => a?.level === 'red');
  const name = (acc) => esc(accounts[acc]?.se_name || accounts[acc]?.house || acc);
  const houseOf = (no) => bills.find((b) => b.requests?.fanar_order_no === no);
  $('eAlerts').innerHTML = [
    rejected.length ? `<article class="row" style="border-color:var(--bad);background:var(--bad-bg)"><div class="rtitle" style="color:var(--bad)">⛔ ${rejected.length} أمر صرف مرفوض في فنار</div>
      <ul style="margin:8px 0 0;padding-inline-start:18px">${rejected.map((o) => { const st = rejectedStage(o); const b = houseOf(o.no);
        return `<li>${esc(accounts[b?.account_no]?.house || '')} — فنار ${esc(o.no)}${st ? ` — <b>${esc(st.label)}</b>: ${esc(st.value)}` : ''}</li>`; }).join('')}</ul></article>` : '',
    blacks.length ? `<article class="row" style="background:#1d2a26;color:#fff;border-color:#1d2a26"><div class="rtitle">⚫ ${blacks.length} فاتورة عليها تاريخ فصل</div>
      <ul style="margin:8px 0 0;padding-inline-start:18px">${blacks.map(([b, a]) => `<li>${name(b.account_no)} — ${fmt(b.current_due ?? b.total)} ريال — الفصل ${dstr(b.cutoff_date)} — <b>${a.late ? 'فات آخر موعد للسداد!' : `سدّد قبل ${dstr(a.deadline)}`}</b></li>`).join('')}</ul></article>` : '',
    reds.length ? `<article class="row" style="border-color:var(--bad);background:var(--bad-bg)"><div class="rtitle" style="color:var(--bad)">🔴 ${reds.length} فاتورة مر عليها أسبوع وما انسددت</div>
      <ul style="margin:8px 0 0;padding-inline-start:18px">${reds.map(([b, a]) => `<li>${name(b.account_no)} — ${fmt(b.total)} ريال${a.changed ? ` ← المستحق الحين ${fmt(b.current_due)} ريال: <b>راجع أمر الصرف في فنار، المبلغ تغيّر</b>` : ''}</li>`).join('')}</ul></article>` : '',
    missing.length ? `<article class="row" style="border-color:var(--wait);background:var(--wait-bg)"><div class="rtitle" style="color:var(--wait)">${missing.length} حساب ما له فاتورة في ${periodLabel(period)}</div>
      <div class="hint" style="color:var(--wait)">${missing.map((a) => `${esc(a.se_name || a.account_no)} (${esc(a.account_no)})`).join('، ')}</div></article>` : '',
  ].join('');

  // الفواتير مجمعة تحت كل دار
  const REQ = { review1: ['بانتظار المراجعة', 'info'], review2: ['بانتظار الاعتماد النهائي', 'info'], pending: ['معتمد، بانتظار الرفع', ''], submitting: ['جاري الرفع لفنار', 'info'], submitted: ['انرفع لفنار ✓', 'ok'], failed: ['ما انرفع', 'bad'], check: ['تحت المراجعة', 'info'], rejected: ['مرفوض', 'bad'] };
  const groups = {};
  bills.forEach((b) => { (groups[accounts[b.account_no]?.house || '— بدون دار —'] ||= []).push(b); });
  $('eBillsCount').textContent = `${bills.length} فاتورة في ${Object.keys(groups).length} دار`;
  $('eBillsList').innerHTML = bills.length ? Object.entries(groups).sort().map(([h, rows]) => `
    <article class="row">
      <div class="rtop"><div class="rtitle">${esc(h)}${rows.length > 1 ? `<span class="tag">${rows.length} حسابات</span>` : ''}</div>
        <div class="amount">${fmt(rows.reduce((s, b) => s + Number(b.total), 0))} ريال</div></div>
      <table style="margin-top:8px"><tbody>${rows.map((b) => {
        const a = billAlert(b);
        const [rl, rc] = b.status === 'paid' ? ['مسددة ✓', 'ok'] : b.requests ? (REQ[b.requests.status] || [b.requests.status, '']) : ['جاهزة، بدون أمر صرف', ''];
        return `<tr>
          <td>${a?.level === 'black' ? '⚫ ' : a?.level === 'red' ? '🔴 ' : ''}${name(b.account_no)}<div class="hint" dir="ltr" style="text-align:right">${esc(b.account_no)} · فاتورة ${esc(b.inv_no)}</div></td>
          <td>${fmt(b.total)}${b.current_due != null && r2(b.current_due) !== r2(b.total) ? `<div class="hint" style="color:var(--bad)">المستحق الحين ${fmt(b.current_due)}</div>` : ''}</td>
          <td><span class="pill ${rc}" style="margin:0">${esc(rl)}</span>${b.requests?.fanar_order_no ? `<div class="hint">فنار ${esc(b.requests.fanar_order_no)}</div>` : ''}</td>
          <td style="white-space:nowrap">${[
            b.file_path ? `<button class="linkbtn" type="button" data-efile="${esc(b.file_path)}">الفاتورة</button>` : '',
            ctx.me.owner && b.status !== 'paid' ? `<button class="linkbtn" type="button" data-epaid="${b.id}">تم السداد</button>` : '',
          ].filter(Boolean).join(' · ')}</td>
        </tr>`;
      }).join('')}</tbody></table>
      ${fanarBlock(fanar[rows.find((b) => b.requests?.fanar_order_no)?.requests.fanar_order_no], esc)}
    </article>`).join('') : `<div class="empty">ما فيه فواتير كهرباء لشهر ${periodLabel(period)}. استوردها من «استيراد من تسهيل».</div>`;

  $('eBillsList').querySelectorAll('[data-efile]').forEach((b) => b.addEventListener('click', async () => {
    const { data, error: e } = await sb.storage.from('invoices').createSignedUrl(b.dataset.efile, 300);
    if (e) return alert('تعذّر فتح الملف');
    window.open(data.signedUrl, '_blank', 'noopener');
  }));
  $('eBillsList').querySelectorAll('[data-epaid]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('تأكيد إن الفاتورة انسددت؟')) return;
    const { error: e } = await sb.from('elec_bills').update({ status: 'paid', paid_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('id', b.dataset.epaid);
    if (e) return alert(e.message);
    loadBills();
  }));
}

// ---------- الحسابات المرجعية ----------
function renderAccounts() {
  const { esc } = ctx;
  const q = normText($('eAccQ').value);
  const rows = Object.values(accounts).filter((a) => !q || normText(`${a.se_name} ${a.house} ${a.account_no}`).includes(q));
  const byHouse = {};
  Object.values(accounts).forEach((a) => { if (a.house) byHouse[a.house] = (byHouse[a.house] || 0) + 1; });
  $('eAccCount').textContent = `${Object.keys(accounts).length} حساب في ${Object.keys(byHouse).length} دار · بدون دار: ${Object.values(accounts).filter((a) => !a.house).length}`;
  $('eAccList').innerHTML = rows.map((a) => `<tr>
    <td>${esc(a.se_name || '')}<div class="hint" dir="ltr" style="text-align:right">${esc(a.account_no)}${a.meter_no ? ` · ${esc(a.meter_no)}` : ''}</div></td>
    <td>${ctx.me.owner ? `<input data-acc="${esc(a.account_no)}" list="eHouses" value="${esc(a.house || '')}" style="padding:6px 8px">` : esc(a.house || '—')}
      ${a.house && byHouse[a.house] > 1 ? `<div class="hint">${byHouse[a.house]} حسابات لهذي الدار</div>` : ''}</td>
    <td><input type="checkbox" data-active="${esc(a.account_no)}" ${a.active ? 'checked' : ''} ${ctx.me.owner ? '' : 'disabled'} style="width:auto"></td>
  </tr>`).join('') || '<tr><td colspan="3" class="empty">ما فيه حسابات للحين. أضفها من فوق، أو تنضاف تلقائياً مع أول استيراد.</td></tr>';
  $('eAccList').querySelectorAll('[data-acc]').forEach((inp) => inp.addEventListener('change', async () => {
    const house = inp.value.trim();
    if (house && !houses.includes(house)) { alert('اسم الدار لازم يكون مثل ما هو في فنار.'); return; }
    const { error } = await ctx.sb.from('elec_accounts').update({ house: house || null, updated_at: new Date().toISOString() }).eq('account_no', inp.dataset.acc);
    if (error) return alert(error.message);
    accounts[inp.dataset.acc].house = house || null; renderAccounts();
  }));
  $('eAccList').querySelectorAll('[data-active]').forEach((inp) => inp.addEventListener('change', async () => {
    const { error } = await ctx.sb.from('elec_accounts').update({ active: inp.checked, updated_at: new Date().toISOString() }).eq('account_no', inp.dataset.active);
    if (error) { alert(error.message); inp.checked = !inp.checked; return; }
    accounts[inp.dataset.active].active = inp.checked;
  }));
}

export function parseAccountLines(text) {
  return text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => {
    const parts = l.split(/\t|,|،|;/).map((x) => x.trim()).filter(Boolean);
    const accIdx = parts.findIndex((p) => /^\d{6,}$/.test(accKey(p)) && accKey(p) === toLatinDigits(p).replace(/\s/g, ''));
    if (accIdx < 0) return null;
    const account_no = accKey(parts[accIdx]);
    const rest = parts.filter((_, i) => i !== accIdx);
    const meter = rest.find((p) => /^[A-Z]{2,4}\d{6,}$/i.test(p)) || null;
    const se_name = rest.find((p) => p !== meter) || null;
    return { account_no, se_name, meter_no: meter };
  }).filter(Boolean);
}

async function addAccounts() {
  const rows = parseAccountLines($('eAccPaste').value);
  if (!rows.length) return accMsg('ما لقيت أرقام حسابات في النص.', 'err');
  await loadBase();
  const up = rows.map((r) => ({
    ...r,
    se_name: r.se_name || accounts[r.account_no]?.se_name || null,
    meter_no: r.meter_no || accounts[r.account_no]?.meter_no || null,
    house: accounts[r.account_no]?.house || suggestHouse(r.se_name || '') || null,
    active: accounts[r.account_no]?.active ?? true,
    updated_at: new Date().toISOString(),
  }));
  const { error } = await ctx.sb.from('elec_accounts').upsert(up);
  if (error) return accMsg(error.message, 'err');
  await loadBase();
  const linked = up.filter((r) => r.house).length;
  accMsg(`تم ✓ ${up.length} حساب، انربط منها بالدور تلقائياً ${linked}. راجع الربط في الجدول وعدّل اللي يحتاج.`, 'ok');
  $('eAccPaste').value = '';
  renderAccounts();
}
