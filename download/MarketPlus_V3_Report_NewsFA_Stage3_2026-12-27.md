# MarketPlus V3 — گزارش خبر فارسی + Stage 3

تاریخ: 2026-12-27 | آدرس عملیاتی: https://app.marketplus.workers.dev | Deploy: run 52122736398 (success)

---

## بخش ۱ — گزینه فارسی بخش خبر (درخواست مستقیم شما)

### ریشه مشکل (چرا فارسی وجود نداشت)
کد قبلی ترجمه را با CLI محلی `z-ai` انجام می‌داد که **فقط روی ماشین محلی موجود است**. در GitHub Actions این CLI وجود ندارد، پس هر ترجمه بی‌صدا شکست می‌خورد و ستون `title_fa` در Supabase برای **هر ۹۸۲ ردیف NULL** بود. ضمناً داشبورد اصلاً سوییچ انتخاب زبان نداشت — فقط اگر ترجمه موجود بود، یک خط کوچک فارسی زیر عنوان انگلیسی نمایش داده می‌شد.

### راه‌حل پیاده‌شده
**۱. موتور ترجمه رایگان و CI-safe** (`download/crypto_scanner/translator.py` — جدید):
- زنجیره: Google translate عمومی (gtx) → MyMemory → (فقط در محلی) GLM-4
- بدون هیچ کلید API — کاملاً با معماری «رایگان-اول» سازگار است
- اگر متن از قبل فارسی باشد ترجمه نمی‌کند؛ در صورت شکست هر دو سرویس `None` برمی‌گرداند (هرگز داده جعلی ذخیره نمی‌شود)
- کش درون-پردازشی + throttle برای جلوگیری از فشار روی سرویس‌ها

**۲. اتصال به زنجیره ingest** (`news_agent.py`): سقف ترجمه در هر اسکن از ۱۰ به ۲۵ خبر رسید (مترجم جدید ~۰٫۵ ثانیه/خبر است). اخبار بدون ترجمه همچنان با عنوان انگلیسی ذخیره می‌شوند.

**۳. بک‌فیل خبرهای موجود** (`backfill_news_fa.py` — جدید):
- همین امروز اجرا شد: **۹۸۲/۹۸۲ ردیف ترجمه شدند — ۰ شکست**
- به `run_hourly_monitor.py` وصل شد؛ هر ساعت حداکثر ۴۰ ردیف NULL باقی‌مانده را ترجمه می‌کند تا اگر ترجمه‌ای در اسکن شکست بخورد، در دور بعد جبران شود

**۴. رابط کاربری دوزبانه**:
- صفحه News: سوییچ **Language: EN | فارسی** کنار فیلترها
- حالت فارسی: عنوان فارسی به‌صورت اصلی با **dir=rtl** و انگلیسی زیر آن؛ اگر ترجمه نبود، برچسب صادقانه «FA unavailable»
- تیکر خبر داشبورد هم انتخاب زبان را رعایت می‌کند
- انتخاب در `localStorage` ذخیره می‌شود (با `useSyncExternalStore` — بدون hydration error)

### تست واقعی (پروداکشن، نه ادعا)
| تست | نتیجه |
|---|---|
| Backfill کامل Supabase | ۹۸۲/۹۸۲ ترجمه، ۰ شکست |
| کلیک دکمه «فارسی» در مرورگر واقعی | عناوین فارسی اصلی شدند + `dir=rtl` تأیید شد |
| ماندگاری انتخاب بعد از reload | `mp-news-lang=fa` باقی ماند |
| بازگشت به EN | عنوان انگلیسی اصلی شد |
| تیکر داشبورد در حالت FA | عناوین فارسی نمایش داده شد |
| سلامت backend | supabase connected / prices bybit / github configured — هر سه سبز |

---

## بخش ۲ — Stage 3: موتور نمودار تعاملی K-Line

### پیاده‌سازی
**API جدید** — `GET /api/v1/market/klines?symbol=BTC&interval=60|240|D|15&limit=…`:
- کندل‌های واقعی OHLCV از همان زنجیره معتبر پروژه: **Bybit → binance.vision** (سقف limit با clamp، اعتبارسنجی symbol/interval، در صورت نبود داده پاسخ صادقانه ۴۰۴ — هرگز کندل مصنوعی ساخته نمی‌شود)

