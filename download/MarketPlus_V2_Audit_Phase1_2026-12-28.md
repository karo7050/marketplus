# MarketPlus V2 — گزارش ممیزی کامل پروژه (فاز ۱)

تاریخ: 2026-12-28 | آدرس عملیاتی: https://app.marketplus.workers.dev | برنچ: `main` | آخرین کامیت: `a6de234`

> طبق دستور Master Prompt: «از ممیزی کامل شروع کن؛ تا ارائه گزارش ممیزی و برنامه اجرا، هیچ تغییر مخرب و مایگریشن نهایی دیتابیس انجام نشود.» این گزارش دقیقاً همان سند است — هیچ تغییر destructive در این فاز انجام نشده است.

---

## ۱) خلاصه اجرایی

پلتفرم MarketPlus در وضعیت فعلی یک **سیستم تک‌کاربره، عمومی و بدون احراز هویت** است که هسته‌های سخت آن (موتور داده، اسکنر، سیگنال، تسویه، خبر، تلگرام، دیپلوی خودکار) **واقعی، زنده و سالم** هستند و طبق ممیزی مستقل ۴۸ ساعته، **ورود/خروج سیگنال‌ها ۱۰۰٪ قابل حسابرسی و صحیح** است. اما نسبت به Master Prompt V2، سه لایه اصلی **غایب** هستند:

1. **احراز هویت و چندکاربری** (Supabase Auth + RLS + نقش‌ها) — هیچ اثری از auth وجود ندارد
2. **داده‌های اختصاصی کاربر در دیتابیس** (ژورنال روی localStorage است، ترسیم‌ها روی localStorage است، تاریخچه AI و تنظیمات تلگرام جدول ندارند)
3. **متری/dashboard کلان‌داده** (BTC Dominance، Fear & Greed، حجم کل بازار — هیچ‌کدام در داشبورد نیست)

هیچ فیچر فعالی حذف یا خراب نشده؛ ممیزی «افزودنی» است نه «بازنویسی».

---

## ۲) موجودی کامل زیرساخت (آنچه امروز وجود دارد)

### ۲.۱) اجرا و استقرار
| جزء | وضعیت |
|---|---|
| Next.js 15 (App Router) روی Cloudflare Workers | ✅ سالم |
| Health پروداکشن (همین لحظه) | ✅ سه‌سبز: supabase connected (973ms)، prices bybit (BTC ≈ 48٬047)، github configured |
| GitHub Actions ×4 | `crypto-scanner` (cron هر ۴ ساعت + dispatch)، `hourly-monitor` (ساعتی: تسویه + پایش وتچلیست + خبر)، `deploy-cloudflare` (روی push به main)، `supabase-test` |
| آخرین اسکن | `scan-20261228T071240Z` — ۹۶ کوین، ۴ لانگ/۵ شورت، OK، بدون هم‌پوشانی (گارد هم‌زمانی فعال) |
| Secrets | هر سه workflow از GitHub Secrets می‌خوانند؛ **کلید سرویس Supabase در هیچ فایل tracked وجود ندارد** (تأیید با git grep)؛ `.env` هم tracked نیست |

### ۲.۲) دیتابیس Supabase — ۸ جدول موجود
| جدول | ردیف‌ها | ارزیابی |
|---|---|---|
| `coins` | ۹۸ | ✅ زنده — کل universe اسکن با market_cap واقعی |
| `derivatives` | ۱۷۵ | ✅ OI/funding/long-short/liquidations/buy-sell volume |
| `news` | ۸۰۶ | ✅ با `title_fa` (۹۸۲ رکورد تاریخی ترجمه‌شده) |
| `signals` | ۲۰۱ | ✅ ۲۳ ستون کامل (entry/sl/tp1-3/rr/confidence/scores/rsi/reasons/brain/status/result/return/settled_at) |
| `scan_log` | ۷ | ✅ گارد هم‌زمانی روی همین جدول |
| `watchlist` | ۰ | ✅ زنده از طریق API (الان خالی چون آیتم تست حذف شده) |
| `ohlcv` | **۰** | ⚠️ خالی — کندل‌ها همیشه زنده از زنجیره صرافی‌ها گرفته می‌شوند (bybit→okx→gate→mexc→kucoin) |
| `performance` | **۰** | ⚠️ خالی — آمار performance endpoint همان‌جا از signals محاسبه می‌شود؛ جدول مصرف نمی‌شود |

