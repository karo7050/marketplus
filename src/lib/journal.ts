// ====== Trading journal (per-user storage + optional Supabase sync) ======
//
// Storage strategy (honest, data-preserving):
//   1. Source of truth = browser localStorage, keyed PER USER
//      (`mp-trading-journal:<user-id>`), so two accounts on one browser can
//      never see or delete each other's trades and signed-out visitors see
//      nothing (fixes the old shared-key privacy hole).
//   2. When the user is signed in, entries are ALSO synced to the
//      `trading_journal` Supabase table (migration 0003, RLS-protected per
//      user) through the browser anon client — RLS actually applies because
//      the request carries the user's own JWT (the service key is never used
//      here). If the table does not exist yet, sync degrades gracefully to
//      "local only" and the UI says so.
//   3. Existing records are migrated automatically: the legacy shared key
//      `mp-trading-journal` is copied into the current user's key once.
//   4. Deletion writes a tombstone so a later sync cannot resurrect the row.

import { getSupabaseClient } from "@/lib/auth-client";

export interface JournalEntry {
  id: string;
  symbol: string; // base symbol, e.g. "BTC"
  direction: "LONG" | "SHORT";
  entry_price: number;
  exit_price: number | null; // null = position open
  stop_loss: number | null;
  size_usd: number | null; // position margin in USD (notional = margin × leverage)
  leverage: number | null;
  fees_usd: number | null; // total entry + exit trading fees
  funding_fees_usd: number | null; // total funding paid/received
  notes: string | null;
  pnl_usd: number | null; // NET of fees + funding, for closed trades
  r_multiple: number | null; // net P&L ÷ risk at stop (when stop known)
  created_at: string; // ISO — opened at
  closed_at: string | null; // ISO
  updated_at: string; // ISO — last edit
  deleted_at?: string | null; // tombstone (local only)
}

const LEGACY_KEY = "mp-trading-journal";
const keyFor = (userId: string) => `mp-trading-journal:${userId}`;

// ---------- pure P&L math (single source of truth) ----------

export interface PnlInput {
  direction: "LONG" | "SHORT";
  entry_price: number;
  exit_price: number;
  stop_loss?: number | null;
  size_usd: number | null;
  leverage: number | null;
  fees_usd?: number | null;
  funding_fees_usd?: number | null;
}

export interface PnlResult {
  /** Net P&L in USD (gross levered move − fees − funding). */
  pnl_usd: number | null;
  /** Return on margin, percent (null when margin unknown). */
  roe_pct: number | null;
  /** Risk in USD at the stop (when stop is known): |entry−stop|/entry × margin × lev. */
  risk_usd: number | null;
  /** Risk percent of entry price (distance to stop). */
  risk_pct: number | null;
  /** Net P&L ÷ risk_usd. */
  r_multiple: number | null;
}

/**
 * Single source of truth for trade math. `size_usd` is the MARGIN
 * (notional = margin × leverage). P&L is NET: gross levered move minus
 * fees and funding.
 */
export function computePnl(input: PnlInput): PnlResult {
  const {
    direction,
    entry_price,
    exit_price,
    stop_loss,
    size_usd,
    leverage,
    fees_usd,
    funding_fees_usd,
  } = input;
  const lev = leverage && leverage > 0 ? leverage : 1;
  const size = size_usd && size_usd > 0 ? size_usd : null;
  const move =
    (direction === "LONG" ? 1 : -1) * ((exit_price - entry_price) / entry_price);

  const gross = size != null ? move * size * lev : null;
  const costs = (fees_usd ?? 0) + (funding_fees_usd ?? 0);
  const pnl_usd = gross != null ? gross - costs : null;
  // Net return on margin — consistent with the net P&L above.
  const roe_pct = size != null && pnl_usd != null ? (pnl_usd / size) * 100 : null;

  const risk_pct =
    stop_loss && entry_price > 0
      ? (Math.abs(entry_price - stop_loss) / entry_price) * 100
      : null;
  const risk_usd =
    risk_pct != null && size != null ? (risk_pct / 100) * size * lev : null;
  const r_multiple =
    risk_usd != null && risk_usd > 0 && pnl_usd != null
      ? pnl_usd / risk_usd
      : null;

  return { pnl_usd, roe_pct, risk_usd, risk_pct, r_multiple };
}

