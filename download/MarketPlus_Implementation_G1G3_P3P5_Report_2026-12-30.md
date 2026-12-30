# MarketPlus — گزارش اجرای P1های گیت‌هاب + ایجنت‌ها (P3→P5)
**تاریخ:** 2026-12-30 · **مصوبه:** تأیید صریح مالک («به همین ترتیبی که گفتی شروع کن و اجرا کن») بعد از گزارش Phase 1
**کامیت‌ها:** `e4d3b83` (G1+G2+G3) · `a874820` (P3+P5) · `da4150d` (پاکسازی باندل منسوخ) — push شده به `karo7050/marketplus` و Deploy تایید شد.

---

## ۱. G2 — رفع look-ahead ساختار (shadow)

- **`download/crypto_scanner/causal_pivots.py`**: پیوت + BOS/CHoCH کاملاً علّی (پیوت فقط w کندل بعد از تکمیل پنجره راست «تأیید» می‌شود؛ رویداد در کندل شکست ثبت و هرگز تغییر نمی‌کند). مرجع طراحی rinng (MIT) طبق C.1 گزارش حسابرسی.
- **17 تست سبز** (`tests_causal.py`) شامل **prefix-stability ضد پسوند متخاصم** (crash بعد از k نباید برچسب‌های قبل k را عوض کند)، CHoCH، تساوی قیمت‌ها، determinism، honest-pending.
- **سیم‌کشی shadow در production:** `scanner.py` هر دو نسخه (قدیم smartmoneyconcepts + علّی) را محاسبه و فقط **ثبت** می‌کند: ستون جدید `signals.smc_shadow` (JSONB) + خلاصه نرخ واگرایی در `scan_log.notes`. **هیچ تغییری در امتیاز/تصمیم نیست** تا پایش ۲ هفته‌ای تمام شود.

## ۲. G1 — پایه داده تاریخی

- **`backfill_ohlcv.py`**: ccxt pagination، لایه‌بندی تایم‌فریم (1w کامل / 1d~3y / 4h~2y / 1h~1y / 15m~6m / 5m~90d فقط top-25)، افزایشی از max(timestamp)، upsert idempotent با `on_conflict=symbol,timeframe,timestamp`، ستون `source` (اثبات منشأ).
- **تست زنده:** local dry-run (OKX) و **اجرای واقعی workflow روی Actions** — binance 451 شد → fallback به OKX طبق طراحی؛ 51 نماد از signals شناسایی شد؛ ZRO سه tf کامل؛ HYPE/NIGHT صادقانه «NO DATA» (روی OKX spot نیستند).
- **`oi_funding.py`**: لایه دوم ccxt unified (`fetch_funding_rate`/`fetch_open_interest` روی OKX-SWAP) بین Bybit و OKX-REST — **تست زنده:** funding 0.0035% و OI $1.63B از `okx-ccxt`.
- Workflow جدید: `backfill-ohlcv.yml` (dispatch + هفتگی incremental).

## ۳. G3 — گزارش پرفورمنس

- **`performance_report.py`**: WR/PF/payoff/expectancy/Sharpe&Sortino per-trade/MaxDD مرکب/streak + شکست بر اساس direction / entry_type / market_regime / ماه + صادقانه: EXPIRED فقط شمرده می‌شود، نمونه کوچک برچسب می‌خورد.
- **تطبیق دوگانه**: هر متریک با دو پیاده‌سازی مستقل (vectorized + loop) — اختلاف >1e-9 → CHECK FAIL. تست سنتتیک پاس.
- Workflow: `performance-report.yml` (dispatch + هفتگی دوشنبه). خروجی JSON+MD به artifact.

## ۴. P3 — پایپلاین شش ایجنت deterministic + Chief Analyst

