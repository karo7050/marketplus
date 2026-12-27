# MarketPlus V3 — گزارش Stage 1 + Stage 2

تاریخ: 2026-12-27 | Baseline tag: `v2.1-v3-baseline` | آدرس عملیاتی: https://app.marketplus.workers.dev

---

## STAGE 1 — آدیت کامل (بازرسی واقعی کد، نه حدس)

### ۱. معماری موجود
- **داشبورد**: Next.js 15 App Router (5 صفحه: `/` , `/scanner` , `/signals` , `/news` , `/coin/[symbol]`) — همه client components که از 9 مسیر `/api/v1/*` داده می‌گیرند → لایه `src/lib/scanner-data.ts` (857 خط) → Supabase + زنجیره fallback قیمت (binance.vision → binance.com → bybit → coinbase → coingecko، کش 10 ثانیه در-isolate).
- **اسکنر**: پایتون در `download/crypto_scanner/` (نسخه‌ای که CI واقعاً اجرا می‌کند) — universe داینامیک از CoinGecko (cap ≥ $100M market cap، حداکثر 100 سکه)، ccxt با اولویت bybit→okx→gate→mexc→kucoin، تایم‌فریم‌های 1d/4h/1h/15m، امتیازدهی long_score/short_score با RSI-saturation penalty، Coinalyze برای OI/Funding/L-S/Liquidations + fallback Bybit، گزارش PDF/Excel/چارت به تلگرام.
- **اتوماسیون**: `crypto-scanner.yml` هر 4 ساعت، `hourly-monitor.yml` هر ساعت (watchlist_state.json به گیت برمی‌گردد)، `deploy-cloudflare.yml` روی push، `supabase-test.yml` دستی.
- **Watchlist**: فقط در `watchlist_state.json` (گیت) + تلگرام — داشبورد هیچ خوانشی از آن ندارد؛ جدول‌های `coins`, `ohlcv`, `performance`, `watchlist`, `scan_log` در Supabase مرده‌اند (نوشته/خوانده نمی‌شوند).

### ۲. امکانات سالم (تست‌شده)
ناوبری، Refresh ها، Run Scan (dispatch واقعی Actions)، جستجو، سورت، فیلتر LONG/SHORT، فیلترهای خبر، کلیک ردیف‌ها، ticker، System Monitor، health endpoint (سه چک سبز)، اسکن 4h (موفق در CI).

### ۳. امکانات خراب/مرده (تأیید کد-به-کد)
1. ستون و سورت ADX در Scanner: داده هرگز ذخیره نمی‌شد (ADX در پایتون محاسبه ولی دور ریخته می‌شد).
2. فیلتر «Strong vs BTC»: فیلد `vs_btc` وجود نداشت → تنزل به `change_24h>0` + حذف بی‌صداي ردیف‌های بدون داده.
3. فیلتر «High Volume»: فقط 30 ردیف اول enriched بودند.
4. تب History: همه status ها را نشان می‌داد (نه فقط تسویه‌شده).
5. بج «Live» هدر: استاتیک و فیک.
6. کارت خبر بدون لینک: ظاهر کلیک‌پذیر بدون عملکرد.
7. Performance همیشه صفر — **سیگنال‌ها هرگز settle نمی‌شدند** (root cause اصلی).
8. `/signals/active` بدون limit؛ limit ها بدون clamp.
9. خطاهای API در صفحات signals/coin بی‌صدا swallow می‌شدند و «خالی» جعل می‌کردند.
10. banner اسکن: آمار 100 ردیف آخر DB را به‌جای خروجی اسکن نشان می‌داد؛ `new_signals: 0` هاردکد.
11. زیرساخت مرده: Radix Toaster + use-toast، `lib/db.ts` (Prisma)، re-export های بلااستفاده.
12. فیلتر کیفیت RR≥2 در پایتون: **کد مرده** (قبل از تخصیص direction چک می‌شد).
13. RSI پیش‌فرض 50 وقتی داده نبود (ساخت داده).
14. `published_at` خبر = زمان ingestion (نه تاریخ واقعی مقاله).
15. **کلید Coinalyze هاردکد در کد**؛ **توکن تلگرام در دو فایل doc لو رفته**.
16. `POST /scan/run` بدون auth/rate-limit با CORS `*` (Stage 16).
17. WS کلاینت `/ws/market` هیچ سروری ندارد (همیشه fallback به polling).
18. race بین دو workflow که watchlist_state.json را commit می‌کنند.