**جداول غایب نسبت به Master Prompt:** `profiles`/نقش‌ها، `trading_journal`، `chart_drawings`، `ai_history`، `telegram_settings`، `audit_logs` — و هیچ RLS (بدون auth اصلاً بی‌معناست).

### ۲.۳) API بک‌اند — ۱۲ مسیر فعال
`/api/v1/health` · `market/overview` · `market/coins` · `market/klines` (اعتبارسنجی سخت symbol/interval/limit) · `coins/[symbol]/analysis` · `news` · `signals` + `signals/active` · `performance` · `watchlist` (rate-limit) · `scan/run` (rate-limit + گارد توزیع‌شده ضد dispatch تکراری) · `agents/status`
همه با CORS هوشمند، هدرهای امنیتی (CSP/XFO/nosniff/...) و وضعیت خطای صادقانه.

### ۲.۴) صفحات فرانت‌اند — ۸ صفحه
`/` داشبورد · `/scanner` · `/signals` · `/coin/[symbol]` (کندل+حجم+v5، H-Line، Trend، SMC Panel، Derivatives Panel) · `/news` (EN|فارسی) · `/watchlist` (Supabase) · `/journal` (localStorage) · `/agents` (کنسول سه ایجنت واقعی)
+ سرچ گلوبال هدر با میان‌بر `/`، سوییچ زبان خبر، تم تیره، ریسپانسیو.

### ۲.۵) موتور اسکنر (پایتونی — ۳۷ ماژول)
- **داده:** زنجیره fallback ۵ صرافی، پیش‌فیلتر مارکت‌کپ ≥$100M، ددوپ ۹۰ دقیقه، گارد هم‌زمانی
- **تایم‌فریم‌ها:** `1d, 4h, 1h, 15m` — **۱W و 5M موجود نیست** (Master Prompt هر دو را می‌خواهد)
- **اندیکاتورها (pandas-ta):** EMA 21/50/200، RSI، MACD، ADX، ATR، MFI، Bollinger، Stoch، OBV، CMF + volume_ratio — **VWAP و EMA100 صریح نیست**؛ DMI ضمنی در ADX
- **ساختار بازار:** SMC Analyzer، liquidity sweeps، OI/Funding، volume flow، multi-TF
- **سیگنال:** EntryExitCalculator (entry/sl/tp1-3/rr)، brain reasoning، confidence
- **تسویه:** `settle_signals.py` — پیاده‌روی کندل واقعی، WIN/LOSS، ۱۲/۱۲ همگرایی با ممیزی مستقل
- **BTC:** `btc_benchmark.py` امتیاز تأیید BTC به سیگنال می‌دهد — اما **طبقه‌بندی صریح رژیم بازار (Bullish/Bearish/Neutral/HighVol/No-Trade) و نمایش آن در UI وجود ندارد**

---

## ۳) ممیزی سیگنال‌ها — وضعیت و صحت (خلاصه گزارش‌های مستقل قبلی)

ممیزی مستقل ۴۸ ساعته (۱۵۲ سیگنال، گزارش `2026-12-28`) با پیاده‌روی روی کندل واقعی:
- **ورودها:** واقعی و صحیح (بدترین انحراف ±۱٫۸٪)
- **خروج‌ها/تسویه:** ۱۰۰٪ صحیح (۱۲/۱۲ همگرایی، صفر مغایرت)
- **وین‌ریت:** ۳۶٫۸٪ (لانگ ۳۰٫۲٪ / شورت ۴۴٫۴٪)، payoff ۱٫۲۵
- **وضعیت زنده الان (کل دیتابیس):** ۲۰۱ سیگنال → ۱۶۲ SETTLED (۶۵ WIN / ۹۷ LOSS = وین‌ریت ۴۰٫۱٪) + ۳۹ ACTIVE
- **یافته‌های کیفی:** TP2/TP3 صفر برخورد، confidence فاقد قدرت پیش‌بینی، ۸۵٪ باخت‌ها قبل از استاپ در سود بودند → توصیه‌های «خروج پله‌ای» و «سقف ۳ سیگنال/۲۴h هر کوین» معلق است و در فاز Scanner/Signals (فاز ۵) اعمال می‌شود
- Counter های صفر performance قبلاً ریشه‌یابی و فیکس شده؛ داده performance فقط از سیگنال‌های SETTLED محاسبه می‌شود ✅

