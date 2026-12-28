# MarketPlus V2 — گزارش فاز ۲: معماری و طراحی دیتابیس

تاریخ: 2026-12-28 | برنچ: `main` | قانون طلایی فاز: **هیچ داده‌ای حذف یا تغییر نمی‌کند؛ همه مایگریشن‌ها idempotent و reversible هستند**

---

## ۱) خلاصه

فاز ۲ طبق ترتیب Master Prompt (§21) انجام شد: **مایگریشن‌های نسخه‌دار + بکاپ کامل اولیه + طراحی امنیت در سطح دیتابیس (RLS)**. هیچ مایگریشنی هنوز روی دیتابیس production اعمال نشده است — این کار با یک paste در Supabase SQL Editor توسط شما انجام می‌شود (دقیقاً مثل فرآیند ساخت ۸ جدول اولیه پروژه) و حدود ۱۰ ثانیه طول می‌کشد.

---

## ۲) بکاپ قبل از هر تغییر (الزام Master Prompt §20)

هر ۸ جدول production با REST کامل dump شد:

| جدول | ردیف | SHA-256 (۸ کاراکتر اول) |
|---|---|---|
| coins | ۹۸ | `89cd470dffb4` |
| derivatives | ۱۷۵ | `c65721789772` |
| news | ۸۰۶ | `bcc727bd9206` |
| signals | ۲۰۱ | `2555f952e12f` |
| scan_log | ۷ | `48076b8cb1f3` |
| ohlcv / performance / watchlist | ۰ | `4f53cda18c2b` (empty) |
| **جمع** | **۱۲۸۸** | manifest.json با timestamp UTC |

مسیر بکاپ: `download/backups/phase2_2026-12-28/` (به `.gitignore` اضافه شد — در مخزن عمومی منتشر نمی‌شود، فقط هش‌ها در manifest ثبت شده). رویه ری‌استور در سند معماری (§۵) آمده است.

---

## ۳) مایگریشن‌های نسخه‌دار ساخته‌شده — `supabase/migrations/`

| فایل | محتوا | تعداد دستور |
|---|---|---|
| `0001_baseline_existing_schema.sql` | بازساز ایده‌مپوتنت هر ۸ جدول فعلی + RLS فعلی + grant ها (برای بازیابی محیط) | ۵۳ |
| `0002_profiles_and_roles.sql` | `profiles` (نقش ADMIN/USER)، تابع `is_admin()`، تریگر ساخت خودکار profile هنگام ثبت‌نام، `touch_updated_at()` | ۲۰ |
| `0003_trading_journal.sql` | `trading_journal` (۳۳ ستون مطابق Master Prompt §13) + `trading_journal_exits` برای پارشال کلوز/خروج چندگانه/TP پله‌ای/Break-even/Trailing | ۲۸ |
| `0004_chart_drawings.sql` | `chart_drawings` — مختصات قیمت/زمان در JSONB، نوع ابزار، قفل/مخفی، قالب‌ها، z-index | ۱۶ |
| `0005_ai_history.sql` | `ai_history` — پاسخ ۷-بخشی JSONB، لینک به signal واقعی | ۱۱ |
| `0006_telegram_settings.sql` | `telegram_settings` — اتصال هویت با کد تأیید، `alert_prefs` (۸ نوع آلرت)، ساعت گزارش روزانه تهران | ۱۴ |
| `0007_audit_logs.sql` | `audit_logs` — insert-only برای کاربران، خواندن فقط ADMIN، IP به‌صورت hash | ۱۱ |
| `0008_signals_lifecycle_extension.sql` | ۱۱ ستون جدید روی signals (exchange، entered_at، tp1/2/3_at، stop_hit_at، invalidated، expires، MFE/MAE) + ۳ ایندکس — فقط ADD COLUMN | ۱۴ |
| `0009_watchlist_user_scoping.sql` | ستون `user_id` (NULL = لیست مشترک legacy)، یونیک جدید (user_id, symbol)، RLS کاربر-محور بدون شکستن رفتار فعلی | ۲۰ |
| `0010_performance_indexes.sql` | ۴ ایندکس برای کوئری‌های داغ dashboard | ۴ |
| `V2_PHASE2_APPLY_ALL.sql` | **همه ۱۰ فایل به‌ترتیب در یک فایل برای paste یکجا** | ۱۹۱ |

