-- مِسَار — قسم الكهرباء
-- شغّل هذا الملف مرة وحدة بعد schema.sql: Supabase ← SQL Editor ← New query ← الصق ← Run
-- آمن إذا انشغّل أكثر من مرة.

-- ========== الحسابات المرجعية: كل حساب كهرباء مربوط بدار في فنار ==========
-- الدار الواحدة ممكن يكون لها أكثر من حساب (مثل دار الفرقان 1 و 2)
create table if not exists public.elec_accounts (
  account_no text primary key,                -- رقم الحساب في السعودية للكهرباء (ثابت)
  se_name text,                               -- اسم الحساب مثل ما يطلع في موقع الكهرباء
  house text,                                 -- اسم الدار مثل ما هو في فنار (للربط مع أمر الصرف)
  meter_no text,
  active boolean not null default true,       -- false = حساب ما نتوقع له فاتورة (مفصول أو ملغي)
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ========== الفواتير ==========
-- مفتاح منع التكرار: رقم الحساب + رقم الفاتورة
create table if not exists public.elec_bills (
  id uuid primary key default gen_random_uuid(),
  account_no text not null references public.elec_accounts(account_no) on update cascade,
  inv_no text not null,
  period text not null check (period ~ '^\d{4}-\d{2}$'),   -- شهر الفاتورة YYYY-MM
  inv_date date,
  amount numeric(14,2) not null default 0,    -- قبل الضريبة (شامل الرصيد السابق إن وجد)
  vat numeric(14,2) not null default 0,
  total numeric(14,2) not null check (total >= 0),   -- مبلغ أمر الصرف
  due_date date,                              -- تاريخ الاستحقاق
  cutoff_date date,                           -- تاريخ الفصل (إن وجد)
  current_due numeric(14,2),                  -- آخر مبلغ مستحق قُرئ من موقع الكهرباء
  amount_history jsonb not null default '[]', -- [{at, amount}] كل تغيّر في المبلغ المستحق
  checked_at timestamptz,                     -- آخر مرة قُرئت حالة الحساب من موقع الكهرباء
  file_path text,                             -- PDF الفاتورة في مخزن invoices
  request_id uuid references public.requests(id) on delete set null,
  status text not null default 'imported' check (status in ('imported','requested','paid','cancelled')),
  paid_at timestamptz,
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (account_no, inv_no)
);
create index if not exists elec_bills_period_idx on public.elec_bills(period);
create index if not exists elec_bills_request_idx on public.elec_bills(request_id);

-- ========== طلبات الكهرباء تبدأ دائماً بانتظار الاعتماد النهائي ==========
-- حتى لو أنشأها المالك: ما فيه صرف بدون اعتماد بشري بعد مراجعة الملخص
alter table public.requests add column if not exists source text;

create or replace function private.set_initial_status() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.source = 'electricity' then
    new.status := 'review2';
  elsif private.is_owner() then
    new.status := 'pending';
  elsif private.is_reviewer() then
    new.status := 'review2'; new.review1_by := auth.uid(); new.review1_at := now();
  elsif exists (select 1 from public.admins where role = 'reviewer') then
    new.status := 'review1';
  else
    new.status := 'review2';
  end if;
  new.fanar_order_no := null; new.error := null;
  return new;
end;
$$;

-- ========== الصلاحيات: الإدارة تقرأ، والمالك يكتب ==========
alter table public.elec_accounts enable row level security;
alter table public.elec_bills enable row level security;

drop policy if exists elec_accounts_read on public.elec_accounts;
create policy elec_accounts_read on public.elec_accounts for select using (private.is_admin());
drop policy if exists elec_accounts_write on public.elec_accounts;
create policy elec_accounts_write on public.elec_accounts for all using (private.is_owner()) with check (private.is_owner());

drop policy if exists elec_bills_read on public.elec_bills;
create policy elec_bills_read on public.elec_bills for select using (private.is_admin());
drop policy if exists elec_bills_write on public.elec_bills;
create policy elec_bills_write on public.elec_bills for all using (private.is_owner()) with check (private.is_owner());

-- ========== حالة الفاتورة تتبع حالة أمر الصرف ==========
create or replace function private.elec_follow_request() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'rejected' then
    -- الطلب انرفض: الفاتورة ترجع جاهزة لطلب جديد
    update public.elec_bills set status = 'imported', request_id = null, updated_at = now()
    where request_id = new.id and status = 'requested';
  end if;
  return null;
end;
$$;
drop trigger if exists elec_follow_request on public.requests;
create trigger elec_follow_request after update of status on public.requests
  for each row when (new.source = 'electricity') execute function private.elec_follow_request();

-- ========== المستفيد: الشركة السعودية للكهرباء ==========
-- بدون اسم مستخدم: ما ينسوى لها حساب دخول، بس تُستخدم لربط الطلبات وأوامر فنار
insert into public.companies (name, fanar_name)
select 'الشركة السعودية للكهرباء', 'الشركة السعودية للكهرباء'
where not exists (select 1 from public.companies where fanar_name = 'الشركة السعودية للكهرباء');

-- ========== (إضافة) إرفاق إكسل تسهيل، وحساب شركة الكهرباء يشوف الفواتير والتنبيهات ==========
alter table public.elec_bills add column if not exists excel_path text;

create or replace function private.is_sec() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.companies where user_id = auth.uid() and fanar_name = 'الشركة السعودية للكهرباء');
$$;
revoke all on function private.is_sec() from public, anon;
grant execute on function private.is_sec() to authenticated;

drop policy if exists elec_accounts_read on public.elec_accounts;
create policy elec_accounts_read on public.elec_accounts for select using (private.is_admin() or private.is_sec());
drop policy if exists elec_bills_read on public.elec_bills;
create policy elec_bills_read on public.elec_bills for select using (private.is_admin() or private.is_sec());
