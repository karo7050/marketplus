// ====== Trading journal (localStorage-backed) ======
//
// Honest storage note: the Supabase project has no `trading_journal` table and
// the service key cannot run DDL, so V3 ships the journal on browser
// localStorage with JSON export/import for backup and migration. If a
// `trading_journal` table is added later, this module is the single place to
// swap the storage backend.

export interface JournalEntry {
  id: string; // crypto-random string
  symbol: string; // base symbol, e.g. "BTC"
  direction: "LONG" | "SHORT";
  entry_price: number;
  exit_price: number | null; // null = position open
  size_usd: number | null; // position size in USD (margin)
  leverage: number | null;
  notes: string | null;
  pnl_usd: number | null; // computed at save time for closed trades
  created_at: string; // ISO
}

const KEY = "mp-trading-journal";

function readAll(): JournalEntry[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return [];
    const data = JSON.parse(raw) as unknown;
    return Array.isArray(data) ? (data as JournalEntry[]) : [];
  } catch {
    return [];
  }
}

function writeAll(entries: JournalEntry[]): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(entries));
  } catch {
    throw new Error("Browser storage is full or unavailable");
  }
}

function newId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `j-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export function getJournal(): JournalEntry[] {
  // Newest first.
  return readAll().sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
  );
}

export function addJournalEntry(input: {
  symbol: string;
  direction: "LONG" | "SHORT";
  entry_price: number;
  exit_price?: number | null;
  size_usd?: number | null;
  leverage?: number | null;
  notes?: string | null;
}): JournalEntry {
  const entries = readAll();
  // P&L for closed trades: signed PnL in USD (leverage is informational —
  // size_usd is treated as the margin; notional P&L = price move × size × lev).
  let pnl: number | null = null;
  if (input.exit_price != null && input.exit_price > 0) {
    const move =
      (input.direction === "LONG" ? 1 : -1) *
      ((input.exit_price - input.entry_price) / input.entry_price);
    const base = input.size_usd ?? 0;
    const lev = input.leverage && input.leverage > 0 ? input.leverage : 1;
    pnl = move * base * lev;
  }
  const entry: JournalEntry = {
    id: newId(),
    symbol: input.symbol.toUpperCase(),
    direction: input.direction,
    entry_price: input.entry_price,
    exit_price: input.exit_price ?? null,
    size_usd: input.size_usd ?? null,
    leverage: input.leverage ?? null,
    notes: input.notes ?? null,
    pnl_usd: pnl,
    created_at: new Date().toISOString(),
  };
  entries.push(entry);
  writeAll(entries);
  return entry;
}

export function removeJournalEntry(id: string): void {
  writeAll(readAll().filter((e) => e.id !== id));
}

/** Close an open trade by setting its exit price (recomputes P&L). */
export function closeJournalEntry(
  id: string,
  exitPrice: number,
): JournalEntry | null {
  const entries = readAll();
  const idx = entries.findIndex((e) => e.id === id);
  if (idx === -1) return null;
  const e = entries[idx];
  const move =
    (e.direction === "LONG" ? 1 : -1) *
    ((exitPrice - e.entry_price) / e.entry_price);
  const base = e.size_usd ?? 0;
  const lev = e.leverage && e.leverage > 0 ? e.leverage : 1;
  entries[idx] = {
    ...e,
    exit_price: exitPrice,
    pnl_usd: move * base * lev,
  };
  writeAll(entries);
  return entries[idx];
}
