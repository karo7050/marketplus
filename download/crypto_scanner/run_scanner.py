"""
اجرای معماری جدید: اسکنر + مغز
Scanner + Brain Runner

جریان:
1. اسکنر تمام کوین‌ها را تحلیل می‌کند (Python - سریع)
2. مغز تصمیم‌های LONG/SHORT را بررسی می‌کند (LLM - هوشمند)
3. نتایج به تلگرام ارسال می‌شود
4. فرصت‌ها در watchlist ثبت می‌شوند
5. تصمیمات در memory ذخیره می‌شوند
"""
import sys, os, time, logging, uuid
from datetime import datetime, timezone

os.environ['TZ'] = 'Asia/Tehran'
try:
    time.tzset()
except AttributeError:
    pass

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import config
from data_fetcher import DataFetcher
from scanner import UnifiedScanner
from brain import ReviewBrain
from chart_generator import ChartGenerator
from core.data_models import Decision
from telegram_sender import TelegramSender
from events_calendar import EconomicEventsCalendar
from news_agent import NewsAgent
from database import Database

logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(levelname)s - %(message)s',
    handlers=[
        logging.StreamHandler(),
        logging.FileHandler(
            os.path.join(config.OUTPUT_DIR, f'scanner_{config.tehran_now().strftime("%Y%m%d")}.log'),
            encoding='utf-8'
        ),
    ]
)
logger = logging.getLogger(__name__)

# Signal dedup window: same symbol+direction re-signaled inside this window is
# NOT persisted again. Verified 2026-12-27: 67 of 172 signals in the last 48h
# were re-issued within 60 minutes of the same symbol+direction (some coins
# received 10+ clustered signals), which corrupts win-rate stats and overlaps
# real exposure. Fail-open: any dedup error never blocks a new signal.
DEDUP_WINDOW_MINUTES = 90

# Concurrent-run guard: an average full scan takes ~5-6 min and the workflow
# has a 10-min timeout. If another scan started inside this window and has not
# recorded finished_at yet, this run SKIPS instead of scanning in parallel.
# Verified 2026-12-28: two manual workflow_dispatch runs (2s apart) plus the
# scheduled cron overlapped on 2026-12-27 15:29-15:31 and inserted duplicate
# signals ~20s apart - the 90-min per-signal dedup cannot survive that race
# because both runs pass the check before either inserts.
CONCURRENT_RUN_GUARD_MINUTES = 10

# Hourly cadence (2026-12-30, approved by owner):
#   SCAN_MODE=light  -> hourly runs: reduced universe (watchlist + top liquid
#                       coins), NO Telegram, NO news, NO LLM review. Purpose:
#                       keep near-entry/structure tracking fresh between full
#                       scans without 4x-ing Coinalyze usage.
#   SCAN_MODE=full   -> every 4th hourly run (UTC hour % 4 == 0): the complete
#                       pipeline as before.
#   SEND_TELEGRAM=1  -> only full runs send Telegram (owner: alerts stay
#                       4-hourly). workflow_dispatch defaults to full+send.
SCAN_MODE = os.environ.get("SCAN_MODE", "full").strip().lower()  # full | light
SEND_TELEGRAM = os.environ.get("SEND_TELEGRAM", "1").strip() not in ("0", "false", "no")
# Light-mode universe: watchlist coins + this many most-liquid others.
LIGHT_TOP_VOLUME = 25


def _has_recent_signal(symbol: str, direction: str) -> bool:
    """True when the same symbol+direction was already signaled inside the
    dedup window (Supabase lookup). Fail-open: on any error returns False."""
    try:
        from datetime import datetime, timedelta, timezone
        from supabase_client import get_supabase_db
        sb = get_supabase_db()
        if not getattr(sb, "enabled", False):
            return False
        cutoff = (datetime.now(timezone.utc)
                  - timedelta(minutes=DEDUP_WINDOW_MINUTES)).isoformat()
        res = (
            sb._client.table("signals")
            .select("id")
            .eq("symbol", symbol)
            .eq("direction", direction)
            .gte("created_at", cutoff)
            .limit(1)
            .execute()
        )
        return bool(res.data)
    except Exception:
        return False


