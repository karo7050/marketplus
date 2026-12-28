# MarketPlus V2 — گزارش فاز ۳: احراز هویت و امنیت (Authentication & Security)

تاریخ: 2026-12-28 | برنچ: `main` | کامیت‌ها: `1727013` (کد auth)، `c8117a1`+`963ba86` (sync کلید در workflow) | آخرین Deploy: **success** | تست زنده: **موفق کامل**

---

## ۱) خلاصه

سامانه احراز هویت چندکاربره با Supabase Auth پیاده و روی پروداکشن فعال شد: **ورود با ایمیل/رمز** + ثبت‌نام با تأیید ایمیل + بازیابی رمز + آماده‌سازی کامل Google OAuth + تأیید هویت سمت سرور در هر درخواست + نقش‌های ADMIN/USER + منوی کاربر و صفحه تنظیمات. تست E2E واقعی مرورگر: ثبت کاربر → ورود → داشبورد → منوی حساب → تنظیمات → خروج همه‌جا — همه بدون خطای کنسول.

پلتفرم طبق قانون پروژه همچنان **بدون حساب هم کاملاً کار می‌کند** (داده بازار عمومی) — auth فقط لایه خصوصی را اضافه می‌کند.

## ۲) معماری تأیید هویت (نکته کلیدی امنیتی)

- **مرورگر هیچ‌وقت خودش را معرفی نمی‌کند که باور شود** — هر درخواست حساس، توکن را با introspection واقعی به سرور Auth بازمی‌فرستد (`GET /auth/v1/user`): توکن منقضی/باطل/جعلی همه fail-closed (تست شد: توکن جعلی → 401 صادقانه)
- کلید **publishable** (`sb_publishable_...`) از `/api/v1/auth/config` به مرورگر می‌رسد — این کلید رسماً عمومی است و RLS محافظ واقعی است؛ **کلید سرویس هرگز از Worker خارج نمی‌شود**
- همگام‌سازی کلید publishable به Worker بدون هیچ افشای مقدار: مرحله جدید در workflow دیپلوی آن را از GitHub Secrets با `wrangler secret put` می‌برد (بعد از deploy)

## ۳) فایل‌ها (Files Modified)

```
+ src/app/api/v1/auth/config/route.ts      پابلیک بوت‌استرپ (url + anon key + hasAnonKey)
+ src/app/api/v1/auth/me/route.ts          تأیید توکن + نقش از profiles
+ src/lib/server-auth.ts                   introspection token (fail-closed)
+ src/lib/auth-client.ts                   کلاینت مرورگر + اکشن‌ها (signup/signin/reset/google)
+ src/components/auth/auth-provider.tsx    Context با ۴ وضعیت صادقانه: loading/unavailable/anon/authed
+ src/app/login/page.tsx                   ورود، ثبت‌نام، بازیابی، تعیین رمز جدید، Google
+ src/app/settings/page.tsx                پروفایل+نقش، تغییر رمز، خروج همه‌جا
~ src/components/layout/site-header.tsx    دکمه Sign in / منوی کاربر (بدون UI مرده در هیچ حالتی) + آیتم Settings در ناوبری
~ src/app/layout.tsx                       AuthProvider دور کل اپ
~ next.config.ts                           CSP: مجوز supabase https+wss برای connect-src
~ .github/workflows/deploy-cloudflare.yml  sync SUPABASE_ANON_KEY از GitHub Secrets به Worker secret
```

## ۴) تست‌های انجام‌شده (همه واقعی، روی پروداکشن)

| تست | نتیجه |
|---|---|
| زنجیره auth با REST (قبل از کدنویسی): ساخت کاربر admin-API → password grant → introspect → trigger خودکار profile → cascade delete | ✅ کامل |
| `/api/v1/auth/me` بدون توکن | ✅ 401 صادقانه |
| `/api/v1/auth/me` با توکن جعلی | ✅ 401 fail-closed |
| `/auth/config` پس از sync | ✅ configured:true، کلید sb_publishable سرو می‌شود |
| CSP روی /login شامل دامنه supabase (https+wss) | ✅ |
| **E2E مرورگر واقعی**: صفحه ورود → fill → sign in → ریدایرکت `/` → منوی حساب در هدر → /settings با نقش و اطلاعات → Sign out everywhere → برگشت به anon + دکمه Sign in | ✅ همه |
| خطای کنسول مرورگر | ✅ صفر |
| trigger خودکار profile برای کاربر تست | ✅ ردیف با role=USER ساخته شد؛ با حذف کاربر cascade پاک شد |
| رگرسیون ۱۱ صفحه | ✅ همه 200 |
| Health سه‌سبز | ✅ |

**دو خطای مسیر که پیدا و رفع شد:**
1. `42P01` در فاز ۲ (قبلاً گزارش شد) — خارج از این فاز
2. `startup_failure` در deploy workflow: کانتکست `secrets` در شرط `if` مرحله‌ای مجاز نیست → گارد به داخل اسکریپت منتقل شد (run `52255100141` مستند شد؛ run بعدی success)

## ۵) دو اقدام Supabase Dashboard از شما (برای تکمیل)

1. **Redirect URLs (مهم برای ایمیل‌ها):** Supabase Dashboard → Authentication → URL Configuration →
   - Site URL: `https://app.marketplus.workers.dev`
   - Redirect URLs: `https://app.marketplus.workers.dev/**`
   تا لینک تأیید ایمیل و بازیابی رمز به سایت برگردند (الان email confirmation پیام صادقانه «ایمیل را چک کنید» می‌دهد و ورود پس از تأیید کار می‌کند؛ بدون این تنظیم لینک ایمیل به localhost پیش‌فرض می‌رود)
2. **Google OAuth (اختیاری، هر وقت خواستید):** Authentication → Providers → Google → Client ID/Secret از Google Cloud Console. تا آن موقع دکمه Google پیام صادقانه «فعال نیست» می‌دهد (کد مسیر کامل آماده است)

**و یک SQL برای ارتقای خودتان به ADMIN بعد از اولین ثبت‌نام** (در SQL Editor اجرا کنید):
```sql
update profiles set role='ADMIN'
where id = (select id from profiles order by created_at limit 1);
```

## ۶) مسائل باقی‌مانده

- تست کامل ماتریس RLS از مرورگر (ثبت در journal خصوصی کاربر) به فاز ۶/۸ موکول شد — سیاست‌ها در فاز ۲ نوشته و اعمال شده‌اند
- داده ژورنال localStorage فعلی هنوز به حساب متصل نیست — مایگریشن داده در فاز ۸ (طبق برنامه Master Prompt)
- بانضمام فوق، فاز ۳ کامل است؛ فاز بعدی طبق ترتیب: **فاز ۴ — موتور داده (BTC Dominance، Fear & Greed، حجم کل بازار با منابع رایگان)**
