-- مِسَار — إشعارات الجوال (Web Push) لتنبيهات الكهرباء
-- 1) شغّل هذا الملف في SQL Editor بعد ما تستبدل <MASAR_PUSH_SECRET> بنفس السر المحفوظ في أسرار الدالة.
-- 2) انشر الدالة supabase/functions/masar-push (بدون التحقق من JWT، لأنها تتحقق بنفسها).

create table if not exists public.push_subs (
  endpoint text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  p256dh text not null,
  auth text not null,
  ua text,
  created_at timestamptz not null default now()
);
alter table public.push_subs enable row level security;
drop policy if exists push_subs_own on public.push_subs;
create policy push_subs_own on public.push_subs for all using (user_id = auth.uid()) with check (user_id = auth.uid());

-- كل يومين الساعة 8:40 مساءً بتوقيت الرياض (17:40 UTC)
select cron.unschedule('masar-elec-push') where exists (select 1 from cron.job where jobname = 'masar-elec-push');
select cron.schedule('masar-elec-push', '40 17 */2 * *', $$
  select net.http_post(
    url := 'https://aowgomptpfkzlvwcurpd.supabase.co/functions/v1/masar-push',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-masar-secret', '<MASAR_PUSH_SECRET>'),
    body := '{}'::jsonb
  );
$$);
