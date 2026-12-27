"""
بک‌فیل ترجمه فارسی برای خبرهای موجود Supabase
Backfill Persian translations for existing Supabase news rows (title_fa IS NULL).

Runs in two modes:
  - Local/one-shot:  python3 backfill_news_fa.py            (fills everything up to LIMIT)
  - CI (bounded):    python3 backfill_news_fa.py --limit 40 (called from hourly monitor)

Env:
  SUPABASE_URL, SUPABASE_SERVICE_KEY (or SUPABASE_SERVICE_ROLE_KEY)

Honest rules: rows whose translation fails stay NULL — never fake data.
"""
import os
import sys
import time
import json
import urllib.request
import urllib.parse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from translator import translate_to_farsi  # noqa: E402

SUPABASE_URL = os.environ.get("SUPABASE_URL", "").rstrip("/")
SUPABASE_KEY = (
    os.environ.get("SUPABASE_SERVICE_KEY")
    or os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
    or ""
)

DEFAULT_LIMIT = 40


def _sb_request(path: str, method: str = "GET", body: dict = None, params: str = ""):
    url = f"{SUPABASE_URL}/rest/v1/{path}{params}"
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("apikey", SUPABASE_KEY)
    req.add_header("Authorization", f"Bearer {SUPABASE_KEY}")
    req.add_header("Content-Type", "application/json")
    req.add_header("User-Agent", "MarketPlus/3.0 backfill")
    if body is not None:
        req.add_header("Prefer", "return=minimal")
    with urllib.request.urlopen(req, timeout=30) as resp:
        raw = resp.read().decode("utf-8", errors="replace")
        return json.loads(raw) if raw and method == "GET" else None


def main() -> int:
    if not SUPABASE_URL or not SUPABASE_KEY:
        print("SUPABASE_URL / SUPABASE_SERVICE_KEY missing — nothing to do")
        return 1

    limit = DEFAULT_LIMIT
    if "--limit" in sys.argv:
        try:
            limit = int(sys.argv[sys.argv.index("--limit") + 1])
        except (ValueError, IndexError):
            pass
    limit = max(1, min(limit, 200))

    params = (
        "?select=id,title&title_fa=is.null"
        f"&order=created_at.desc&id.gt.{_load_checkpoint()}"
        f"&limit={limit}"
    )
    rows = _sb_request("news", params=params) or []
    if not rows:
        print("No rows with title_fa IS NULL (within checkpoint bounds) — done")
        _save_checkpoint(0)
        return 0

    print(f"Backfilling {len(rows)} rows (limit={limit})")
    ok = fail = 0
    max_id = 0
    for r in rows:
        rid, title = r.get("id"), (r.get("title") or "").strip()
        if not rid or not title:
            continue
        max_id = max(max_id, rid)
        fa = translate_to_farsi(title)
        if not fa:
            fail += 1
            continue
        try:
            _sb_request(
                "news", method="PATCH", body={"title_fa": fa},
                params=f"?id=eq.{rid}",
            )
            ok += 1
            time.sleep(0.1)
        except Exception as e:
            print(f"  update failed id={rid}: {e}")
            fail += 1

    print(f"Translated: {ok} | failed/untranslated: {fail}")
    if ok > 0:
        _save_checkpoint(max_id)
    return 0 if ok > 0 or not rows else 2


_CHECKPOINT_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".news_fa_checkpoint")


def _load_checkpoint() -> int:
    """Rows older than the checkpoint were attempted before; skip them so CI
    does not re-translate permanently-failing rows forever."""
    try:
        with open(_CHECKPOINT_FILE, "r", encoding="utf-8") as f:
            return int(f.read().strip() or 0)
    except Exception:
        return 0


def _save_checkpoint(last_id: int) -> None:
    try:
        if last_id <= 0:
            return
        with open(_CHECKPOINT_FILE, "w", encoding="utf-8") as f:
            f.write(str(last_id))
    except Exception:
        pass


if __name__ == "__main__":
    sys.exit(main())
