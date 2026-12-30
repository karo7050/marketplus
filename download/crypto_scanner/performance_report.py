"""
G3 — گزارش پرفورمنس سیگنال‌های settled (گزارش حسابرسی C.5)
Signal performance report — مصوب مالک 2026-12-30.

منبع داده: جدول signals در Supabase (result IN WIN/LOSS با return_pct؛
status EXPIRED جداگانه؛ AMBIGUOUS جداگانه).

متریک‌ها (مطابق معناشناسی quantstats — Apache-2.0 — بازنویسی خالص-pandas
طبق مجوز استخراج توابع با attribution؛ بدون وابستگی yfinance):
  win_rate, profit_factor, payoff_ratio, expectancy, avg_win, avg_loss,
  sharpe (per-trade), sortino (per-trade), max_drawdown (equity مرکب),
  longest win/loss streak، شکست بر اساس direction / entry_type /
  market_regime / ماه.

صداقت (owner rules):
- هیچ عدد جعلی؛ sample کوچک صریحاً برچسب می‌خورد (min_sample_flag)
- EXPIRED بدون return وارد WR/PF نمی‌شود — فقط شمرده می‌شود
- cross-check دوگانه: هر متریک با دو پیاده‌سازی مستقل (vectorized و loop)
  محاسبه و مقایسه می‌شود؛ اختلاف > 1e-9 → CHECK FAIL در خروجی

اجرا:  python3 performance_report.py            (خروجی JSON + MD در output/)
       python3 performance_report.py --days 30  (فقط ۳۰ روز اخیر)
"""
import argparse
import json
import os
import sys
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

CLOSED_RESULTS = ("WIN", "LOSS")


def load_signals(days: int = None) -> list:
    """دریافت سیگنال‌های مربوطه از Supabase (فقط-خواندن)"""
    from supabase_client import get_supabase_db
    sb = get_supabase_db()
    if not getattr(sb, "enabled", False):
        print("Supabase not configured — report needs SUPABASE_URL + key")
        sys.exit(1)
    q = (
        sb._client.table("signals")
        .select("symbol,direction,result,return_pct,created_at,settled_at,"
                "entry_type,market_regime,confidence,status,strategy_version")
        .order("created_at", desc=True)
        .limit(5000)
    )
    if days:
        cutoff = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()
        q = q.gte("created_at", cutoff)
    res = q.execute()
    rows = res.data or []
    print(f"[data] loaded {len(rows)} signal rows from Supabase")
    return rows


def compute_metrics_vectorized(returns_pct):
    """پیاده‌سازی ۱ — vectorized (pandas/numpy)"""
    import numpy as np
    r = np.asarray(returns_pct, dtype=float)
    if len(r) == 0:
        return {}
    wins = r[r > 0]
    losses = r[r <= 0]
    gross_profit = float(wins.sum())
    gross_loss = float(-losses.sum())
    equity = np.cumprod(1.0 + r / 100.0) * 100.0
    running_max = np.maximum.accumulate(equity)
    max_dd = float(((equity / running_max) - 1.0).min() * 100.0) if len(equity) else 0.0
    downside = losses - losses.mean() if len(losses) > 1 else np.array([])
    downside_std = float(np.sqrt((downside ** 2).mean())) if len(downside) else 0.0
    return {
        "n": int(len(r)),
        "wins": int((r > 0).sum()),
        "losses": int((r <= 0).sum()),
        "win_rate": float((r > 0).mean()),
        "avg_win_pct": float(wins.mean()) if len(wins) else 0.0,
        "avg_loss_pct": float(losses.mean()) if len(losses) else 0.0,
        "gross_profit_pct": gross_profit,
        "gross_loss_pct": gross_loss,
        "profit_factor": (gross_profit / gross_loss) if gross_loss > 0 else None,
        "payoff_ratio": (float(wins.mean()) / abs(float(losses.mean())))
                        if len(wins) and len(losses) else None,
        "expectancy_pct": float(r.mean()),
        "std_pct": float(r.std(ddof=1)) if len(r) > 1 else 0.0,
        "sharpe_per_trade": (float(r.mean()) / float(r.std(ddof=1))) if len(r) > 1 else None,
        "sortino_per_trade": (float(r.mean()) / downside_std)
                             if (len(r) > 1 and downside_std > 0) else None,
        "median_return_pct": float(np.median(r)),
        "total_return_pct_sum": float(r.sum()),
        "equity_final_pct": float(equity[-1]) if len(equity) else 100.0,
        "max_drawdown_pct": max_dd,
        "longest_win_streak": _longest_streak_vec(r > 0),
        "longest_loss_streak": _longest_streak_vec(r <= 0),
    }