### تصمیم‌های طراحی کلیدی
1. **signals بدون CHECK constraint جدید** — وضعیت‌های جدید (WATCH، NEAR_ENTRY، ENTERED، TP1/2/3، STOP_HIT، INVALIDATED، EXPIRED، COMPLETED) در لایه اپ تعریف می‌شوند تا ۱۶۲ رکورد SETTLED فعلی معتبر بمانند.
2. **watchlist دوگانه**: ردیف‌های `user_id IS NULL` = وتچلیست مشترک فعلی (عمومی-خواندنی، دقیقاً رفتار امروز)، ردیف‌های کاربر-دار = خصوصی با RLS. چون همه ترافیک Worker با service_role می‌گذرد (bypass RLS)، رفتار فعلی صفر تغییر می‌کند.
3. **جدول‌های خصوصی** (journal/drawings/ai/telegram): grant فقط به `authenticated` — به anon هیچ grant داده نمی‌شود؛ یعنی حتی قبل از tighten کردن policy ها، از مسیر REST عمومی قابل دسترس نیستند.
4. **ohlcv پر نمی‌شود** — زنجیره زنده صرافی‌ها (رایگان) کافی است؛ پر کردن ۱۵۰ کوین × چند تایم‌فریم سهمیه رایگان Supabase را می‌بلعد (ریسک شناسایی‌شده §۷ ممیزی).
5. **auth.users بدون داده** — همه FK ها به `auth.users(id)` امن‌اند؛ تریگر فقط هنگام ثبت‌نام فاز ۳ فعال می‌شود.

---

## ۴) تست‌های انجام‌شده

| تست | روش | نتیجه |
|---|---|---|
| Syntax هر ۱۰ فایل | پارسر واقعی PostgreSQL (pglast v8.9 / libpg_query) | ✅ ۱۹۱/۱۹۱ دستور PASS |
| Syntax فایل یکپارچه | همان | ✅ PASS |
| ترتیب FK ها | اسکن ترتیبی: هر target قبل از reference ساخته شود | ✅ NONE (۲ مثبت کاذب کامنت بررسی و رد شد) |
| Idempotency | ساختار همه دستورات `IF NOT EXISTS` / `DROP POLICY IF EXISTS` / `ADD COLUMN IF NOT EXISTS` | ✅ اجرای دوباره بی‌خطا (طراحی) |
| اجرای واقعی | postgres محلی نصب نشد (بدون دسترسی root)؛ **اعمال واقعی با SQL Editor** پس از تأیید شما | ⏳ در انتظار paste |
| عدم تغییر داده | هیچ دستور UPDATE/DELETE/DROP DATA در هیچ فایل نیست — فقط CREATE/ADD/GRANT | ✅ بازبینی دستی |

**عدم اجرای واقعی محلی صادقانه گزارش شد** — sandbox بدون root است؛ جبران آن: پارسر رسمی PostgreSQL + طراحی ایده‌مپوتنت + اعمال در محیط واقعی که خودش تست نهایی است.

---

## ۵) رویه بکاپ / ری‌استور (سند معماری)

- **بکاپ**: اسکریپت REST با pagination ۱۰۰۰تایی → JSON + manifest با SHA-256. تکرار قبل از هر فاز بعدی.
- **ری‌استور محیط صفر**: `0001_baseline` → IMPORT بکاپ‌های JSON با اسکریپت REST (INSERT) → `V2_PHASE2_APPLY_ALL`.
- **مایگریشن رو به جلو**: فایل‌های ۰۰۰۱..۰۰۱۰ به‌ترتیب؛ همه idempotent پس اجرای دوباره امن است.
- **DOWN هر مایگریشن** در انتهای خود فایل به‌صورت کامنت مستند شده (نسخه‌ی برگشت، بدون اجرای خودکار).