**کامپوننت `CandleChart`** (`src/components/coin/candle-chart.tsx` — جدید) با کتابخانه TradingView Lightweight Charts v5.4:
- کندل‌استیک + هیستوگرام حجم (رنگ هم‌جهت با کندل)
- سوییچ تایم‌فریم: **15m / 1h / 4h / 1D** + دکمه Refresh مستقل
- لجند OHLC + حجم با موس (crosshair)؛ وقتی موس روی نمودار نیست، آخرین کندل واقعی
- دقت محور قیمت بر اساس magnitude سکه (BTC دو رقم، سکه‌های زیر دلار شش رقم)
- حالت‌های صادقانه: Skeleton هنگام لود، پیام «Chart data unavailable» با دکمه Retry در شکست، بدون هیچ داده دمو

**ادغام**: نمودار مستقل از API تحلیل روی صفحه `/coin/[symbol]` قرار گرفت — حتی اگر API تحلیل خطا بدهد، نمودار از زنجیره کندل زنده کار می‌کند.

### تست واقعی (مرورگر روی پروداکشن)
| تست | نتیجه |
|---|---|
| `/coin/BTC` — رندر نمودار | canvas فعال، لجند «O 49,593 …»، منبع **bybit** |
| سوییچ به 4h | داده جدید لود شد: O 50,014 / H 50,031 / L 49,283 / C 49,774 / Vol 1.6K |
| `/api/v1/market/klines?symbol=ETH&interval=D` | ۶۰ کندل واقعی از bybit |
| symbol نامعتبر | پاسخ صادقانه ۴۰۴ (بدون داده جعلی) |
| خطای کنسول مرورگر | صفر |
| Regression همه صفحات | / , /scanner , /signals , /news , /coin/BTC , /coin/SOL — همه 200 |
| lint + tsc | بدون خطا (فقط خطاهای قدیمی examples/ و skills/ نامرتبط) |

---

## فایل‌های تغییر یافته در این مرحله
| فایل | نوع | شرح |
|---|---|---|
| `download/crypto_scanner/translator.py` | جدید | موتور ترجمه رایگان CI-safe |
| `download/crypto_scanner/backfill_news_fa.py` | جدید | بک‌فیل ترجمه ردیف‌های موجود |
| `download/crypto_scanner/news_agent.py` | اصلاح | استفاده از مترجم جدید + سقف ۲۵ |
| `download/crypto_scanner/run_hourly_monitor.py` | اصلاح | بک‌فیل هر ساعت (بعد از settlement) |
| `src/hooks/use-news-language.ts` | جدید | هوک زبان مشترک با localStorage |
| `src/app/news/page.tsx` | اصلاح | سوییچ Language: EN \| فارسی |
| `src/components/news/news-card.tsx` | اصلاح | نمایش دوزبانه + RTL + برچصد صادقانه FA unavailable |
| `src/components/market/news-ticker.tsx` | اصلاح | تیکر رعایت انتخاب زبان |
| `src/app/api/v1/market/klines/route.ts` | جدید | API کندل واقعی |
| `src/components/coin/candle-chart.tsx` | جدید | نمودار تعاملی Lightweight Charts |
| `src/lib/api.ts` | اصلاح | متد `api.klines` |
| `src/app/coin/[symbol]/page.tsx` | اصلاح | قرارگیری نمودار در صفحه سکه |
| `package.json` / `bun.lock` | اصلاح | وابستگی lightweight-charts@5.4.0 |

## محدودیت‌های صادقانه
- کیفیت ترجمه ماشینی است (سرویس عمومی) — برای عناوین کوتاه خبری کیفیت خوبی دارد ولی «ترجمه حرفه‌ای انسانی» نیست.
- سکه‌های لیست‌شده فقط در صرافی‌های دیگر (نه Bybit/Binance) کندل ندارند → نمودار پیام «Chart data unavailable» می‌دهد (صادقانه، نه داده فیک).
- Backfill آینده در CI به زنجیره مترجم رایگان وابسته است؛ اگر Google gtx محدودسازی شود، MyMemory جایگزین می‌شود و در بدترین حالت خبرها انگلیسی می‌مانند (NULL صادقانه، برچسب FA unavailable).
- در GitHub Actions هیچ کلید LLM لازم نیست؛ GLM-4 فقط به‌عنوان آخرین fallback در محلی باقی است.

## گام بعدی (پیشنهاد)
Stage 4 — **BTC Intelligence Center**: پنل اختصاصی بیت‌کوین (dominance، funding، OI، L/S ratio، فاصله از ATH) به‌عنوان پایه «مقایسه همه آلتکوین‌ها با BTC» که Agent های V3 روی آن ساخته می‌شوند.
