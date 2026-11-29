// اتصال Supabase من جهة الخادم (بمفتاح service_role السري، ما يطلع للمتصفح أبداً)
import { config } from './common.js';

export async function supa() {
  const url = process.env.SUPABASE_URL || config.supabaseUrl;
  const key = process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key || /ضع/.test(url)) return null;
  const { createClient } = await import('@supabase/supabase-js');
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

// يرمي خطأ واضح إذا رجع Supabase خطأ
export function ok({ data, error }, what) {
  if (error) throw new Error(`Supabase (${what}): ${error.message}`);
  return data;
}
