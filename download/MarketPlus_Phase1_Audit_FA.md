# MarketPlus — گزارش حسابرسی فاز ۱ (Phase 1 Audit)
**تاریخ:** 2026-12-30 | **دامنه:** اسکنر، داشبورد، دیتابیس، دیتاسورس‌ها، تاریخچهٔ سیگنال‌ها
**وضعیت:** فقط خواندن — هیچ تغییری در کد/دیتابیس اعمال نشده است.

---

## ۱. معماری فعلی (چیزی که الان کار می‌کند)

### ۱-۱. خط تولید سیگنال (پروडاکشن)
GitHub Actions هر ۴ ساعت (`crypto-scanner.yml`) → `download/crypto_scanner/run_scanner.py`:

```
CoinGecko Top-500 (≥$100M mcap, ≤150 coin)
→ Pre-filter: حجم 24h ≥ $5M، ATR% ∈ [1..15]، عمق Order Book ≥ $100K، برچسب رژیم BTC
→ تحلیل هر سکه: کندل‌های 1d/4h/1h/15m + جفت BASE/BTC
   (MTF align → SMC → PriceAction → VolumeEntry → VolumeFlow → Coinalyze → Bybit fallback → BTC benchmark → OrderBook)
→ اسور خطی additively در scanner.scan_coin (داخل خود فایل — نه signal_engine.py!)
→ فیلتر RSI اشباع → تصمیم LONG/SHORT/WAIT → EntryExit (SL/TP) → گیت RR≥2
→ LLM Review (فقط می‌تواند به WAIT تنزل دهد) → Telegram (PDF/Excel/چارت)
→ درج در Supabase.signals + derivatives + scan_log + watchlist_state.json
```
- **Settlement** جدا در workflow ساعتی (`run_hourly_monitor.py` → `settle_signals.py`): لمس TP1=WIN، لمس SL=LOSS، >7 روز=EXPIRED، حداکثر 200 ردیف در هر اجرا.
- **نکتهٔ حیاتی:** موتور امتیازدهیِ واقعی، منطق inline داخل `scanner.py` است. فایل `signal_engine.py` و وزن‌های `config.SCORE_WEIGHTS` فقط توسط `main.py` قدیمی استفاده می‌شوند — **کد مرده در مسیر پروداکشن**.

### ۱-۲. ماشین «چند-ایجنتی» موجود (خارج از مسیر پروداکشن)
`agents/` (bullish, bearish, fundamental, risk_manager, market_scanner, backtester) + `core/` (decision_engine، debate_system، CentralBrain با GLM-4، MemoryLog) — دقیقاً هم‌ساختار با طراحی V2 موردنظر، **ولی فقط از `run_multi_agent.py` دستی قابل اجراست و هیچ workflow آن را صدا نمی‌زند؛ هیچ خروجی‌اش در DB یا داشبورد دیده نمی‌شود.** `memory_log.json` فقط ۸۷ تصمیم دارد که همگی ACTIVE مانده‌اند و هیچ‌وقت settle نمی‌شوند.

### ۱-۳. داشبورد (Next.js → Cloudflare Workers)
- همهٔ صفحات `/`، `/scanner`، `/signals`، `/watchlist`، `/journal`، `/coin/[symbol]`، `/news`، `/agents` **دیتای واقعی** دارند (بدون mock) — این یک نقطهٔ قوت است.
- `/agents` فقط وضعیت اجرای GitHub Actions (Scanner/Monitor/Deploy) را نشان می‌دهد؛ **هیچ UI برای اپینون اژنت‌ها، Chief Analyst، استراتژی‌ورژنینگ یا پرفورمنس تفکیک‌شده وجود ندارد.**
- Auth و RLS و جداسازی کاربر سالم است؛ صفحات با publishable key و Worker با service key کار می‌کند.

---

## ۲. پرفورمنس واقعی (از 215 سیگنال settled در دیتابیس زنده)