def _another_scan_in_flight() -> bool:
    """True when a scan_log row started inside the guard window has no
    finished_at yet (i.e. another scanner run is probably still running).
    Fail-open: on any Supabase error we proceed with the scan - a lost scan
    is worse than a rare duplicate."""
    try:
        from datetime import datetime, timedelta, timezone
        from supabase_client import get_supabase_db
        sb = get_supabase_db()
        if not getattr(sb, "enabled", False):
            return False
        cutoff = (datetime.now(timezone.utc)
                  - timedelta(minutes=CONCURRENT_RUN_GUARD_MINUTES)).isoformat()
        res = (
            sb._client.table("scan_log")
            .select("id,started_at,finished_at")
            .gte("started_at", cutoff)
            .order("started_at", desc=True)
            .limit(20)
            .execute()
        )
        for row in res.data or []:
            if not row.get("finished_at"):
                return True
        return False
    except Exception:
        return False


def _scanlog_start(run_id: str):
    """ثبت شروع اسکن در جدول scan_log (Supabase) - هرگز اسکن را نمی‌شکند"""
    try:
        from supabase_client import get_supabase_db
        sb = get_supabase_db()
        if sb.enabled:
            sb.start_scan(run_id)
            logger.info(f"scan_log started: {run_id}")
    except Exception as e:
        logger.warning(f"scan_log start failed (ignored): {e}")


def _scanlog_finish(run_id: str, total: int, longs: int, shorts: int, error: str = None,
                    notes: str = None):
    """ثبت پایان اسکن در جدول scan_log (Supabase) - هرگز اسکن را نمی‌شکند"""
    try:
        from supabase_client import get_supabase_db
        sb = get_supabase_db()
        if sb.enabled:
            sb.finish_scan(run_id, {'total': total, 'longs': longs, 'shorts': shorts},
                           error=error, notes=notes)
            logger.info(f"scan_log finished: {run_id} (total={total}, longs={longs}, shorts={shorts})")
    except Exception as e:
        logger.warning(f"scan_log finish failed (ignored): {e}")


def run():
    """نقطه ورود با ثبت scan_log - خطای لاگینگ هرگز اسکن را نمی‌شکند"""
    if _another_scan_in_flight():
        logger.warning(
            "concurrent-run guard: another scan started recently and has not "
            "finished - skipping this run to prevent duplicate signals"
        )
        return None
    run_id = f"scan-{datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')}-{uuid.uuid4().hex[:6]}"
    _scanlog_start(run_id)
    try:
        return _run_impl(run_id)
    except Exception as e:
        _scanlog_finish(run_id, 0, 0, 0, error=str(e)[:300])
        raise