def _longest_streak_vec(mask):
    import numpy as np
    m = np.asarray(mask, dtype=bool)
    best = cur = 0
    for v in m:
        cur = cur + 1 if v else 0
        best = max(best, cur)
    return int(best)


def compute_metrics_loop(returns_pct):
    """پیاده‌سازی ۲ — loop خالص (مستقل از pandas) برای cross-check"""
    r = [float(x) for x in returns_pct]
    if not r:
        return {}
    wins = [x for x in r if x > 0]
    losses = [x for x in r if x <= 0]
    gp = sum(wins)
    gl = -sum(losses)
    mean_r = sum(r) / len(r)
    var = sum((x - mean_r) ** 2 for x in r) / (len(r) - 1) if len(r) > 1 else 0.0
    std = var ** 0.5
    ds = [x - sum(losses) / len(losses) for x in losses] if len(losses) > 1 else []
    dstd = (sum(x ** 2 for x in ds) / len(ds)) ** 0.5 if ds else 0.0
    equity, peak, max_dd = 100.0, 100.0, 0.0
    for x in r:
        equity *= (1.0 + x / 100.0)
        peak = max(peak, equity)
        max_dd = min(max_dd, (equity / peak - 1.0) * 100.0)
    best_w = best_l = cur_w = cur_l = 0
    for x in r:
        if x > 0:
            cur_w += 1; cur_l = 0
        else:
            cur_l += 1; cur_w = 0
        best_w = max(best_w, cur_w)
        best_l = max(best_l, cur_l)
    return {
        "n": len(r),
        "wins": len(wins),
        "losses": len(losses),
        "win_rate": len(wins) / len(r),
        "avg_win_pct": (sum(wins) / len(wins)) if wins else 0.0,
        "avg_loss_pct": (sum(losses) / len(losses)) if losses else 0.0,
        "gross_profit_pct": gp,
        "gross_loss_pct": gl,
        "profit_factor": (gp / gl) if gl > 0 else None,
        "payoff_ratio": ((sum(wins) / len(wins)) / abs(sum(losses) / len(losses)))
                        if wins and losses else None,
        "expectancy_pct": mean_r,
        "std_pct": std,
        "sharpe_per_trade": (mean_r / std) if len(r) > 1 else None,
        "sortino_per_trade": (mean_r / dstd) if (len(r) > 1 and dstd > 0) else None,
        "median_return_pct": sorted(r)[len(r) // 2] if len(r) % 2
                             else (sorted(r)[len(r) // 2 - 1] + sorted(r)[len(r) // 2]) / 2,
        "total_return_pct_sum": sum(r),
        "equity_final_pct": equity,
        "max_drawdown_pct": max_dd,
        "longest_win_streak": best_w,
        "longest_loss_streak": best_l,
    }


def cross_check(vec, loop) -> dict:
    """مقایسهٔ دو پیاده‌سازی — اختلاف مجاز 1e-9 نسبی"""
    fails = []
    for k, v in (vec or {}).items():
        w = (loop or {}).get(k)
        if v is None and w is None:
            continue
        if v is None or w is None:
            fails.append(f"{k}: one-side None ({v} vs {w})")
            continue
        try:
            if abs(float(v) - float(w)) > 1e-9 * max(1.0, abs(float(v))):
                fails.append(f"{k}: {v} vs {w}")
        except TypeError:
            if v != w:
                fails.append(f"{k}: {v} vs {w}")
    return {"passed": not fails, "failures": fails[:10]}


def breakdown(labels, returns) -> dict:
    """شکست متریک‌ها بر اساس گروه (برچسب‌ها از قبل استخراج شده‌اند)"""
    import numpy as np
    out = {}
    groups = {}
    for ret, lab in zip(returns, labels):
        k = (str(lab) if lab else "unknown")
        groups.setdefault(k, []).append(ret)
    for k, vals in sorted(groups.items()):
        arr = np.asarray(vals, dtype=float)
        gp = float(arr[arr > 0].sum())
        gl = float(-arr[arr <= 0].sum())
        out[str(k)] = {
            "n": len(vals),
            "win_rate": float((arr > 0).mean()),
            "profit_factor": (gp / gl) if gl > 0 else None,
            "expectancy_pct": float(arr.mean()),
        }
    return out


def build_report(rows, days=None) -> dict:
    closed = [r for r in rows
              if r.get("result") in CLOSED_RESULTS and r.get("return_pct") is not None]
    expired = [r for r in rows if r.get("status") == "EXPIRED"]
    ambiguous = [r for r in rows if r.get("result") == "AMBIGUOUS"]
    # ترتیب زمانی برای equity curve (قدیم → جدید بر اساس settled_at/created_at)
    closed.sort(key=lambda r: r.get("settled_at") or r.get("created_at") or "")
    returns = [float(r["return_pct"]) for r in closed]
    directions = [r.get("direction") for r in closed]
    entry_types = [r.get("entry_type") or "unknown" for r in closed]
    regimes = [r.get("market_regime") or "unknown" for r in closed]
    months = [(r.get("settled_at") or r.get("created_at") or "")[:7] for r in closed]

    vec = compute_metrics_vectorized(returns)
    loop = compute_metrics_loop(returns)
    check = cross_check(vec, loop)
    metrics = loop  # مقدار مرجع = پیاده‌سازی loop (ساده و قابل‌حسابرسی)

    min_sample = len(returns) < 30
    report = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "window_days": days,
        "sample": {
            "total_rows_loaded": len(rows),
            "closed": len(closed),
            "expired": len(expired),
            "expired_rate": (len(expired) / len(rows)) if rows else None,
            "ambiguous": len(ambiguous),
            "min_sample_warning": min_sample,
        },
        "overall": metrics,
        "by_direction": breakdown(directions, returns),
        "by_entry_type": breakdown(entry_types, returns),
        "by_market_regime": breakdown(regimes, returns),
        "by_month": breakdown(months, returns),
        "cross_check": check,
        "notes": [
            "EXPIRED signals carry no realized return -> counted, excluded from WR/PF.",
            "returns are TP1/SL realized % as stored by settlement (return_pct).",
            "sharpe/sortino are per-trade (not annualized) - irregular trade spacing.",
            "Backtest claims are NOT made here; this is realized history only.",
        ],
    }
    return report


def render_marketing_md(report: dict) -> str:
    """خروجی Markdown انگلیسی برای artifact"""
    o = report.get("overall", {})
    s = report.get("sample", {})
    cc = report.get("cross_check", {})
    pf_all = f"{o['profit_factor']:.2f}" if o.get("profit_factor") is not None else "n/a (no losses)"
    payoff_all = f"{o['payoff_ratio']:.2f}" if o.get("payoff_ratio") else "n/a"
    sharpe_all = f"{o['sharpe_per_trade']:.3f}" if o.get("sharpe_per_trade") is not None else "n/a"
    cc_label = "PASS" if cc.get("passed") else "FAIL"
    cc_fail = cc.get("failures") or ""
    lines = [
        "# MarketPlus — Settled Signal Performance Report",
        f"Generated: {report['generated_at']}  |  Window: {report.get('window_days') or 'all history'}",
        "",
        f"- Closed trades: **{s.get('closed')}** (WIN/LOSS with realized return_pct)",
        f"- Expired (no TP/SL in 7d): {s.get('expired')} ({(s.get('expired_rate') or 0)*100:.1f}%) — excluded from WR/PF",
        f"- Ambiguous: {s.get('ambiguous')}",
        f"- Sample warning (<30 closed): {'YES — treat as anecdotal' if s.get('min_sample_warning') else 'no'}",
        "",
        "## Overall",
        "",
        "| Metric | Value |",
        "|---|---|",
        f"| Win rate | {(o.get('win_rate') or 0)*100:.1f}% |",
        f"| Profit factor | {pf_all} |",
        f"| Payoff ratio | {payoff_all} |",
        f"| Avg win / Avg loss | {o.get('avg_win_pct', 0):+.2f}% / {o.get('avg_loss_pct', 0):+.2f}% |",
        f"| Expectancy per trade | {o.get('expectancy_pct', 0):+.3f}% |",
        f"| Sharpe (per-trade) | {sharpe_all} |",
        f"| Max drawdown (compounded equity) | {o.get('max_drawdown_pct', 0):.2f}% |",
        f"| Equity final (start=100) | {o.get('equity_final_pct', 100):.2f} |",
        f"| Longest win/loss streak | {o.get('longest_win_streak')} / {o.get('longest_loss_streak')} |",
        "",
        "## Cross-check (dual implementation)",
        "",
        f"- Vectorized vs loop: {cc_label} {cc_fail}",
        "",
        "## By direction",
        "",
        "| Direction | n | WR | PF | Exp/trade |",
        "|---|---|---|---|---|",
    ]
    for k, v in report.get("by_direction", {}).items():
        pf = f"{v['profit_factor']:.2f}" if v.get("profit_factor") is not None else "n/a"
        lines.append(f"| {k} | {v['n']} | {v['win_rate']*100:.1f}% | {pf} | {v['expectancy_pct']:+.3f}% |")
    for title, key in [("By entry type", "by_entry_type"), ("By market regime", "by_market_regime"),
                       ("By month", "by_month")]:
        lines += ["", f"## {title}", "", "| Group | n | WR | PF | Exp/trade |", "|---|---|---|---|---|"]
        for k, v in report.get(key, {}).items():
            pf = f"{v['profit_factor']:.2f}" if v.get("profit_factor") is not None else "n/a"
            lines.append(f"| {k} | {v['n']} | {v['win_rate']*100:.1f}% | {pf} | {v['expectancy_pct']:+.3f}% |")
    lines += ["", "## Notes", ""]
    lines += [f"- {n}" for n in report.get("notes", [])]
    return "\n".join(lines) + "\n"


def main():
    ap = argparse.ArgumentParser(description="Settled-signal performance report")
    ap.add_argument("--days", type=int, default=None, help="limit to last N days")
    args = ap.parse_args()

    rows = load_signals(args.days)
    if not rows:
        print("no rows — nothing to report")
        sys.exit(0)
    report = build_report(rows, args.days)

    out_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), "output")
    os.makedirs(out_dir, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    json_path = os.path.join(out_dir, f"performance_report_{stamp}.json")
    md_path = os.path.join(out_dir, f"performance_report_{stamp}.md")
    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    with open(md_path, "w", encoding="utf-8") as f:
        f.write(render_marketing_md(report))

    o = report["overall"]
    print(f"\n[report] closed={report['sample']['closed']} "
          f"WR={(o.get('win_rate') or 0)*100:.1f}% "
          f"PF={o.get('profit_factor')} "
          f"expectancy={o.get('expectancy_pct'):+.3f}%/trade "
          f"maxDD={o.get('max_drawdown_pct'):.2f}%")
    print(f"[cross-check] passed={report['cross_check']['passed']} "
          f"{report['cross_check']['failures'] or ''}")
    print(f"[done] {json_path}")
    print(f"[done] {md_path}")


if __name__ == "__main__":
    main()