---

## ۴) ممیزی امنیت — وضعیت فعلی

| لایه | وضعیت |
|---|---|
| کلیدهای مخفی | ✅ سرویس‌کی در گیت نیست؛ workflows از Secrets می‌خوانند؛ frontend فقط endpoint خودش را صدا می‌زند |
| هدرهای امنیتی | ✅ CSP بدون any external script، XFO DENY، nosniff، Referrer-Policy، Permissions-Policy |
| Rate limiting | ✅ نوشتن‌ها محدود (watchlist ۱۰/min، scan dispatch ۱/۳min) + **گارد توزیع‌شده GitHub API** |
| اعتبارسنجی ورودی | ✅ klines (regex symbol، clamp limit)، watchlist و journal (clamp طول/مقادیر) |
| **RLS** | ❌ غایب — به auth وابسته است |
| **احراز هویت** | ❌ غایب — کل سایت عمومی و single-tenant است |
| **Audit log** | ❌ غایب |
| نکته باقی‌مانده | endpoint های عمومی read از سرویس‌کی Worker-side استفاده می‌کنند — با آمدن auth و RLS باید به anon key + policy ها مهاجرت کنند |

---

## ۵) تحلیل شکاف (Gap Analysis) — بخش به بخش Master Prompt V2

وضعیت‌ها: ✅ موجود / 🟡 جزئی (هسته هست، ارتقا لازم) / ❌ غایب