| متریک | مقدار | تفسیر |
|---|---|---|
| کل سیگنال‌ها | 247 (215 SETTLED، 32 ACTIVE) | همه در ۳۰ روز اخیر |
| **Win Rate کل** | **40.9%** (88W/127L) | زیر نقطهٔ سربه‌سر |
| میانگین سود WIN | +3.43% | TP1 ≈ 3.4% |
| میانگین زیان LOSS | −2.62% | SL ≈ 2.6% |
| **پرفورمنس خالص** | **−0.142% در هر سیگنال** | **سیستم net-negative** |
| **Profit Factor** | **0.91** | زیر 1.0 |
| **WR LONG** | **29.7%** (33W/78L) | بحرانی |
| WR SHORT | 52.9% (55W/49L) | قابل قبول |
| WR بر اساس confidence | 0.45–0.55 → 36.4% | 0.55–0.65 → 41% | 0.65+ → 49.1% | تقریباً غیرپیش‌بین (calibration ندارد) |
| WR بر اساس برچسب «ضعیف/متوسط» | ضعیف 48.4% — متوسط 0/3 | برچسب‌ها بی‌معنا |

**نتیجهٔ کمی:** با WR فعلی، حتی RR 1.31:1 واقعی کافی نیست؛ سیستم به‌طور میانگین در هر سیگنال ضرر می‌دهد. LONGها به‌طور خاص خراب‌اند (29.7%) — مطابق diagnosis «ورود LONG در رژیم نزولی BTC».

---

## ۳. چرا سیگنال‌ها ضعیف‌اند (رتبه‌بندی شده)

1. **HIGH — کف مطلق امتیاز ندارد.** گیت فعلی فقط `score_diff ≥ 5` است (`scanner.py:298`)؛ تفاوت 6 در برابر 0 هم سیگنال صادر می‌کند. Confidence هم `score/80+0.2` صرفاً تزئینی است و با نتیجه همبستگی ندارد.
2. **HIGH — رژیم BTC و BTC dominance عملاً بی‌اثرند.** `long_sensitivity/short_sensitivity` در `pre_filter.py` محاسبه می‌شوند ولی مصرف نمی‌شوند؛ dominance اصلاً fetch نمی‌شود؛ veto ریسک-آف وجود ندارد → نتایج LONG 29.7% دقیقاً همین را نشان می‌دهد.
3. **HIGH — SL خودکشی‌گر است.** از سه کاندید، **تنگ‌ترین** استاپ انتخاب می‌شود («محافظه‌کارانه» برچسب خورده ولی عملاً بیشترین احتمال stop-out را دارد) — در 57 از 74 باخت، قیمت قبل از استاپ MFE ≥1% دیده بود.
4. **HIGH — Entry هرگز verify نمی‌شود.** سیگنال breakout یک limit order فرضی است که fill آن چک نمی‌شود؛ settlement فقط TP/SL لمس را می‌بیند → 81/152 سیگنال entry خارج از کندل داشتند؛ خطای اجرای واقعی نامعلوم.
5. **HIGH — Entry Type وجود ندارد.** سه نوع EARLY/BREAKOUT/RETEST فقط به‌صورت متن فارسی در `entry_strategy`؛ قابل تفکیک، ذخیره، و ارزیابی نیستند.
6. **MED — TFC هدف (1W→5M) پیاده نشده.** فقط 1d/4h/1h/15m؛ نه 1W هست نه 5M؛ کندل 15m فقط برای قیمت ورود استفاده می‌شود و گیت تأیید ندارد.
7. **MED — داده‌های futures کم‌وزن یا symmetric اند.** funding/L-S حداکثر ±5 امتیاز؛ OI level به هر دو سمت اضافه می‌شود (خنثی)؛ CVD و predicted funding محاسبه ولی هرگز در اسور مصرف نمی‌شوند؛ `OIFundingAnalyzer.analyze` کد مرده است.
8. **MED — Order Book pressure فقط در موتور مرده‌ی signal_engine امتیاز دارد؛** در پروداکشن فقط برای مکان entry/SL مصرف می‌شود.
9. **MED — ترکیب صرافی‌ها بدون disambiguation.** fallback زنجیرهٔ bybit→okx→gate→mexc→kucoin قیمت کندل‌ها را از صرافی‌های کم‌نقدشوندگی می‌گیرد؛ symbol collision هم هست.
10. **LOW — LLM Reviewer یک rubber stamp است.** فقط خلاصهٔ ۱۰ فیلدی می‌بیند، fail-open است، و نمی‌تواند اضافه کند — نه فیلتر مؤثر است نه ارزش.
11. **LOW — watchdog/cooldown های in-memory در Actions بی‌اثرند** (هر run محیط جدید است) → dedup فقط با کوئری 90 دقیقه‌ای DB.

---

## ۴. حسابرسی دیتاسورس‌ها

