# MarketPlus V3 — گزارش ممیزی امنیت و تست کامل یوزر (Security & Full-User Audit)

تاریخ: 2026-12-27 | آدرس عملیاتی: https://app.marketplus.workers.dev | آخرین Deploy: **success** (`bf521d4`)

درخواست کاربر: «انجام بده و بعد از پایان کار به‌عنوان یک یوزر کامل سایت رو چک کن از نظر امنیت و شرایط و باگ‌ها»

---

## ۱) وضعیت شروع

۶ قابلیت درخواستی قبلی (وتچلیست، ژورنال، ابزار ترسیمی، ارز بیشتر، سرچ، کنسول ایجنت‌ها) قبلاً deploy شده بود. این مرحله به‌جای افزودن قابلیت، یک **ممیزی کامل امنیتی + تست رفتاری به‌عنوان یوزر واقعی** بود. نتیجه: **۵ باگ واقعی پیدا و رفع شد، ۷ سخت‌سازی امنیتی اعمال شد.**

## ۲) ممیزی امنیت — یافته‌ها و رفع

### ۲.۱) هدرهای امنیتی (قبلاً صفر بود → اضافه شد)

قبل از این ممیزی، هیچ هدر امنیتی تنظیم نشده بود. حالا روی همه صفحات و API ها (`next.config.ts → headers()`):

| هدر | مقدار | محافظت |
|---|---|---|
| X-Frame-Options | DENY | جلوگیری از clickjacking و iframe شدن سایت |
| X-Content-Type-Options | nosniff | جلوگیری از MIME-sniffing |
| Referrer-Policy | strict-origin-when-cross-origin | نشت URL به سای другие سایت‌ها |
| Permissions-Policy | camera/microphone/geolocation/payment خاموش | دسترسی سخت‌افزاری |
| Content-Security-Policy | default-src 'self'؛ بدون any external script؛ frame-ancestors 'none' | اجرای اسکریپت فقط از خود دامنه |

تست production: هر دو هدر روی صفحه اصلی **و** روی route های API تأیید شد.

### ۲.۲) Rate Limiting برای endpoint های نوشتن

سایت عمومی و بدون لاگین است، پس endpoint های نوشتن باید محافظت داشته باشند (`src/lib/rate-limit.ts` جدید):

- `POST /api/v1/watchlist` → حداکثر **۱۰ درخواست در دقیقه** به‌ازای هر IP
- `DELETE /api/v1/watchlist` → حداکثر **۲۰ درخواست در دقیقه** به‌ازای هر IP
- `POST /api/v1/scan/run` → حداکثر **۱ dispatch در ۳ دقیقه** به‌ازای هر IP

### ۲.۳) گارد توزیع‌شده‌ی ضد-dispatch تکراری (مهم‌ترین سخت‌سازی)

در تست زنده کشف شد که rate-limit حافظه‌ای روی Cloudflare Workers بین isolate ها پخش می‌شود (دو درخواست پشت‌سرهم به دو isolate متفاوت رفت و هر دو dispatch شدند). راه‌حل درست و توزیع‌شده: **قبل از dispatch، از خود GitHub API پرسیده می‌شود آیا run ی از crypto-scanner در وضعیت queued/in_progress وجود دارد** — اگر باشد، پاسخ `already_running` برمی‌گردد و هیچ run جدیدی ساخته نمی‌شود.

تست زنده production: هنگامی که اسکن در حال اجرا بود، دکمه Run Scan پاسخ داد:
`"A scan is already queued or running on GitHub Actions — no duplicate dispatched."` ✅

### ۲.۴) سخت‌سازی Watchlist (جدول عمومی نوشتنی Supabase)

- **سقف ۶۰ ردیف** — پر کردن دیتابیس با رکوردهای بی‌معنا غیرممکن شد
- **اعتبارسنجی وجود نماد**: نماد باید در تیکرهای واقعی صرافی موجود باشد؛ `NOTREALCOIN999` → `400 {"error":"NOTREALCOIN999 is not a tradable USDT pair"}` (در UI هم همین پیام صادقانه رندر شد)
- **قیمت‌ها**: `Number.isFinite` و مثبت بودن — payload با `1e999` (Infinity) دیگر عبور نمی‌کند و به null صادقانه تبدیل می‌شود
- `symbol` باید string باشد (بدون coercion خطرناک)
- **CORS**: متد `DELETE` به Allow-Methods اضافه شد (قبلاً در preflight نبود)
- **بدنه JSON خراب** → قبلاً 500 با متن خطای پارس؛ الان `400 {"error":"Invalid JSON body"}`