### ۴. محدودیت‌های داده
- Bybit از GitHub Actions runners 403 می‌دهد (اسکنر با okx ادامه می‌دهد) — settlement هم اکنون همان زنجیره را دارد.
- binance.com از egress Workers مسدود است (451) → binance.vision اصلی است.
- Coinalyze: 40 req/min در برابر ~7 درخواست/سکه — ریسک 429 در اسکن کامل.
- 5 سکه از 32 (لیستینگ‌های جدید Bybit-only) از binance.vision قابل resolve نیستند → honest null.

---

## STAGE 2 — پیاده‌سازی و نتایج تست واقعی

### فایل‌های تغییر یافته
**دیتا/بک‌اند (TS)**: `src/lib/indicators.ts` (جدید — EMA/SMA/RSI/MACD/ADX/ATR/VWAP/Bollinger با null صادقانه)، `src/lib/scanner-data.ts` (enrichment یک-درخواستی همه ردیف‌ها + vs_btc واقعی + klines + شاخص‌های coinAnalysis + limit/clamp + performance آگاه از settlement)، `src/types/index.ts`، سه route (signals: `?status=`، active: limit 500، performance).
**UI**: بازنویسی کامل `scanner/page.tsx` (15 فیلتر چند-انتخابی + AND/OR + آستانه‌ها + پریست + pagination + column visibility)، `signals/page.tsx` (History واقعی + ErrorState)، `page.tsx` (banner صادقانه)، site-header (بج Live واقعی با poll هر 60s)، news-card، performance-panel؛ حذف مرده‌ها (use-toast، toaster، db.ts).
**پایتون**: `settle_signals.py` (جدید — موتور settlement با زنجیره صرافی fallback)، `scanner.py` (فیکس فیلتر RR + RSI صادقانه + metrics dict)، `supabase_client.py` (update_signal + insert با metrics + fallback 42703)، `database.py`/`news_agent.py` (pubDate واقعی + dedup cross-run)، `coinalyze_data.py` (حذف کلید هاردکد)، `run_scanner.py` (scan_log)، `run_hourly_monitor.py` (اجرای settlement)، `.github/workflows/hourly-monitor.yml` (پاس env های Supabase)، docs (پاک‌سازی توکن).

### نتایج تست واقعی (پروداکشن، نه فقط build)
| تست | نتیجه |
|---|---|
| lint (`bun run lint`) | exit 0 |
| tsc در فایل‌های تغییر یافته | 0 خطا |
| تست پایتون settlement (41 تست واحد + round-trip واقعی Supabase) | 41/41 پاس، TESTV3 پاک‌سازی شد |
| smoke دیتا-لایه | coins 32 ردیف، 27–30/32 enriched، vs_btc واقعی؛ BTC: ADX(4h)=40.98، ATR=775.7، MACD، VWAP=49368، BB کامل |
| Deploy به Workers | run 08:33:25 — success |
| صفحات (5) روی app.marketplus.workers.dev | همه 200 |
| Settlement در Actions | متصل به OKX؛ WIN/LOSS واقعی نوشته شد |
| `/api/v1/performance` بعد از settlement | **39 تسویه‌شده (17W/22L)، win_rate 43.6%، PF 1.08، avg_win +2.23%، avg_loss −1.60%** |

### محدودیت‌ها / اقلام باز
1. **Migration SQL باید توسط شما اجرا شود** (دسترسی DDL از اینجا ممکن نیست): فایل `supabase/migrations/20261227000000_stage2_metrics.sql` → در https://supabase.com/dashboard/project/awkcnbqpfgelgadevgcn/sql/new اجرا کنید. تا قبل از اجرا: فیلترهای RVOL/OI/Volatility/Breakout badge صفر می‌بینند و کد با fallback امن کار می‌کند؛ بعد از اجرا + اولین اسکن، آن ستون‌ها زنده می‌شوند.
2. `max_drawdown` این batch سفارشی نیست (همه در یک ثانیه settle شدند → ترتیب زمانی ندارند)؛ از اسکن‌های بعدی معنادار می‌شود.
3. Rate-limit و auth روی `/scan/run` → Stage 16.
4. توکن تلگرام لو رفته در git history می‌ماند — **چرخش (rotate) توکن از BotFather توصیه می‌شود**.
5. تأخیر cron ساعتی گیت‌هاب → در Stage 11 حل می‌شود.
6. OpenMarket.xyz طبق دستور integrate نشد؛ هیچ API پولی اضافه نشد.

### Rollback
`git checkout v2.1-v3-baseline` + redeploy (کل تغییرات در commit های `c6ea724..92e55f9` جدا هستند).