| § | الزام Master Prompt | وضعیت | شکاف مشخص |
|---|---|---|---|
| 2 | Dashboard کلان | 🟡 | قیمت BTC/ETH، حجم، سیگنال‌های اخیر، timestamps و source-status هست؛ **BTC Dominance، Fear & Greed، OI/Liquidation کل بازار، Sentiment تجمیعی نیست** — هر دو منبع اول رایگان و بدون کلید (CoinGecko /global، alternative.me) |
| 3 | Market Data Engine | 🟡 | زنجیره ۵ صرافی + کش ۶۰s + fallback + ضد-تکرار هست؛ **WebSocket، مانیتور سلامت منابع، ارزیابی رسمی API های لیست‌شده (Bitunix/CoinGlass/Velo/...) نیست** — چند منبع لیست‌شده کلیدی/پولی هستند و طبق قانون «رایگان اولویت» جایگزین رایگان انتخاب می‌شود |
| 4 | تحلیل BTC قبل از آلت‌کوین | 🟡 | BTC benchmark و تأیید BTC در اسکور هست؛ **رژیم بازار صریح (۵ حالت) + نمایش در UI + ورودی اجباری اسکور نیست** |
| 5 | اسکنر پیشرفته | 🟡 | ~۹۸ کوین (قابل config تا ۱۵۰)، ۴ تایم‌فریم، اکثر اندیکاتورها، SMC، فیوچرز، حجم، BTC-RS هست؛ **1W و 5M، VWAP صریح، EMA100، دسته‌بندی VALID/WATCHLIST/NEAR/NO به‌صورت صریح و قابل‌فیلتر نیست** |
| 6 | چارت حرفه‌ای | 🟡 | کندل+حجم+کراس‌هیر+H-Line+Trend با مختصات قیمت/زمان و ذخیره per timeframe هست؛ **Rays، Fibonacci، Channel، Rectangle، Position tool، Text، Measure، Undo/Redo، Lock/Hide، ذخیره Supabase per-user، دیده‌شدن رسم HTF روی LTF نیست** |
| 7 | نمای ۴-چارت MTF | ❌ | وجود ندارد (اسکنر multi-TF دارد ولی UI چهارچارت هم‌زمان نیست) |
| 8 | Watchlist | 🟡 | افزودن/حذف/جهت/Entry/Stop/قیمت زنده + Supabase sync هست؛ **لیست‌های سفارشی، ستون‌های 1W/1D با مینی‌چارت، هشدارها (شکست/حجم/OI/funding/near-entry)، سفارشی‌سازی ستون نیست** |
| 9 | مدیریت سیگنال | 🟡 | فیلتر LONG/SHORT، تاریخچه، جزئیات، آمار (win-rate/avg) هست؛ **وضعیت‌های کامل WATCH→NEAR→ENTERED→TP1/2/3→STOP/INVALID/EXPIRED، ردیابی پله‌ای TP، Profit Factor/Average R نیست** — این همان نتیجه «TP2/TP3 مرده» ممیزی ۴۸h است |
| 10 | کنسول ایجنت‌ها | 🟡 | سه ایجنت با داده واقعی (Actions + scan_log + watchlist_state + news) هست؛ **Next Run، API Errors، تفکیک Execution/Data/Analysis quality، لاگ‌زنده نیست** — «اسکن هر ۱۵ دقیقه» Master Prompt با cron فعلیِ ۴ ساعت فرق دارد (تصمیم کاربر لازم: هزینه rate-limit) |
| 11 | دستیار AI سکه‌محور | ❌ | هسته LLM در اسکنر هست (brain) ولی **UI پرسش‌وپاسخ سکه‌محور با شواهد واقعی اسکنر و تاریخچه ذخیره‌شده وجود ندارد** |
| 12 | خبر و بنیادی | 🟡 | ingest، dedup، sentiment/direction/impact، ترجمه فارسی، قدیم/جدید هست؛ **دسته‌های ماکرو/فدرال‌رزرو/ETF/تنظیم‌رتبه‌بندی و امتیاز اهمیت نیست** |
| 13 | ژورنال معاملاتی | 🟡 | فرم پایه + P&L خودکار + JSON import/export هست؛ **Supabase per-user، TP/SL، پارشال کلوز، fees/funding، strategy، Expectancy، MaxDD، Equity Curve نیست** |
| 14 | تلگرام | 🟡 | بات + آلرت + Mini App هست؛ **لینک هویت تلگرام به کاربر تأییدشده، مدیریت وتچلیست/ژورنال از تلگرام، گزارش ۰۹:۰۰ تهران نیست** |
| 15 | Auth چندکاربره | ❌ | هیچ — Google OAuth + Email/Password + نقش‌ها + RLS همه باید ساخته شوند |
| 16 | دیتابیس و امنیت | 🟡 | بهداشت secrets و هدرها خوب؛ **RLS، FK، ایندکس‌ها، مایگریشن نسخه‌دار، بکاپ، rate limit سمت DB نیست** |
| 17 | پنل ادمین | ❌ | هیچ |
| 18 | UI/UX | ✅ | هویت فعلی حفظ شده؛ فقط آیتم‌های ناوبری جدید (AI، Settings، Admin) اضافه می‌شود |
| 19 | Performance | 🟡 | کش درون-پروسس + داده مشترک هست؛ **کش توزیع‌شده، pagination، lazy loading سنگین نیست** |
| 20 | مایگریشن و تست | 🟡 | تست‌های workflow و مرورگر واقعی داریم؛ **پشتیبان‌گیری دیتابیس و تست دو-کاربره بعد از auth باید اضافه شود** |

---

## ۶) برنامه اجرا (۱۴ فاز Master Prompt — تطبیق‌یافته با واقعیت مخزن)

قانون طلایی: **هیچ فیچر سالم حذف نمی‌شود؛ مایگریشن‌ها reversible هستند؛ قبل از هر مایگریشن، بکاپ (dump جدول‌ها به فایل) گرفته می‌شود.**