---

## ۶) تغییرات فایل‌ها (Files Modified)

```
+ supabase/migrations/0001_baseline_existing_schema.sql
+ supabase/migrations/0002_profiles_and_roles.sql
+ supabase/migrations/0003_trading_journal.sql
+ supabase/migrations/0004_chart_drawings.sql
+ supabase/migrations/0005_ai_history.sql
+ supabase/migrations/0006_telegram_settings.sql
+ supabase/migrations/0007_audit_logs.sql
+ supabase/migrations/0008_signals_lifecycle_extension.sql
+ supabase/migrations/0009_watchlist_user_scoping.sql
+ supabase/migrations/0010_performance_indexes.sql
+ supabase/migrations/V2_PHASE2_APPLY_ALL.sql
+ download/backups/phase2_2026-12-28/  (local only, gitignored)
~ .gitignore  (+download/backups/)
+ download/MarketPlus_V2_Phase2_DB_Architecture_2026-12-28.md  (همین گزارش)
```

## ۷) تغییرات دیتابیس (تا وقتی شما SQL را اجرا نکنید: صفر)

پس از اجرای `V2_PHASE2_APPLY_ALL.sql`: ۶ جدول جدید + ۱۱ ستون جدید signals + ۷ ایندکس + ۳ تابع + ۲ تریگر + RLS کامل — بدون دست زدن به یک رکورد موجود.

## ۸) مسائل باقی‌مانده

1. اعمال مایگریشن نیازمند paste شما در SQL Editor است (یا ارسال Supabase access token با نقش owner تا خودم از Management API اعمال و تایید کنم).
2. اسکن ۱۵ دقیقه‌ای دستی: dispatch از UI موجود است (`/api/v1/scan/run` با گارد توزیع‌شده)؛ در فاز ۵ دکمه UI آن به scanner اضافه می‌شود.
3. بعد از اعمال، فاز ۳ (Supabase Auth: گوگل + ایمیل/رمز) شروع می‌شود که به این جداول وصل می‌شود.

---

## ۹) الحاقیه rev.2 — خطای اجرای اول و اصلاح (2026-12-28 ساعت ۱۱:۲۶)

در اولین اجرای SQL Editor خطای زیر رخ داد:
`ERROR: 42P01: relation "profiles" does not exist — LINE 219 (select 1 from profiles)`

**ریشه (دقیقاً تشخیص داده شد):** تابع `is_admin()` با `language sql` **قبل از** جدول `profiles` تعریف شده بود؛ PostgreSQL بدنه توابع SQL را در لحظه ساخت اعتبارسنجی می‌کند و جدول هنوز وجود نداشت.

**اصلاح در rev.2:**
1. جدول `profiles` به بالای فایل ۰۰۰۲ منتقل شد (قبل از توابع)
2. سیاست `profiles self update` که زیرکوئری بازگشتی روی همان جدول داشت (ریسک infinite recursion) حذف و به‌جای آن تریگر `guard_profile_role` اضافه شد — کاربر هرگز نمی‌تواند نقش خودش را به ADMIN ارتقا دهد؛ تغییر نقش فقط با نشست ADMIN یا بک‌اند service
3. ممیزی «همان کلاس خطا» روی کل ۱۰ فایل: فقط همین یک مورد بود؛ recursion سیاستی: صفر

**نتیجه تست rev.2:** ۱۹۴ دستور با پارسر PostgreSQL پاس؛ APPLY_ALL بازسازی و به `download/V2_PHASE2_APPLY_ALL.sql` کپی شد. اجرای ناموفق قبلی اثری روی دیتابیس گذاشته نیست (.rollback) و اجرای دوباره بی‌خطر است.