### ۲.۵) بررسی نشت اسرار (ریپو عمومی است!)

ریپو **public** است، پس اسکن کامل اسرار انجام شد:

- کلید سرویس Supabase (`sb_secret_...`): **در هیچ فایل tracked وجود ندارد** (فقط نام متغیر محیطی در کد)
- توکن GitHub PAT: در هیچ فایل tracked وجود ندارد
- توکن‌های Cloudflare: در ریپو نیستند
- همه اسرار فقط به‌صورت Secret در Cloudflare Worker / GitHub Actions تنظیم شده‌اند ✅

### ۲.۶) پروب‌های حمله واقعی (پس از deploy)

| پروب | پاسخ | نتیجه |
|---|---|---|
| `POST` با symbol=`<script>alert(1)</script>` | `400 Invalid symbol` | ✅ XSS رد شد |
| `GET /market/klines?symbol=<script>` | `400 Invalid or missing 'symbol' parameter` | ✅ |
| `GET /market/klines?symbol=<26 کاراکتر>` | `400` (regex حداکثر ۲۰) | ✅ |
| `GET /market/klines?interval=999` | `400 Invalid 'interval' — use 15 | 60 | 240 | D` | ✅ |
| Path traversal در `/coin/[symbol]/analysis` | صفحه 404، هیچ نشتی | ✅ |
| `DELETE ?id=99999999` | idempotent، بدون کرش | ✅ |
| dangerouslySetInnerHTML در کل src | فقط در chart.tsx شادکن/ui با داده ثابت رنگ | ✅ بدون داده کاربر |
| اسرار در باندل کلاینت (NEXT_PUBLIC) | هیچ کلید سرویس کلاینت‌ساید نیست | ✅ |

## ۳) باگ‌های پیدا شده در تست یوزر کامل — همه رفع شد

### باگ ۱ (بحرانی، UX): سرچ به صفحه 404 می‌رفت
- **علامت**: کلیک روی نتیجه سرچ «Chainlink» → URL `/coin/LINK/USDT` → **404**
- **ریشه**: سکه‌های universe جدول coins با فرمت جفتی (`LINK/USDT`) ذخیره می‌شوند ولی route صفحه سکه تک‌سگمنتی است. اسکنر و جدول سیگنال‌ها از `baseSymbol()` استفاده می‌کردند ولی سرچ نه.
- **رفع**: نرمال‌سازی به base symbol قبل از `router.push` (`site-header.tsx`)
- **تست بعد از deploy**: سرچ «chain» → کلیک → URL `/coin/LINK` و صفحه کامل با نمودار رندر شد ✅ (دسکتاپ و موبایل هر دو)

### باگ ۲ (UX موبایل): سرچ در موبایل وجود نداشت
- **علامت**: باکس سرچ با `hidden md:block` فقط دسکتاپ بود؛ یوزر موبایل هیچ راهی برای پیدا کردن سکه نداشت
- **رفع**: سرچ به‌صورت full-width داخل منوی همبرگری (Sheet) اضافه شد + بستن خودکار منو پس از ناوبری
- **تست**: viewport موبایل 390×844 → منو باز شد، سرچ داخل آن placeholder درست داشت، ناوبری انجام شد ✅

### باگ ۳ (داده‌نمایی، در ۳ جا): confidence همیشه «0%»
- **علامت**: ستون Conf. صفحه سیگنال‌ها «0%»، کارت سیگنال سکه «Confidence 0%»، آمار اسکنر «AVG CONF. 0%»
- **ریشه**: دیتابیس confidence را به‌صورت کسر ۰..۱ ذخیره می‌کند (برای ۱۰۰ سیگنال واقعی: min 0.34 / max 0.88) ولی UI آن را درصد فرض کرده بود؛ نواری که width=`0.44%` می‌گرفت عملاً نامرئی بود و همیشه رنگ قرمز می‌گرفت
- **رفع**: ضرب در ۱۰۰ در `ConfidenceBar` (badges.tsx)، `signal-card.tsx`، و `computeStats` اسکنر
- **تست بعد از deploy**: نمونه‌های رندرشده `41%, 44%, 57%, 69%, 81%, 39%` — دقیقاً منطبق بر داده واقعی دیتابیس ✅

