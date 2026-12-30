-- مِسَار — قاعدة البيانات في Supabase
-- شغّل هذا الملف مرة وحدة: Supabase ← SQL Editor ← New query ← الصق ← Run

-- ========== الجداول ==========
create table if not exists public.admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);

create table if not exists public.companies (
  id uuid primary key default gen_random_uuid(),
  name text not null,                 -- الاسم اللي يطلع في مِسَار
  fanar_name text,                    -- الاسم مثل ما يطلع في «بيانات المستفيد» في فنار (للربط)
  email text unique,
  user_id uuid unique references auth.users(id) on delete set null,
  initial_password text,              -- كلمة المرور المبدئية (تشوفها الإدارة وتعطيها للشركة)
  invited_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.admin_invites (   -- للخادم بس: إيميلات المدراء اللي توصلهم دعوة
  email text primary key,
  user_id uuid references auth.users(id) on delete set null,
  invited_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.houses (
  name text primary key,
  updated_at timestamptz not null default now()
);

create table if not exists public.request_types (
  code text primary key,
  name text not null
);

create table if not exists public.requests (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  house text not null,
  request_type text not null default '3130008' references public.request_types(code),
  description text not null check (char_length(description) between 3 and 2000),
  beneficiary text not null check (char_length(beneficiary) between 2 and 2000),
  amount numeric(14,2) not null check (amount > 0),
  files text[] not null default '{}',
  status text not null default 'pending' check (status in ('pending','submitting','submitted','failed','check')),
  fanar_order_no text,
  error text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  submitted_at timestamptz
);

create table if not exists public.orders (
  no text primary key,
  company_id uuid references public.companies(id) on delete set null,
  company text, amount text, description text, department text,
  status text, updated text, submitted text,
  m boolean default false,
  stages jsonb default '[]',
  synced_at timestamptz
);
create index if not exists orders_company_idx on public.orders(company_id);
create index if not exists requests_company_idx on public.requests(company_id);

-- ========== أدوات الصلاحيات (في مخطط خاص ما يطلع في الـ API) ==========
create schema if not exists private;
grant usage on schema private to authenticated;
create or replace function private.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admins where user_id = auth.uid());
$$;

create or replace function private.my_company() returns uuid
language sql stable security definer set search_path = public as $$
  select id from public.companies where user_id = auth.uid();
$$;
revoke all on function private.is_admin() from public, anon;
revoke all on function private.my_company() from public, anon;
grant execute on function private.is_admin() to authenticated;
grant execute on function private.my_company() to authenticated;

-- ========== الخصوصية: كل شركة تشوف حقها بس، والمدير يشوف الكل ==========
alter table public.admins enable row level security;
alter table public.companies enable row level security;
alter table public.houses enable row level security;
alter table public.request_types enable row level security;
alter table public.requests enable row level security;
alter table public.orders enable row level security;
alter table public.admin_invites enable row level security;

drop policy if exists admins_self on public.admins;
create policy admins_self on public.admins for select using (user_id = auth.uid());

drop policy if exists companies_read on public.companies;
create policy companies_read on public.companies for select using (user_id = auth.uid() or private.is_admin());
drop policy if exists companies_admin_write on public.companies;
create policy companies_admin_write on public.companies for all using (private.is_admin()) with check (private.is_admin());

drop policy if exists houses_read on public.houses;
create policy houses_read on public.houses for select to authenticated using (true);
drop policy if exists types_read on public.request_types;
create policy types_read on public.request_types for select to authenticated using (true);

drop policy if exists requests_read on public.requests;
create policy requests_read on public.requests for select using (company_id = private.my_company() or private.is_admin());
drop policy if exists requests_insert on public.requests;
create policy requests_insert on public.requests for insert with check (
  company_id = private.my_company() and status = 'pending' and fanar_order_no is null
);
drop policy if exists requests_admin_update on public.requests;
create policy requests_admin_update on public.requests for update using (private.is_admin()) with check (private.is_admin());

drop policy if exists orders_read on public.orders;
create policy orders_read on public.orders for select using (company_id = private.my_company() or private.is_admin());

-- ========== ملفات الفواتير: مجلد لكل شركة، خاص ==========
insert into storage.buckets (id, name, public, file_size_limit)
values ('invoices', 'invoices', false, 4194304)
on conflict (id) do nothing;

drop policy if exists invoices_upload on storage.objects;
create policy invoices_upload on storage.objects for insert to authenticated with check (
  bucket_id = 'invoices' and (storage.foldername(name))[1] = private.my_company()::text
);
drop policy if exists invoices_read on storage.objects;
create policy invoices_read on storage.objects for select to authenticated using (
  bucket_id = 'invoices' and ((storage.foldername(name))[1] = private.my_company()::text or private.is_admin())
);

-- ========== أنواع الطلب (من نموذج فنار) ==========
insert into public.request_types (code, name) values
  ('3130001','الرواتب الادارية'), ('3130002','الرواتب التعليمية'), ('3130003','خارج الدوام'),
  ('3130004','الانتدابات'), ('3130005','مكافآت الحفاظ والمجازين'), ('3130006','البرامج التعليمية المؤقتة'),
  ('3130007','حوافز الطلاب'), ('3130008','الصيانة'), ('3130009','المشاريع القائمة'),
  ('3130010','المشاريع الجديدة'), ('3130011','حملات جمع التبرعات'), ('3130012','مكافآت وحوافز الموظفين'),
  ('3130013','التدريب والتطوير والدراسات'), ('3130014','البرامج التقنية'), ('3130015','الضيافة واللقاءات العامة'),
  ('3130016','الرسوم الحكومية'), ('3130017','الخدمات العامة (كهرباء - ماء - هاتف)'), ('3130018','الايجارات'),
  ('3130019','التأثيث والتجهيز'), ('3130020','عهدة')
on conflict (code) do update set name = excluded.name;

-- ========== الاعتماد على مرحلتين (أُضيف لاحقاً) ==========
-- admins.role: owner | reviewer — staff: حسابات المراجعين
-- requests.status: review1 (بانتظار المراجع) → review2 (بانتظار المالك) → pending (يُرفع لفنار) | rejected
-- كل القرارات عن طريق public.decide_request(id, action, note) وتتحقق من الدور والحالة
-- private.set_initial_status: يحدد أول مرحلة حسب مين رفع الطلب
-- private.link_company_orders + private.norm_name: ربط أوامر فنار بالشركات
-- private.kick_submitter + cron (masar-sync, masar-submit-backup): التشغيل التلقائي

-- الوضع اليدوي (ديسمبر 2026): فنار صار يحجب التصفح الآلي.
-- masar_settings(key,value) و auto_submit=false: اعتماد المالك يحوّل الطلب لـ 'approved'
-- (بانتظار رفعه يدوياً في فنار) بدل 'pending'. decide_request('record', رقم الأمر) يسجّله 'submitted'.
-- لإرجاع الرفع التلقائي: update masar_settings set value='true' where key='auto_submit';