| داده | منبع فعلی/پیشنهادی | وضعیت |
|---|---|---|
| کندل 1W / 5M | Binance/Bybit public REST | ✅ قابل افزودن (فعلاً fetch نمی‌شود) |
| RSI/ADX/SMA7/25/EMA25/50/100/Ichimoku/Fib | محاسبهٔ محلی pandas | ✅ (Ichimoku/Fib فعلاً نیست) |
| OI + تغییرات، Funding، predicted funding | Coinalyze (کلید موجود در secrets) | ✅ |
| Long/Short ratio | Coinalyze 1h | ✅ |
| Liquidations تجمیعی | Coinalyze | ✅ |
| **Liquidation Heatmap** | Coinglass=پولی | ❌ **در دسترس نیست** — صادقانه گزارش می‌شود؛ جایگزین: خوشه‌های liquidation تجمیعی Coinalyze + خوشه‌های order book |
| Delta/CVD | Coinalyze buy/sell vol → محاسبهٔ CVD تجمعی | ✅ قابل افزودن (فعلاً محاسبه ولی مصرف صفر) |
| Order Book | Binance/Bybit REST snapshot | ✅ (محدودیت: فقط لحظهٔ اسکن) |
| BTC Dominance / global | CoinGecko `/global` | ✅ در Actions (اسکنر الان CoinGecko را استفاده می‌کند) — ۱ کال در هر run |
| طلا/نقره/نفت (ماکرو) | yfinance (`GC=F`,`SI=F`,`CL=F`) یا Binance PAXG/XAUT | 🟡 yfinance باید در Actions تست شود؛ PAXG/XAUT همین حالا در universe هست |
| **محدودیت ساختاری مهم:** | Runner هر ۴ ساعت اسکن می‌کند؛ «تایمینگ 5M» بدون افزایش فرکانس بی‌معناست | ⚠️ پیشنهاد: cron اسکن را ساعتی کنیم (رایگان) + مانیتور ساعتی موجود |

**قانون دادهٔ غیرقابل‌جعل:** هر فیلد ناموجود/کهنه باید `null` + برچسب freshness (source, timestamp, TF) بگیرد؛ هیچ مقدار ساختگی در هیچ لایه تولید نمی‌شود.

---

## ۵. حسابرسی دیتابیس

**موجود:** 12 جدول — coins, ohlcv(خالی), signals, news(887), derivatives(226), performance(0), watchlist(0)، profiles, trading_journal, chart_drawings, ai_history, telegram_settings, audit_logs.

**مشکلات مشخص:**
1. **بوطان schema — ۹ ستون metric هرگز migrate نشدند:** `adx, atr, atr_pct, rvol, oi_change_pct, funding_rate, liquidity_usd, breakout_flag, market_regime` را اسکنر می‌نویسد ولی در DB نیستند → **هر درج سیگنال به fallback سقوط می‌کند و این متریک‌ها خاموش drop می‌شوند.** داشبورد TS دفاعی می‌خواند و همیشه null می‌بیند. (اولویت‌بالاترین fix ارزان)
2. **تعارض مایگریشن:** دو فایل با شمارهٔ 0005 (`0005_watchlist_user_scope.sql` با `ON DELETE SET NULL` در برابر `0009` با CASCADE) + `0005_watchlist_user_scope` داخل `V2_PHASE2_APPLY_ALL.sql` ادغام نشده.
3. **ستون‌های lifecycle جدول 0008 موجودند ولی هیچ‌چیز آنها را نمی‌نویسد:** `entered_at, tp1_at..tp3_at, stop_hit_at, mfe_pct, mae_pct, expires_at, exchange, invalidation_*` — یعنی ارزیابی واقعی entry/R-multiple فعلاً ناممکن است.
4. **جدول performance هیچ‌وقت پر نشده**؛ آمار همه‌جا از روی signals محاسبهٔ in-process است (select * از کل جدول).
5. **Backtesting از DB ممکن نیست:** `ohlcv` خالی است (0 ردیف) → evaluation باید کندل را از صرافی backfill کند.
6. **چهیزهای V2 که جدول ندارند:** `agent_runs` (تحلیل هر اژنت)، `chief_analyst_decisions`، `strategy_versions` (+ `signals.strategy_id/entry_type`)، `signal_events` (تاریخچهٔ ترنزیشن‌ها)، mirror ایِ MemoryLog، برچسب رژیم per-signal.
7. **Legacy quirk:** SQLite `settle_signal` قدیمی `status=result` می‌گذارد (status='WIN') — با lifecycle V2 ناسازگار؛ باید در همان مایگریشن cleanup شود.

---

