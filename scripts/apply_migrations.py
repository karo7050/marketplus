"""
اعمال مهاجرت‌های additive از supabase/migrations/ روی Postgres ابرى.
Idempotent: جدول schema_migrations پیگیری می‌کند؛ هر فایل فقط یک‌بار؛
همهٔ statement ها با if not exists / if exists نوشته شده‌اند (دوبار امن).

نیازمندی: SUPABASE_DB_URL (رشتهٔ اتصال Postgres با نقش service —
از پنل Supabase: Project Settings → Database → Connection string → URI).

اجرا:
  python3 scripts/apply_migrations.py            # همهٔ مهاجرت‌های اعمال‌نشده
  python3 scripts/apply_migrations.py --dry-run  # فقط لیست
"""
import argparse
import glob
import os
import sys
from datetime import datetime, timezone

MIGRATIONS_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                              "..", "supabase", "migrations")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    url = os.environ.get("SUPABASE_DB_URL", "").strip()
    if not url:
        print("SUPABASE_DB_URL missing.")
        print("Add it as a GitHub secret (Project Settings -> Database -> Connection")
        print("string -> URI) and re-run this job, or apply the pending files below")
        print("manually via the Supabase SQL Editor (copy/paste, all statements are")
        print("additive and guarded by IF NOT EXISTS):")
        for path in sorted(glob.glob(os.path.join(MIGRATIONS_DIR, "*.sql"))):
            print("  -", os.path.basename(path))
        sys.exit(0)

    try:
        import psycopg2
    except ImportError:
        print("psycopg2 not installed"); sys.exit(1)

    conn = psycopg2.connect(url, sslmode="require", connect_timeout=15)
    conn.autocommit = False
    cur = conn.cursor()
    cur.execute("""
        create table if not exists schema_migrations (
            name text primary key,
            applied_at timestamptz default now()
        )
    """)
    conn.commit()

    cur.execute("select name from schema_migrations")
    applied = {r[0] for r in cur.fetchall()}

    files = sorted(glob.glob(os.path.join(MIGRATIONS_DIR, "*.sql")))
    pending = [f for f in files if os.path.basename(f) not in applied]
    print(f"[migrations] {len(applied)} applied, {len(pending)} pending")

    ok = True
    for path in pending:
        name = os.path.basename(path)
        if args.dry_run:
            print(f"  (dry) {name}")
            continue
        try:
            sql = open(path, "r", encoding="utf-8").read()
            cur.execute(sql)
            cur.execute("insert into schema_migrations (name) values (%s)", (name,))
            conn.commit()
            print(f"  [OK] {name}  ({datetime.now(timezone.utc):%H:%M:%S}Z)")
        except Exception as e:
            conn.rollback()
            ok = False
            print(f"  [FAIL] {name}: {str(e)[:200]}")
    conn.close()
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