| فاز | محتوا | تغییرات کلیدی |
|---|---|---|
| ۱ | ممیزی کامل | ✅ همین گزارش |
| ۲ | معماری و دیتابیس | مایگریشن‌های نسخه‌دار در `supabase/migrations/`: ساخت `profiles`، `trading_journal`، `chart_drawings`، `ai_history`، `telegram_settings`، `audit_logs` + ستون‌های وضعیت جدید signals + بکاپ اولیه. **بدون حذف داده** |
| ۳ | Auth و امنیت | Supabase Auth (Google + Email/Password، verify/recovery/session)، middleware، RLS روی همه جداول کاربر-دار، نقش ADMIN/USER، مهاجرت endpoint های نوشتن به توکن کاربر |
| ۴ | موتور داده | Dominance + Fear&Greed + حجم کل بازار (منابع رایگان بدون کلید)، مانیتور سلامت منابع، ارزیابی API های لیست‌شده با اولویت رایگان، WebSocket جایی که رایگان هست (Bybit WS) |
| ۵ | اسکنر و سیگنال | افزودن 1W و 5M، VWAP/EMA100 صریح، رژیم BTC صریح (۵ حالت) در اسکور و UI، وضعیت‌های کامل سیگنال، ردیابی TP1/2/3، خروج پله‌ای، سقف سیگنال/کوین، ثبت صرافی منبع، دسته‌بندی VALID/WATCHLIST/NEAR/NO |
| ۶ | Watchlist | ستون‌های 1W/1D مینی‌چارت، لیست‌های سفارشی، هشدارها، سفارشی‌سازی ستون |
| ۷ | چارت پیشرفته | کیت کامل ابزار ترسیم + ذخیره Supabase per-user + overlay رسم HTF روی LTF + Undo/Redo |
| ۸ | ژورنال | مایگریشن localStorage→Supabase با import خودکار داده‌های موجود (هیچ داده‌ای نمی‌میرد)، فیلدهای کامل، آمار حرفه‌ای |
| ۹ | ایجنت‌ها | کنسول غنی‌تر (Next Run، API errors، کیفیت داده/تحلیل)، گزارش روزانه ۰۹:۰۰ تهران |
| ۱۰ | دستیار AI | سکه انتخابی + ۹ پرسش استاندارد + پاسخ ۷-بخشی با شواهد واقعی اسکنر + تاریخچه per-user |
| ۱۱ | خبر و تلگرام | دسته‌های ماکرو/ETF/تنظیم‌گری، اهمیت، اتصال تلگرام هر کاربر، همه آلرت‌ها |
| ۱۲ | پنل ادمین | مدیریت کاربر/نقش/سلامت سیستم + audit logs، محافظت server-side |
| ۱۳ | تست چندکاربره | ۲ یوزر جدا، تلاش دسترسی بین-کاربری، ایزولاسیون داده |
| ۱۴ | دیپلوی نهایی | regression کامل + health |

**دو تصمیم نیاز ورودی شما دارد (بدون جواب، پیش‌فرض من):**
1. **اسکن هر ۱۵ دقیقه** (Master Prompt) در برابر cron فعلی هر ۴ ساعت؟ پیش‌فرض من: نگه‌داشتن ۴ ساعته برای اسکن کامل + تسویه/مانیتور سبک هر ساعت (کم‌هزینه‌تر و مطابق قانون رایگان) و افزودن dispatch دستی ۱۵ دقیقه‌ای از UI.
2. **حریم خصوصی:** Master Prompt می‌گوید «SHARED» برای داده عمومی و PRIVATE برای داده کاربر — پیش‌فرض من دقیقاً همین (داده بازار مشترک؛ ژورنال/وتچلیست/ترسیم/AI خصوصی با RLS).

---

## ۷) ریسک‌های شناخته‌شده قبل از شروع

1. **مهاجرت auth روی endpoint های موجود** — endpoint های نوشتن الان عمومی‌اند؛ بعد از auth باید ۴۰۱ بدهند. این یک تغییر رفتار آگاهانه است و در فاز ۳ با نگه‌داشتن حالت read عمومی انجام می‌شود.
2. **سهمیه رایگان Supabase** — RLS + چند جدول جدید در سهمیه free جا می‌شود؛ ohlcv پرحجم backfill نمی‌شود (زنجیره زنده کافی و رایگان است).
3. **Cron ۱۵ دقیقه در GitHub Actions** — اگر انتخاب شود، مصرف minutes بالا می‌رود؛ با dispatch دستی از UI جایگزین رایگان‌تر است.
4. **کلید سرویس فعلی Worker-side** — تا فاز ۳ باقی می‌ماند (در runtime Worker است، نه در bundle فرانت) و بعد از auth حذف/محدود می‌شود.