def _run_impl(run_id: str):
    """اجرای کامل"""
    start = time.time()
    logger.info("=" * 60)
    logger.info(f"اسکنر + مغز - {config.tehran_now_str()}")
    logger.info("=" * 60)

    # 1. راه‌اندازی
    fetcher = DataFetcher()
    scanner = UnifiedScanner(fetcher)
    brain = ReviewBrain()
    tg = TelegramSender()

    # 2. دریافت کوین‌ها
    logger.info("گام 1: دریافت لیست کوین‌ها...")
    coins = fetcher.fetch_top_market_cap_coins()
    if not coins:
        logger.error("هیچ کوینی یافت نشد")
        _scanlog_finish(run_id, 0, 0, 0)
        return False
    logger.info(f"تعداد: {len(coins)} | mode={SCAN_MODE}")

    # 2a. LIGHT mode: reduce the universe to watchlist coins + the most
    # liquid others. Keeps hourly runs cheap (no Coinalyze sweep) while
    # near-entry/structure tracking stays fresh between full scans.
    if SCAN_MODE == "light":
        try:
            from core.watchlist_manager import WatchlistManager
            _wl_symbols = set()
            for _c in WatchlistManager().get_active_coins() or []:
                _s = (_c.get("symbol") or "").replace("/USDT", "").upper()
                if _s:
                    _wl_symbols.add(_s)
            _sorted = sorted(
                coins,
                key=lambda c: c.get("volume_24h") or 0,
                reverse=True,
            )
            _top = {_c.get("symbol", "").replace("/USDT", "").upper()
                    for _c in _sorted[:LIGHT_TOP_VOLUME]}
            _keep = _top | _wl_symbols | {"PAXG", "XAUT"}
            _reduced = [_c for _c in coins
                        if _c.get("symbol", "").replace("/USDT", "").upper() in _keep]
            if _reduced:
                coins = _reduced
            logger.info(
                f"LIGHT mode universe: {len(coins)} coins "
                f"(watchlist={len(_wl_symbols)}, top-volume={LIGHT_TOP_VOLUME})"
            )
        except Exception as _e:
            logger.warning(f"LIGHT universe reduction failed (full set used): {_e}")

    # 2b. نوشتن کل universe در جدول coins (پایه داشبورد: ارزهای بیشتر + سرچ)
    # هرگز اسکن را نمی‌شکند
    try:
        from supabase_client import get_supabase_db as get_supabase_client
        _sb = get_supabase_client()
        if _sb is not None:
            _saved = _sb.upsert_universe(coins)
            logger.info(f"universe sync به Supabase coins: {_saved}/{len(coins)}")
    except Exception as _e:
        logger.warning(f"universe sync failed (ignored): {_e}")

    # 3. اسکن
    logger.info("گام 2: اسکن بازار...")
    decisions = scanner.scan_market(coins)

    # G2-SHADOW: خلاصه پایش واگرایی ساختار قدیم(smartmoneyconcepts)/علّی —
    # فقط آمار برای scan_log.notes؛ هیچ اثری روی امتیاز یا تصمیم ندارد
    _sh_total, _sh_diffs = 0, 0
    for _d in decisions:
        try:
            _sd = (_d.data or {}).get('metrics', {}).get('smc_shadow')
            if _sd:
                _sh_total += 1
                if _sd.get('diff'):
                    _sh_diffs += 1
        except Exception:
            pass
    _sh_note = None
    if _sh_total:
        _sh_note = (f"smc_shadow: {_sh_diffs}/{_sh_total} divergent "
                    f"({_sh_diffs / _sh_total * 100:.0f}%) — causal_v0 vs live v1")
        logger.info(_sh_note)

    # 4. مغز بررسی می‌کند (full mode فقط — در حالت ساعتی، تصمیم اسکنر
    # صادقانه بدون هزینه‌ی LLM اضافی در دیتابیس ثبت می‌شود)
    if SCAN_MODE != "light":
        logger.info("گام 3: بررسی مغز...")
        for d in decisions:
            if d.decision in [Decision.LONG, Decision.SHORT]:
                d = brain.review(d)

    # 5. رویدادها
    logger.info("گام 4: رویدادهای اقتصادی...")
    cal = EconomicEventsCalendar()
    events = cal.get_upcoming_events(hours_ahead=24)
    event_guidance = cal.get_event_guidance(events)

    # 6. ارسال تلگرام — فقط وقتی SEND_TELEGRAM فعال باشد (Owner decision
    # 2026-12-30: اسکن ساعتی ولی Alert تلگرام همان 4-ساعته بماند)
    logger.info(f"گام 5: ارسال به تلگرام (send={SEND_TELEGRAM})...")
    duration = time.time() - start
    scan_summary = {
        'total_scanned': len(coins),
        'successful': len(decisions),
        'long_count': sum(1 for d in decisions if d.decision == Decision.LONG),
        'short_count': sum(1 for d in decisions if d.decision == Decision.SHORT),
        'duration_sec': duration,
    }
    logger.info(f"لانگ: {scan_summary['long_count']} | شورت: {scan_summary['short_count']}")

    if tg.is_configured() and SEND_TELEGRAM:
        # تولید گزارش PDF + Excel
        logger.info("گام 5a: تولید گزارش PDF + Excel...")
        try:
            from report import ReportGenerator
            # تبدیل decisions به فرمت قدیمی برای گزارش
            signals = {'long': [], 'short': []}
            all_scored = []
            for d in decisions:
                coin_data = {'base': d.symbol.replace('/USDT', ''), 'name': d.symbol.replace('/USDT', ''), 'symbol': d.symbol, 'market_cap': 0}
                score_data = {
                    'coin': coin_data,
                    'long_score': d.confidence * 100 if d.decision == Decision.LONG else 0,
                    'short_score': d.confidence * 100 if d.decision == Decision.SHORT else 0,
                    'setup': {
                        'entry_price': d.entry_price,
                        'stop_loss': d.stop_loss,
                        'target_1': d.target_1,
                        'target_2': d.target_2,
                        'target_3': d.target_3,
                        'risk_reward': d.risk_reward,
                        'stop_pct': abs(d.entry_price - d.stop_loss) / d.entry_price * 100 if d.entry_price > 0 else 0,
                        'current_price': d.entry_price,
                        'entry_strategy': d.brain_reasoning[:60] if d.brain_reasoning else '',
                        'stop_reason': '',
                        'target_1_reason': '',
                        'target_2_reason': '',
                        'target_3_reason': '',
                    },
                    'long_reasons': d.reasons_pro if d.decision == Decision.LONG else [],
                    'short_reasons': d.reasons_pro if d.decision == Decision.SHORT else [],
                    'trend_alignment': {'overall_bias': '', 'trend_dirs': {}, 'alignment_pct': 0},
                    'structure': {'overall_structure': ''},
                    'state_1h': {'rsi': 0, 'trend_dir': ''},
                    'state_15m': {},
                    'order_book': {},
                    '_oi_data': getattr(d, 'data', {}).get('coinalyze', {}),
                    '_flow_data': {},
                    '_btc_data': {},
                    'volume_entry': {},
                }
                all_scored.append(score_data)
                if d.decision == Decision.LONG:
                    signals['long'].append(score_data)
                elif d.decision == Decision.SHORT:
                    signals['short'].append(score_data)

            excel_path = ReportGenerator.generate(signals, all_scored, scan_summary)
            logger.info(f"✓ Excel: {excel_path}")

            try:
                from pdf_report import generate_pdf
                pdf_path = generate_pdf(signals, all_scored, scan_summary)
                logger.info(f"✓ PDF: {pdf_path}")

                # ارسال PDF به تلگرام
                import os
                if os.path.exists(pdf_path):
                    tg.send_document(pdf_path, f"📊 گزارش کامل PDF - {config.tehran_now_str('%H:%M')}")
                    logger.info("✓ PDF ارسال شد")
                if os.path.exists(excel_path):
                    tg.send_document(excel_path, f"📋 فایل Excel - {config.tehran_now_str('%H:%M')}")
                    logger.info("✓ Excel ارسال شد")
            except Exception as e:
                logger.warning(f"PDF خطا: {e}")
        except Exception as e:
            logger.warning(f"گزارش خطا: {e}")

        # ارسال پیام متنی واچ‌لیست
        tg.send_multi_agent_report(decisions, scan_summary, event_guidance)
        logger.info("✓ واچ‌لیست ارسال شد")

        # تولید و ارسال نمودار برای سیگنال‌های LONG/SHORT
        logger.info("گام 5b: تولید نمودارها...")
        for d in decisions:
            if d.decision in [Decision.LONG, Decision.SHORT] and d.entry_price > 0:
                try:
                    # دریافت داده برای نمودار
                    coin_info = next((c for c in coins if c['symbol'] == d.symbol), None)
                    if coin_info:
                        tf_data = fetcher.fetch_all_timeframes(d.symbol)
                        df_1h = tf_data.get('1h')
                        if df_1h is not None:
                            # دریافت Coinalyze data
                            from coinalyze_data import CoinalyzeData
                            ca_data = CoinalyzeData.get_current_data(coin_info['base'])

                            # تولید نمودار
                            chart_path = ChartGenerator.generate_chart(coin_info, d, df_1h, None, ca_data)
                            if chart_path and os.path.exists(chart_path):
                                # ارسال به تلگرام
                                direction_emoji = '🟢' if d.decision == Decision.LONG else '🔴'
                                caption = f"{direction_emoji} {d.symbol} | {d.decision.value} | اعتماد: {d.confidence:.0%}"
                                tg.send_document(chart_path, caption)
                                logger.info(f"  📊 نمودار {d.symbol} ارسال شد")
                                time.sleep(1)
                except Exception as e:
                    logger.warning(f"خطا در نمودار {d.symbol}: {e}")

    # 7. ثبت در watchlist
    logger.info("گام 6: به‌روزرسانی watchlist...")
    for d in decisions:
        if d.decision in [Decision.LONG, Decision.SHORT] and d.entry_price > 0:
            scanner.wl.add_coin(
                symbol=d.symbol,
                direction=d.decision.value,
                entry_price=d.entry_price,
                stop_loss=d.stop_loss,
                targets=[d.target_1, d.target_2, d.target_3],
                signal_strength=d.signal_strength,
            )
    logger.info(f"Watchlist: {len(scanner.wl.get_active_coins())} کوین فعال")

    # 8. ثبت در memory
    _signal_ids = {}
    for d in decisions:
        if d.decision in [Decision.LONG, Decision.SHORT] and d.entry_price > 0:
            # ددوپ: همان symbol+direction در پنجره کوتاه ثبت مجدد نشود
            if _has_recent_signal(d.symbol, d.decision.value):
                logger.info(
                    f"  ⏭ {d.symbol} {d.decision.value}: سیگنال مشابه در "
                    f"{DEDUP_WINDOW_MINUTES} دقیقه اخیر موجود است — ثبت تکراری حذف شد"
                )
                continue

            scanner.memory.add_decision(
                symbol=d.symbol,
                direction=d.decision.value,
                entry=d.entry_price,
                stop=d.stop_loss,
                targets=[d.target_1, d.target_2, d.target_3],
                confidence=d.confidence,
                reasoning=d.brain_reasoning,
            )

            # ثبت در دیتابیس SQLite
            _sid = None
            try:
                db = Database()
                _sid = db.save_signal(
                    symbol=d.symbol,
                    direction=d.decision.value,
                    entry=d.entry_price,
                    stop=d.stop_loss,
                    targets=[d.target_1, d.target_2, d.target_3],
                    rr=d.risk_reward,
                    confidence=d.confidence,
                    strength=d.signal_strength,
                    long_score=d.data.get('long_score', 0) if hasattr(d, 'data') else 0,
                    short_score=d.data.get('short_score', 0) if hasattr(d, 'data') else 0,
                    rsi_1h=d.data.get('rsi_1h', 0) if hasattr(d, 'data') else 0,
                    rsi_4h=d.data.get('rsi_4h', 0) if hasattr(d, 'data') else 0,
                    reasons_pro=d.reasons_pro,
                    reasons_con=d.reasons_con,
                    reasoning=d.brain_reasoning,
                    # متریک‌های واقعی محاسبه‌شده در scanner (ADX/ATR/RVOL/OI/liquidity/...)
                    metrics=(d.data or {}).get('metrics') if hasattr(d, 'data') else None,
                )
                # ذخیره داده مشتقات — فقط وقتی Coinalyze داده واقعی برگردانده
                # (available=False یعنی داده‌ای نیست؛ ذخیره صفرها گمراه‌کننده است)
                if hasattr(d, 'data') and d.data.get('coinalyze', {}).get('available'):
                    db.save_derivatives(d.symbol.replace('/USDT', ''), d.data['coinalyze'])
            except Exception as e:
                logger.warning(f"خطا در دیتابیس: {e}")
            _signal_ids[d.symbol] = _sid

    # 8c. AGENTS_V2 (P3 — مصوب مالک 2026-12-30): پایپلاین شش ایجنت deterministic
    # + Chief Analyst روی سیگنال‌های همین اسکن. فقط full mode؛ fail-open کامل؛
    # هیچ اثری روی امتیاز/سیگنال ندارد — ثبت شواهد و تصمیم در agent_runs (0012).
    if SCAN_MODE != "light" and os.environ.get("AGENTS_V2_ENABLED", "1").strip() not in ("0", "false", "no"):
        logger.info("گام 8c: پایپلاین ایجنت‌ها (agents_v2)...")
        try:
            from agents_v2.pipeline import AgentPipeline
            from supabase_client import get_supabase_db as _gsb
            _ag_db = _gsb()
            _ag_pipe = AgentPipeline(db=_ag_db)
            _coin_map = {c.get("symbol"): c for c in coins if c.get("symbol")}
            _ag_rows = 0
            for d in decisions:
                if d.decision not in [Decision.LONG, Decision.SHORT]:
                    continue
                _coin = _coin_map.get(d.symbol) or {
                    "symbol": d.symbol.replace("/USDT", ""),
                    "base": d.symbol.replace("/USDT", ""),
                }
                _row = _ag_pipe.run(d, coin=_coin, run_id=run_id)
                if _row is not None:
                    _row["signal_id"] = _signal_ids.get(d.symbol)
                    _ag_pipe.insert_row(_row)
                    _ag_rows += 1
            logger.info(f"agents_v2: {_ag_rows} runs written to agent_runs (signature={_ag_pipe.signature})")
        except Exception as _ag_err:
            logger.warning(f"agents_v2 pipeline failed (ignored, fail-open): {_ag_err}")

    # 8b. ذخیره مشتقات BTC در دیتابیس (برای داشبورد MarketPlus — مستقل از سیگنال‌ها)
    # داشبورد آخرین ردیف BTC را برای Funding/OI/Long-Short می‌خواند؛ بدون این،
    # اگر BTC سیگنال نباشد جدول derivatives خالی می‌ماند
    try:
        from coinalyze_data import CoinalyzeData
        _btc_deriv = CoinalyzeData.get_current_data('BTC')
        if _btc_deriv.get('available'):
            Database().save_derivatives('BTC', _btc_deriv)
            logger.info("مشتقات BTC در دیتابیس ذخیره شد (Supabase)")
        else:
            logger.warning("مشتقات BTC از Coinalyze در دسترس نبود")
    except Exception as e:
        logger.warning(f"ذخیره مشتقات BTC ناموفق: {e}")

    # 9. اخبار — فقط full mode (dedup عناوین وجود دارد ولی هر ساعت fetch+ترجمه
    # LLM برای آیتم‌های تازه هزینه و نویز اضافه می‌سازد؛ 4-ساعت کافی است)
    if SCAN_MODE != "light":
        logger.info("گام 7: اسکن اخبار...")
        try:
            news = NewsAgent()
            news.run()
        except Exception as e:
            logger.warning(f"اخبار: {e}")

    logger.info(f"اتمام - {duration:.1f}s")
    _scanlog_finish(
        run_id,
        scan_summary.get('total_scanned', 0),
        scan_summary.get('long_count', 0),
        scan_summary.get('short_count', 0),
        notes=_sh_note,
    )
    return True


if __name__ == '__main__':
    try:
        run()
    except KeyboardInterrupt:
        logger.info("متوقف شد")
        sys.exit(0)
    except Exception as e:
        logger.error(f"خطا: {e}", exc_info=True)
        sys.exit(1)