## ۶. باگ‌ها و مسائل امنیتی یافت‌شده (بدون تغییر؛ برای تأیید شما)

| # | شدت | موضوع | محل |
|---|---|---|---|
| S1 | 🔴 | **کلید API Coinalyze هاردکد در کپی روت** `coinalyze_data.py:22` (کپی پروداکشن سالم است ولی تاریخچهٔ git آلوده است) → باید حذف + **rotation کلید** | root only |
| S2 | 🔴 | **حفرهٔ watchlist ناشناس:** `DELETE /api/v1/watchlist?id=N` بدون توکن، هر ردیفی را (حتی شخصیِ دیگران) حذف می‌کند؛ خواندن ناشناس همهٔ ردیف‌ها | `platform-data.ts:332,475` |
| S3 | 🟠 | CORS `*` روی همهٔ مسیرها حتی احتیاج‌دارهای auth | `cors.ts:7` |
| B1 | 🟠 | باگ واحد: confidence به‌صورت «+0.53%» نمایش داده می‌شود | `recent-signals.tsx:105` |
| B2 | 🟠 | باگ واحد: success rate «0.75%» به‌جای 75% | `system-monitor.tsx:181` |
| B3 | 🟡 | دو رپوی پیش‌فرض متفاوت (`karo7050/crypto-scanner` در برابر `marketplus`) | `scan/run/route.ts:74` / `platform-data.ts:9` |
| B4 | 🟡 | کد مرده: `GET /api` hello-world، Prisma/db.ts، WS path، مقایسهٔ دو کپی scanner (ریشه در برابر crypto_scanner) | متعدد |
| B5 | 🟡 | `performance()` هر بار select * از کل جدول signals | `scanner-data.ts:1433` |

---

## ۷. شکاف نسبت به استراتژی موردنظر شما (Gap Table)

| خواستهٔ استراتژی | وضعیت فعلی |
|---|---|
| MTF از 1W تا 5M | ❌ فقط 1d/4h/1h/15m؛ تراز وزن‌ها هم غلط (max ثابت با TFهای حذف‌شده) |
| سطح‌های HTF روی چارت LTF | ❌ (چارت drawing خودِ کاربر هست؛ سطح‌های سیستمی دیده نمی‌شوند) |
| SMA7/25, EMA25/50/100, Ichimoku, Fib | 🟡 EMA21/50/200 هست؛ SMA7/25 و EMA100 و Ichimoku و Fib نیست |
| EARLY / BREAKOUT / RETEST به‌عنوان سه نوع مستقل | ❌ فقط label متنی |
| OI/Delta/CVD/Funding/L-S در «بافتار» | 🟡 fetch می‌شوند؛ وزن‌ها ناچیز/متقارن؛ CVD مصرف صفر |
| Volume افزایشی، کندل قوی، RVOL | 🟡 RVOL محاسبه ولی drop در DB؛ در اسور ۱۰ امتیاز |
| BTC context + dominance + risk-on/off | ❌ dominance نیست؛ veto نیست؛ LONG 29.7% نتیجه‌اش |
| طلا/نقره/نفت | ❌ (فقط PAXG/XAUT به‌عنوان سکه) |
| ۶ اژنت تخصصی + Chief Analyst weighted | ❌ در پروداکشن؛ 🟡 ماشین LLM خارج از مسیر موجود |
| تصمیم‌های NO_TRADE/WAIT_FOR_* / ACCUMULATION | ❌ vocabulary فعلی فقط LONG/SHORT/WAIT |
| ذخیرهٔ تحلیل هر اژنت + قابل‌راستی‌آزمایی | ❌ |
| داشبورد اژنت‌ها + پنل Chief Analyst + workflow viz | ❌ (فقط وضعیت GitHub Actions) |
| Performance تفکیکی (entry-type/regime/TF/اژنت) + sample size | ❌ (فقط aggregate کلی) |
| Learning/lesson classification | ❌ |
| Strategy versioning + rollback + admin approval | ❌ |
| ACCUMULATION/NEAR_RANGE_* states در واچ‌لیست | ❌ (watchlist_state.json فقط WATCHING و امثالهم، خارج از SQL) |
| Telegram: invalidation/near-entry/accumulation alerts | 🟡 سیگنال اصلی هست؛ بقیهٔ alert typeها نیست |

---

## ۸. برنامهٔ پیشنهادی فازبندی (برای تأیید شما)