- **`agents_v2/`** (specialists + chief_analyst + pipeline + settlement + base):
  - شش ایجنت: market_scanner (رژیم BTC + قدرت نسبی)، bullish، bearish، fundamental (mcap/turnover/funding/OI)، risk_manager (**حق وتو**: نوسان>12%، عمق<$25K، RR<1.5)، backtester (تاریخچه واقعی symbol+direction از signals، نمونه<5 = خنثی صادقانه).
  - **Chief Analyst**: تجمیع وزنی ثابت (side 0.40 / market 0.15 / risk 0.15 / history 0.15 / fundamental 0.10 / opposite 0.10) → enum هفت‌حالته `{EARLY, CONFIRMED_BREAKOUT, RETEST_ENTRY, WATCHLIST, ACCUMULATION, NO_TRADE, REVIEW}` + rating A–E + **پارسر deterministic با fallback صریح REVIEW (هرگز Hold خاموش)**.
  - **گیت اجباری رژیم BTC** (مشکل WR طولی 29.7%): LONG در strong_bearish/oversold_bounce و SHORT در strong_bullish/overbought_dump → حداکثر WATCHLIST.
  - **ACCUMULATION = برچسب**؛ کوین کم‌نوسان (ساختار خنثی + ATR<6%) هرگز حذف نمی‌شود (قانون مالک).
  - **Settlement**: PENDING → SETTLED پس از 3 روز با بازده خام + **alpha نسبت به BTC در همان پنجره** + memory_note قالب ثابت (الگوی حافظه TradingAgents).
- **29 تست سبز** (`tests_agents_v2.py`): determinism JSONB یکسان، گیت رژیم، وتو، ACCUMULATION، REVIEW، rating bands، ریاضی settlement.
- **اتصال**: `run_scanner.py` گام 8c (فقط full mode، `AGENTS_V2_ENABLED`، fail-open کامل، لینک signal_id) + `run_hourly_monitor.py` تسویه هر ساعت + رانر مستقل `run_agents_v2.py` (**تست زنده:** ETH LONG → WATCHLIST، rating D، score +23.6).
- **مهاجرت `0012_agent_runs.sql`**: جدول `agent_runs` (شواهد کامل هر ۶ ایجنت در JSONB + rationale Chief + امضای config) + نمای `chief_analyst_decisions` (security_invoker) + RLS خواندن عمومی.

## ۵. P5 — داشبورد Agent Intelligence

- API جدید `/api/v1/agents/runs` (+ تابع `fetchAgentIntelligence` در platform-data) — **تایید روی پروداکشن:** `{"available":false,"rows":[]}` (صادقانه تا اعمال 0012).
- صفحه `/agents`: بخش جدید با 4 کارت (تعداد، settled، میانگین alpha، actionable) + جدول کامل (زمان/نماد/جهت/تصمیم/rating/شواهد/رژیم/وضعیت/alpha) — UI انگلیسی، حالت‌های خالی صادقانه.
- `next build` پاس؛ TypeScript بدون خطای جدید.

## ۶. مهاجرت‌های در انتظار اقدام مالک (additive، هیچ ریسکی)

| فایل | محتوا | وضعیت |
|---|---|---|
| `0012_agent_runs.sql` | جدول agent_runs + view + RLS | ⏳ باید اعمال شود |
| `0013_shadow_and_provenance.sql` | `signals.smc_shadow` + `scan_log.notes` + `ohlcv.source` | ⏳ باید اعمال شود |

**دو راه:** (۱) SQL Editor پنل Supabase → paste هر دو فایل → Run (همه if-not-exists، دوبار امن)؛ یا (۲) secret جدید `SUPABASE_DB_URL` (Connection string → URI) در GitHub بسازید — workflow «Apply Supabase migrations» خودکار اعمال می‌کند (تست شد: بدون secret راهنما می‌دهد، با secret اجرا).

## ۷. ریسک‌ها و حدود (شفاف)

- **هیچ وعده‌ای درباره بهبود WR نیست** — rating فقط کیفیت شواهد است؛ اعتبارسنجی فقط با shadow ۲ هفته‌ای + backfill داده + بک‌تست بعدی.
- G2 عمداً shadow است: سوییچ نهایی scoring به نسخه علّی بعد از نرخ واگرایی ثبت‌شده در `scan_log.notes` انجام می‌شود.
- بک‌فیل فقط کندل‌های موجود صرافی انتخابی را ثبت می‌کند (HYPE/NIGHT روی OKX-spot نیستند) — پوشش کامل‌تر با binance وقتی IP اجازه دهد یا با بازار فیوچرز (تصمیم بعدی).
- Coinalyze همچنان معلق به دستور مالک؛ U1 (چرخش کلید) همچنان باز است.

## ۸. کارهای آزمایش‌شده روی پروداکشن

1. Push → Deploy Cloudflare **success** · Apply-migrations **success** (حالت راهنما) · Backfill dry-run **success** با fallback صرافی.
2. `/api/v1/agents/runs` زنده پاس می‌دهد.
3. اسکن ساعتی بعدی کد جدید (shadow + ثبت واگرایی) را می‌گیرد؛ اسکن کامل بعدی (هر 4h) agents_v2 را هم اجرا می‌کند.