/** Full computation for a (possibly closing) entry — used on every save/close. */
export function computeEntryMetrics(input: {
  direction: "LONG" | "SHORT";
  entry_price: number;
  exit_price: number | null;
  stop_loss: number | null;
  size_usd: number | null;
  leverage: number | null;
  fees_usd: number | null;
  funding_fees_usd: number | null;
}): { pnl_usd: number | null; r_multiple: number | null } {
  const exit = input.exit_price;
  if (exit == null || exit <= 0) {
    return { pnl_usd: null, r_multiple: null };
  }
  const r = computePnl({ ...input, exit_price: exit });
  return { pnl_usd: r.pnl_usd, r_multiple: r.r_multiple };
}

// ---------- storage ----------

function uuid(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  // RFC4122-ish v4 fallback (DB column is uuid — a plain string will not do).
  const b = new Uint8Array(16);
  for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function newJournalId(): string {
  return uuid();
}

function readAll(userId: string): JournalEntry[] {
  if (typeof window === "undefined") return [];
  try {
    // One-time migration: copy the legacy shared key into this user's key.
    const legacy = window.localStorage.getItem(LEGACY_KEY);
    let raw = window.localStorage.getItem(keyFor(userId));
    if (legacy && raw == null) {
      window.localStorage.setItem(keyFor(userId), legacy);
      window.localStorage.removeItem(LEGACY_KEY);
      raw = legacy;
    }
    if (!raw) return [];
    const data = JSON.parse(raw) as unknown;
    if (!Array.isArray(data)) return [];
    return data
      .filter((e): e is JournalEntry => !!e && typeof e === "object" && !!e.id)
      .map((e) => ({
        ...e,
        // Backfill fields added after the V3 rewrite — old records keep working.
        stop_loss: e.stop_loss ?? null,
        fees_usd: e.fees_usd ?? null,
        funding_fees_usd: e.funding_fees_usd ?? null,
        r_multiple: e.r_multiple ?? null,
        closed_at: e.closed_at ?? null,
        updated_at: e.updated_at ?? e.created_at,
        deleted_at: e.deleted_at ?? null,
      }));
  } catch {
    return [];
  }
}

function writeAll(userId: string, entries: JournalEntry[]): void {
  try {
    window.localStorage.setItem(keyFor(userId), JSON.stringify(entries));
  } catch {
    throw new Error("Browser storage is full or unavailable");
  }
}

/** Live entries (tombstones hidden), newest first. */
export function getJournal(userId: string): JournalEntry[] {
  return readAll(userId)
    .filter((e) => !e.deleted_at)
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
}

export function addJournalEntry(
  userId: string,
  input: Omit<JournalEntry, "id" | "created_at" | "closed_at" | "updated_at" | "deleted_at" | "pnl_usd" | "r_multiple">,
): JournalEntry {
  const entries = readAll(userId);
  const metrics = computeEntryMetrics(input);
  const now = new Date().toISOString();
  const entry: JournalEntry = {
    ...input,
    id: newJournalId(),
    pnl_usd: metrics.pnl_usd,
    r_multiple: metrics.r_multiple,
    created_at: now,
    closed_at: input.exit_price != null && input.exit_price > 0 ? now : null,
    updated_at: now,
  };
  entries.push(entry);
  writeAll(userId, entries);
  return entry;
}

/** Edit any field of an existing trade; P&L is recomputed. */
export function updateJournalEntry(
  userId: string,
  id: string,
  patch: Partial<Omit<JournalEntry, "id" | "created_at" | "updated_at" | "deleted_at">>,
): JournalEntry | null {
  const entries = readAll(userId);
  const idx = entries.findIndex((e) => e.id === id && !e.deleted_at);
  if (idx === -1) return null;
  const merged: JournalEntry = { ...entries[idx], ...patch };
  const metrics = computeEntryMetrics(merged);
  const closed =
    merged.exit_price != null && merged.exit_price > 0
      ? (entries[idx].closed_at ?? new Date().toISOString())
      : null;
  entries[idx] = {
    ...merged,
    pnl_usd: metrics.pnl_usd,
    r_multiple: metrics.r_multiple,
    closed_at: closed,
    updated_at: new Date().toISOString(),
  };
  writeAll(userId, entries);
  return entries[idx];
}

/** Close an open trade by setting its exit price (recomputes P&L). */
export function closeJournalEntry(
  userId: string,
  id: string,
  exitPrice: number,
  extraFees?: number | null,
): JournalEntry | null {
  const entries = readAll(userId);
  const e = entries.find((x) => x.id === id && !x.deleted_at);
  if (!e) return null;
  return updateJournalEntry(userId, id, {
    exit_price: exitPrice,
    fees_usd:
      extraFees != null
        ? (e.fees_usd ?? 0) + extraFees
        : e.fees_usd,
  });
}

/** Tombstone delete: the row disappears locally and is removed on next sync. */
export function removeJournalEntry(userId: string, id: string): boolean {
  const entries = readAll(userId);
  const idx = entries.findIndex((e) => e.id === id);
  if (idx === -1) return false;
  entries[idx] = {
    ...entries[idx],
    deleted_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
  writeAll(userId, entries);
  return true;
}

export interface ImportReport {
  added: number;
  skippedDuplicates: number;
  skippedInvalid: number;
}

/**
 * Import entries from an export file. Preserves original timestamps, skips
 * duplicates by id, revalidates numbers, and never throws away valid rows
 * because one row is broken.
 */
export function importJournalEntries(
  userId: string,
  items: unknown[],
): ImportReport {
  const entries = readAll(userId);
  const existing = new Set(entries.map((e) => e.id));
  const report: ImportReport = {
    added: 0,
    skippedDuplicates: 0,
    skippedInvalid: 0,
  };
  const num = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;

  for (const item of items) {
    if (!item || typeof item !== "object") {
      report.skippedInvalid += 1;
      continue;
    }
    const e = item as Record<string, unknown>;
    const id = typeof e.id === "string" && e.id.length > 0 ? e.id : null;
    const symbol =
      typeof e.symbol === "string" && /^[A-Za-z0-9]{1,15}$/.test(e.symbol)
        ? e.symbol.toUpperCase()
        : null;
    const direction =
      e.direction === "LONG" || e.direction === "SHORT" ? e.direction : null;
    const entry = num(e.entry_price);
    if (!id || !symbol || !direction || entry == null) {
      report.skippedInvalid += 1;
      continue;
    }
    if (existing.has(id)) {
      report.skippedDuplicates += 1;
      continue;
    }
    const exit = num(e.exit_price);
    const now = new Date().toISOString();
    const metrics = computeEntryMetrics({
      direction,
      entry_price: entry,
      exit_price: exit,
      stop_loss: num(e.stop_loss),
      size_usd: num(e.size_usd),
      leverage: num(e.leverage),
      fees_usd: typeof e.fees_usd === "number" && e.fees_usd >= 0 ? e.fees_usd : null,
      funding_fees_usd:
        typeof e.funding_fees_usd === "number" && e.funding_fees_usd >= 0
          ? e.funding_fees_usd
          : null,
    });
    const createdAt =
      typeof e.created_at === "string" && !Number.isNaN(Date.parse(e.created_at))
        ? e.created_at
        : now;
    entries.push({
      id,
      symbol,
      direction,
      entry_price: entry,
      exit_price: exit,
      stop_loss: num(e.stop_loss),
      size_usd: num(e.size_usd),
      leverage: num(e.leverage),
      fees_usd:
        typeof e.fees_usd === "number" && e.fees_usd >= 0 ? e.fees_usd : null,
      funding_fees_usd:
        typeof e.funding_fees_usd === "number" && e.funding_fees_usd >= 0
          ? e.funding_fees_usd
          : null,
      notes: typeof e.notes === "string" ? e.notes : null,
      pnl_usd: metrics.pnl_usd,
      r_multiple: metrics.r_multiple,
      created_at: createdAt,
      closed_at: exit != null ? createdAt : null,
      updated_at:
        typeof e.updated_at === "string" && !Number.isNaN(Date.parse(e.updated_at))
          ? e.updated_at
          : createdAt,
      deleted_at: null,
    });
    existing.add(id);
    report.added += 1;
  }
  if (report.added > 0) writeAll(userId, entries);
  return report;
}

// ---------- optional Supabase sync (browser anon client + RLS) ----------

export type JournalSyncStatus =
  | "anon" // not signed in — local only by design
  | "synced" // last sync round-trip succeeded
  | "unapplied" // trading_journal table missing (migration 0003 not applied)
  | "error"; // sync attempted but failed (offline etc.)

interface DbJournalRow {
  id: string;
  user_id: string;
  symbol: string;
  direction: string;
  status: string;
  entry_price: number | null;
  exit_price: number | null;
  stop_loss: number | null;
  position_size_usd: number | null;
  leverage: number | null;
  fees_usd: number | null;
  funding_fees_usd: number | null;
  realized_pnl_usd: number | null;
  r_multiple: number | null;
  notes: string | null;
  opened_at: string | null;
  closed_at: string | null;
  updated_at: string | null;
}

let tableAvailable: boolean | null | undefined; // undefined = not probed yet

function toDb(entry: JournalEntry, userId: string): DbJournalRow {
  return {
    id: entry.id,
    user_id: userId,
    symbol: entry.symbol,
    direction: entry.direction,
    status: entry.exit_price != null && entry.exit_price > 0 ? "CLOSED" : "OPEN",
    entry_price: entry.entry_price,
    exit_price: entry.exit_price,
    stop_loss: entry.stop_loss,
    position_size_usd: entry.size_usd,
    leverage: entry.leverage,
    fees_usd: entry.fees_usd ?? 0,
    funding_fees_usd: entry.funding_fees_usd ?? 0,
    realized_pnl_usd: entry.pnl_usd,
    r_multiple: entry.r_multiple,
    notes: entry.notes,
    opened_at: entry.created_at,
    closed_at: entry.closed_at,
    updated_at: entry.updated_at,
  };
}

function fromDb(row: DbJournalRow): JournalEntry {
  const closed = row.status === "CLOSED" && row.exit_price != null;
  return {
    id: row.id,
    symbol: row.symbol,
    direction: row.direction === "SHORT" ? "SHORT" : "LONG",
    entry_price: row.entry_price ?? 0,
    exit_price: closed ? row.exit_price : null,
    stop_loss: row.stop_loss,
    size_usd: row.position_size_usd,
    leverage: row.leverage,
    fees_usd: row.fees_usd,
    funding_fees_usd: row.funding_fees_usd,
    notes: row.notes,
    pnl_usd: row.realized_pnl_usd,
    r_multiple: row.r_multiple,
    created_at: row.opened_at ?? row.updated_at ?? new Date().toISOString(),
    closed_at: row.closed_at,
    updated_at: row.updated_at ?? row.opened_at ?? new Date().toISOString(),
    deleted_at: null,
  };
}

/**
 * Round-trip sync: pull remote rows, merge (newest `updated_at` wins), push
 * everything that differs, and propagate local tombstones as remote deletes.
 * Never destroys data: when in doubt both copies are kept (union by id).
 */
export async function syncJournal(
  userId: string,
  localEntries: JournalEntry[],
): Promise<{ status: JournalSyncStatus; entries: JournalEntry[] }> {
  const sb = await getSupabaseClient();
  if (!sb || !userId || userId === "anon") {
    return { status: "anon", entries: localEntries };
  }

  type SbClient = NonNullable<Awaited<ReturnType<typeof getSupabaseClient>>>;

  // Probe the table once per session (cheap; also detects a not-applied 0003).
  if (tableAvailable === undefined || tableAvailable === null) {
    const { error } = await (sb as SbClient)
      .from("trading_journal")
      .select("id")
      .limit(1);
    tableAvailable = !error;
  }
  if (!tableAvailable) {
    return { status: "unapplied", entries: localEntries };
  }

  try {
    const { data, error } = await (sb as SbClient)
      .from("trading_journal")
      .select("*")
      .eq("user_id", userId)
      .limit(1000);
    if (error) return { status: "error", entries: localEntries };
    const remoteRows = (data ?? []) as unknown as DbJournalRow[];

    const byId = new Map<string, JournalEntry>();
    for (const e of localEntries) byId.set(e.id, e);
    for (const r of remoteRows) {
      const remote = fromDb(r);
      const local = byId.get(remote.id);
      if (!local) {
        byId.set(remote.id, remote);
        continue;
      }
      // Last-write-wins on updated_at; local tombstone beats a stale remote row.
      if (local.deleted_at) continue;
      if (new Date(remote.updated_at) > new Date(local.updated_at)) {
        byId.set(remote.id, remote);
      }
    }

    // Propagate tombstones as remote deletes (best-effort, one round).
    const tombstones = localEntries.filter((e) => e.deleted_at);
    for (const t of tombstones) {
      const { error: delErr } = await (sb as SbClient)
        .from("trading_journal")
        .delete()
        .eq("id", t.id)
        .eq("user_id", userId);
      if (!delErr) byId.delete(t.id);
      else byId.set(t.id, t); // keep the tombstone locally to retry later
    }

    const merged = Array.from(byId.values());
    // Push rows whose remote copy is missing or older (upsert is idempotent).
    const toPush = merged.filter((e) => {
      if (e.deleted_at) return false;
      const remote = remoteRows.find((r) => r.id === e.id);
      return !remote || new Date(e.updated_at) > new Date(remote.updated_at ?? "");
    });
    if (toPush.length > 0) {
      const { error: upErr } = await (sb as SbClient)
        .from("trading_journal")
        .upsert(toPush.map((e) => toDb(e, userId)), { onConflict: "id" });
      if (upErr) return { status: "error", entries: merged };
    }

    writeAll(userId, merged);
    return { status: "synced", entries: merged };
  } catch {
    return { status: "error", entries: localEntries };
  }
}