**قواعد طلایی:** بدون حذف داده؛ مایگریشن‌های additive و reversible؛ backup قبل از هر migration؛ baseline فعلی به‌عنوان Strategy v1 نگه داشته می‌شود و هر تغییرِ بعدی فقط با مقایسهٔ A/B و تأیید ادمین اعمال می‌شود؛ هیچ معاملهٔ خودکاری وجود نخواهد داشت.

| فاز | محتوا | تغییر DB |
|---|---|---|
| **P1 — همین گزارش** | حسابرسی کامل + baseline عددی | هیچ |
| **P0-fix (فوری، ارزان، غیرتهاجمی)** | مایگریشن `0011_signal_metrics.sql` (۹ ستون)، رفع S2/S3/B1-B3، حذف کلید هاردکد S1، نوشتن lifecycle ستون‌ها در settle (entered_at, tp*_at, mfe/mae, exchange)، رفع تعارض 0005b/0009 | `0011` additive فقط |
| **P2 — Strategy Rule Engine** | رسمی‌سازی استراتژی شما به‌صورت کانفیگ نسخه‌دار JSON (`strategy_versions`) + اتصال سیگنال‌ها به strategy_id + baseline v1 = پارامترهای فعلی | + `strategy_versions`, + `signals.strategy_id, entry_type, regime` |
| **P3 — ۶ اژنت تخصصی** | بازسازی موتور به ۶ ماژول با خروجی ساختاریافته (Evidence, bias, confidence, data_quality) + ذخیره در `agent_runs`؛ deterministic؛ LLM فقط توضیح‌دهندهٔ ثانویه | + `agent_runs` |
| **P4 — Chief Analyst** | تصمیم‌گیر weighted-evidence (نه شمارش رأی)، خروجی vocabulary کامل شما (VALID/EARLY/WATCHLIST/ACCUMULATION/NEAR_ENTRY/WAIT_*/NO_TRADE)، ثبت دلایل رد/قبول در `chief_analyst_decisions` | + `chief_analyst_decisions` |
| **P5 — داشبورد اژنت‌ها** | صفحهٔ Agent Intelligence: پروفایل هر اژنت، استاتوس، اپینون در برابر دادهٔ verified، پنل بازشدنی reasoning، پنل Chief Analyst، viz جریان DataEngine→Agents→Chief→Signals→Telegram، فیلترها | UI فقط |
| **P6 — Outcome & Learning** | job ارزیابی با MFE/MAE/R-multiple، تفکیک entry-type/regime/TF/اژنت با sample size، خطای classification (false breakout، early failure و…)، جدول lessons | + `signal_events`, + `agent_lessons` |
| **P7 — Watchlist & Accumulation** | states: ACCUMULATION / NEAR_RANGE_HIGH/LOW / BREAKOUT_WATCH / CONFIRMED_* / RETEST_WATCH؛ range duration، volume/OI در بازه؛ alert نزدیکی مرز | + ستون‌های watchlist_state |
| **P8 — Backtest & Paper Trading & Versioning** | backfill کندل از صرافی، backtest موتور rule-based با fee واقعی، paper trading، مقایسهٔ نسخه‌ها، گیت تأیید ادمین، بدون ادعای بهبود WR بدون out-of-sample | + `paper_trades` |

**تقریب تلاش:** P0 ≈ یک نشست؛ P2-P4 ≈ هستهٔ اصلی؛ P5 ≈ UI بزرگ؛ P6-P8 پس از جمع‌شدن نمونهٔ settled تازه.

---

## ۹. تصمیم‌های نیازمند تأیید شما قبل از شروع P0/P2

1. **مایگریشن 0011 (additive)** روی Supabase اجرا شود؟ (۹ ستون metric + index؛ بدون حذف داده)
2. **دفعات اسکن:** پیشنهاد از هر ۴ ساعت به **ساعتی** برود؟ (رایگان، کیفیت timing 15m/5M را واقعی می‌کند؛ هزینه: مصرف API CoinGecko/Coinalyze بالاتر)
3. **کلید Coinalyze rotate شود؟** (به‌خاطر نشت در تاریخچهٔ git)
4. تایید حذف/نگه‌داشتن کپی‌های روتِ `.py` (تک‌منبع‌سازی روی `download/crypto_scanner/`)
5. زبان UI جدید اژنت‌ها: **فارسی** یا انگلیسی؟ (UI فعلی انگلیسی، reasoning مدل فارسی می‌آید)

هیچ‌کدام از موارد بالا بدون پاسخ شما اعمال نمی‌شود.