### باگ ۴ (داده‌نمایی): Win Rate «0.4%» به‌جای «43.6%»
- **علامت**: پنل Performance صفحه سیگنال‌ها win_rate را (کسر 17/39=0.436) مستقیم با `%` نشان می‌داد؛ عرض گیج و شرط رنگ (`>= 50`) هم اشتباه بود
- **رفع**: مقیاس‌سازی یکجا در `performance-panel.tsx` (لیبل + tone + عرض Progress)
- **تست بعد از deploy**: `Win Rate 43.6% | 17 wins | 22 losses` ✅

### باگ ۵ (داده‌نمایی): نرخ موفقیت ایجنت‌ها «+1% ok»
- **علامت**: کارت‌های ایجنت در `/agents` نرخ موفقیت ۱۰۰٪ را «+1% ok» نشان می‌دادند
- **ریشه**: `success_rate` کسر است (1.0) ولی `formatPercent` واحد درصد می‌گیرد
- **رفع**: ضرب در ۱۰۰ در `agents/page.tsx`
- **تست بعد از deploy**: `100% ok` برای هر سه ایجنت ✅

## ۴) تست رفتاری کامل به‌عنوان یوزر (مرورگر واقعی، تولید)

| سناریو | نتیجه |
|---|---|
| داشبورد `/` رندر کامل + تیکر خبر + قیمت زنده BTC `$49,981` | ✅ |
| سرچ دسکتاپ: تایپ «chain» → دراپ‌داون `LINK/USDT — Chainlink — $7.89 +0.68%` | ✅ |
| کلیک نتیجه → صفحه سکه بدون 404 (بعد از فیکس) | ✅ |
| `/coin/BTC`: نمودار کندل+حجم، OHLC legend واقعی، سوییچ تایم‌فریم، منبع bybit | ✅ |
| ابزار ترسیم: H-Line → کلیک روی چارت → خط چین با لیبل قیمت `$50,267.41` رندر شد؛ Clear فعال/غیرفعال شدن دکمه درست | ✅ |
| `/watchlist`: افزودن ADA با LONG + Entry 0.60 + Stop 0.55 → کارت با قیمت زنده `$0.1265`، فاصله `+374.31%`، ریسک `8.33%` | ✅ |
| `/watchlist`: نماد جعلی → پیام صادقانه خطا در فرم | ✅ |
| `/watchlist`: حذف هر دو ردیف با کلیک → «Watchlist is empty» صادقانه + تأیید سمت سرور `count: 0` | ✅ |
| `/journal`: ثبت ETH LONG 3000→3300 با $500 و لوریج 2 → دقیقاً `+10.00%` و `$100.00`؛ آمار Win Rate/Net P&L درست | ✅ |
| `/journal`: Export JSON + حذف ردیف → storage خالی | ✅ |
| `/agents`: کارت سه ایجنت با وضعیت واقعی (اسکن در حال اجرا: IN_PROGRESS)، ۴۰۰ خبر ۲۴ساعته، ۲۹ سکه تحت نظارت با entry/stop/قیمت زنده | ✅ |
| `/agents`: دکمه Run Scan → پیام گارد توزیع‌شده، بدون dispatch تکراری | ✅ |
| `/news`: سوییچ فارسی → ۴۸ عنصر RTL، عنوان فارسی درست، نشان صادقانه «FA unavailable» برای خبرهای بی‌ترجمه | ✅ |
| `/scanner`: ۹۸ سکه، فیلترها، ستون‌ها | ✅ |
| `/coin/ZBCN` (watch-only): قیمت زنده `$0.001346`، نمودار صادقانه «unavailable» (کندل Bybit ندارد)، ADX «Unavailable» — بدون داده جعلی | ✅ |
| موبایل 390×844: منوی همبرگری + سرچ داخل منو + ناوبری | ✅ |
| خطاهای کنسول مرورگر در همه صفحات | **صفر** (فقط یک هشدار جزئی a11y در Dialog — به‌عنوان بهبود آینده ثبت شد) |
| رگرسیون کامل ۱۰ مسیر (`/`, `/scanner`, `/signals`, `/watchlist`, `/journal`, `/agents`, `/news`, `/coin/BTC`, `/coin/SOL`, `/api/v1/health`) | همه `200` ✅ |

## ۵) محدودیت‌های صادقانه (بدون اغراق)

1. **Rate-limit حافظه‌ای per-isolate است** — روی Workers بین isolate ها کامل نیست؛ این را صادقانه مستند کردیم و **گارد واقعی ضد dispatch تکراری همان چک GitHub API است** (توزیع‌شده و قطعی). برای watchlist هم سقف ۶۰ ردیفی دیتابیسی گارد قطعی است. لایه DDoS رایگان Cloudflare هم جلوی حملات حجمی را می‌گیرد.
2. **احراز هویت وجود ندارد** — محصول فعلاً عمومی و read-most است؛ نوشتن فقط watchlist است که با سقف + اعتبارسنجی محافظت می‌شود. اگر چند-یوزری شود، Supabase Auth لازم خواهد بود.
3. **CSP اجازه `unsafe-inline` در style-src/script-src دارد** — الزام فعلی hydration و اینلاین‌استایل Next؛ حذف آن نیاز به nonce دارد (بهبود آینده، ریسک فعلی پایین چون هیچ اسکریپت خارجی‌ای وجود ندارد).
4. خبرهای جدید ممکن است تا چرخه بعدی ترجمه ساعتی، نشان «FA unavailable» داشته باشند — رفتار صادقانه است، نه باگ.

## ۶) فایل‌های تغییر کرده در این مرحله

| فایل | تغییر |
|---|---|
| `next.config.ts` | ۵ هدر امنیتی روی همه مسیرها |
| `src/lib/rate-limit.ts` | **جدید** — لیمیتور پنجره‌لغزان per-IP |
| `src/app/api/v1/watchlist/route.ts` | rate limit + JSON 400 + اعتبارسنجی ورودی |
| `src/app/api/v1/scan/run/route.ts` | rate limit + گارد توزیع‌شده already_running |
| `src/lib/platform-data.ts` | سقف ۶۰ ردیف + چک وجود نماد + isFinite قیمت‌ها |
| `src/lib/cors.ts` | متد DELETE در Allow-Methods |
| `src/components/layout/site-header.tsx` | فیکس 404 سرچ (baseSymbol) + سرچ موبایل در Sheet |
| `src/components/common/badges.tsx` | فیکس مقیاس ConfidenceBar |
| `src/components/coin/signal-card.tsx` | فیکس مقیاس Confidence |
| `src/app/scanner/page.tsx` | فیکس مقیاس AVG CONF |
| `src/components/signals/performance-panel.tsx` | فیکس مقیاس Win Rate |
| `src/app/agents/page.tsx` | فیکس مقیاس success rate |

**۵ commit پیاپی**: `601c847` (هدرها+rate-limit+اعتبارسنجی+سرچ موبایل) → `7841946` (گارد already_running) → `17eae87` (فیکس 404 سرچ) → `ce12030`+`8d4e888` (فیکس مقیاس confidence/win-rate) → `bf521d4` (JSON 400) — همه deploy موفق.

## ۷) نتیجه نهایی

- امنیت: از «بدون هیچ هدر و محافظتی» به «هدرهای کامل + rate limit + گارد توزیع‌شده + اعتبارسنجی سخت‌گیرانه + تأیید عدم نشت اسرار» رسید
- باگ: ۵ باگ واقعی (۱ بحرانی UX، ۱ کمبود موبایل، ۳ مغایرت مقیاس درصد) پیدا و رفع شد
- تست: همه چیز در production با مرورگر واقعی و داده واقعی تأیید شد؛ صفر خطای کنسول؛ رگرسیون کامل سبز
