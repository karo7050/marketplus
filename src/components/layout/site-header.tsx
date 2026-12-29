"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import {
  LayoutDashboard,
  Radar,
  Signal,
  Newspaper,
  Menu,
  Activity,
  Eye,
  NotebookPen,
  Bot,
  Search,
  Settings as SettingsIcon,
  LogIn,
  LogOut,
  ChevronDown,
} from "lucide-react";
import { api, ApiError } from "@/lib/api";
import { formatPrice, formatPercent, baseSymbol } from "@/lib/format";
import type { CoinRow } from "@/types";
import { useRouter } from "next/navigation";
import { useAuth } from "@/components/auth/auth-provider";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

const NAV_ITEMS = [
  { href: "/", label: "Dashboard", icon: LayoutDashboard },
  { href: "/scanner", label: "Scanner", icon: Radar },
  { href: "/signals", label: "Signals", icon: Signal },
  { href: "/watchlist", label: "Watchlist", icon: Eye },
  { href: "/journal", label: "Journal", icon: NotebookPen },
  { href: "/agents", label: "Agents", icon: Bot },
  { href: "/news", label: "News", icon: Newspaper },
  { href: "/settings", label: "Settings", icon: SettingsIcon },
];

/**
 * Global coin search — one shared coins request, client-side filtering over
 * symbol + name, keyboard navigation (Enter = top match, / focuses).
 * variant "desktop" renders hidden on mobile (the header copy); variant
 * "sheet" renders full-width inside the mobile navigation drawer so mobile
 * users can search coins too.
 */
function GlobalSearch({
  variant = "desktop",
  onNavigate,
}: {
  variant?: "desktop" | "sheet";
  onNavigate?: () => void;
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [coins, setCoins] = useState<CoinRow[] | null>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const loadingRef = useRef(false);

  const ensureCoins = useCallback(async () => {
    if (coins || loadingRef.current) return;
    loadingRef.current = true;
    try {
      const data = await api.coins();
      setCoins(data.coins);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Search unavailable");
    } finally {
      loadingRef.current = false;
    }
  }, [coins]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "/" && document.activeElement?.tagName !== "INPUT") {
        e.preventDefault();
        inputRef.current?.focus();
        setOpen(true);
        void ensureCoins();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ensureCoins]);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onClick);
    return () => window.removeEventListener("mousedown", onClick);
  }, []);

  const q = query.trim().toLowerCase();
  const matches: CoinRow[] =
    !coins || !q
      ? []
      : coins
          .filter(
            (c) =>
              c.symbol.toLowerCase().includes(q) ||
              (c.name || "").toLowerCase().includes(q),
          )
          .slice(0, 8);

  const go = (symbol: string) => {
    setOpen(false);
    setQuery("");
    onNavigate?.();
    // Coins from the universe table carry pair suffixes (LINK/USDT) while
    // the coin page route is single-segment — normalize to the base symbol
    // so search navigation never lands on a 404.
    router.push(`/coin/${encodeURIComponent(baseSymbol(symbol))}`);
  };

  return (
    <div
      ref={boxRef}
      className={cn(
        "relative",
        variant === "desktop" && "hidden md:block",
        variant === "sheet" && "px-2",
      )}
    >
      <Search
        className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
        aria-hidden="true"
      />
      <input
        ref={inputRef}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
          setActive(0);
          void ensureCoins();
        }}
        onFocus={() => {
          setOpen(true);
          void ensureCoins();
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((i) => Math.min(i + 1, matches.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((i) => Math.max(i - 1, 0));
          } else if (e.key === "Enter") {
            if (matches[active]) go(matches[active].symbol);
          } else if (e.key === "Escape") {
            setOpen(false);
          }
        }}
        placeholder="Search coins… (/)"
        aria-label="Search coins"
        className={cn(
          "h-9 rounded-md border border-border bg-card pl-8 pr-3 text-sm outline-none transition-colors placeholder:text-muted-foreground focus:border-primary/60",
          variant === "desktop" && "w-56 lg:w-64",
          variant === "sheet" && "w-full",
        )}
      />
      {open && (query.trim() || error) && (
        <div className="absolute left-0 right-0 top-10 z-50 overflow-hidden rounded-md border border-border bg-popover shadow-lg">
          {error ? (
            <p className="px-3 py-2 text-xs text-short">{error}</p>
          ) : !coins ? (
            <p className="px-3 py-2 text-xs text-muted-foreground">Loading…</p>
          ) : matches.length === 0 ? (
            <p className="px-3 py-2 text-xs text-muted-foreground">
              No coin matches “{query.trim()}”
            </p>
          ) : (
            <ul className="max-h-80 overflow-y-auto">
              {matches.map((c, i) => (
                <li key={c.symbol}>
                  <button
                    type="button"
                    onMouseEnter={() => setActive(i)}
                    onClick={() => go(c.symbol)}
                    className={cn(
                      "flex w-full items-center gap-2 px-3 py-2 text-left text-sm",
                      i === active ? "bg-accent" : "",
                    )}
                  >
                    <span className="font-semibold">{c.symbol}</span>
                    <span className="truncate text-xs text-muted-foreground">
                      {c.name || "—"}
                    </span>
                    <span className="ml-auto flex items-center gap-2">
                      {c.price != null && (
                        <span className="font-mono text-xs tabular-nums">
                          ${formatPrice(c.price)}
                        </span>
                      )}
                      {c.change_24h != null && (
                        <span
                          className={cn(
                            "font-mono text-[10px] tabular-nums",
                            c.change_24h >= 0 ? "text-long" : "text-short",
                          )}
                        >
                          {formatPercent(c.change_24h)}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Header auth area — honest states only:
 *   loading/unavailable -> renders nothing (no dead UI)
 *   anon -> Sign in button
 *   authed -> email + dropdown (Settings / Sign out everywhere)
 */
function UserMenu() {
  const { status, me, signOutAll } = useAuth();
  const router = useRouter();

  if (status === "loading" || status === "unavailable") return null;

  if (status === "anon") {
    return (
      <Button asChild variant="outline" size="sm" className="min-h-9">
        <Link href="/login" aria-label="Sign in">
          <LogIn className="size-4" aria-hidden="true" />
          <span className="hidden sm:inline">Sign in</span>
        </Link>
      </Button>
    );
  }

  const email = me?.user.email ?? "account";
  const role = me?.profile?.role ?? "USER";

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="max-w-[180px] gap-1.5"
          aria-label="Account menu"
        >
          <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary/20 text-[10px] font-bold text-primary">
            {email.slice(0, 1).toUpperCase()}
          </span>
          <span className="hidden max-w-[110px] truncate sm:inline">{email}</span>
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel>
          <span className="block truncate">{email}</span>
          <span className="text-xs font-normal text-muted-foreground">
            Role: {role}
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => router.push("/settings")}>
          <SettingsIcon className="mr-2 size-4" aria-hidden="true" />
          Settings
        </DropdownMenuItem>
        <DropdownMenuItem
          variant="destructive"
          onClick={() => void signOutAll()}
        >
          <LogOut className="mr-2 size-4" aria-hidden="true" />
          Sign out everywhere
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Real connection status polled from /api/v1/health every 60s.
 * ok -> LIVE (green) / degraded -> DEGRADED (amber) / fetch failure -> OFFLINE (red).
 * Neutral "..." state only shows until the first poll resolves.
 */
type LiveStatus = "ok" | "degraded" | "offline" | null;

const LIVE_META: Record<
  Exclude<LiveStatus, null>,
  { label: string; dot: string; text: string }
> = {
  ok: { label: "LIVE", dot: "bg-long", text: "text-long" },
  degraded: { label: "DEGRADED", dot: "bg-amber-400", text: "text-amber-400" },
  offline: { label: "OFFLINE", dot: "bg-destructive", text: "text-destructive" },
};

function LiveStatusBadge() {
  const [status, setStatus] = useState<LiveStatus>(null);
  const mountedRef = useRef(true);

  const poll = useCallback(async () => {
    try {
      const health = await api.health();
      if (!mountedRef.current) return;
      setStatus(health.status === "ok" ? "ok" : "degraded");
    } catch {
      if (!mountedRef.current) return;
      setStatus("offline");
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    // Defer the first poll to a macrotask so the effect body stays
    // setState-free (react-hooks/set-state-in-effect).
    const first = setTimeout(() => void poll(), 0);
    const t = setInterval(() => void poll(), 60_000);
    return () => {
      mountedRef.current = false;
      clearTimeout(first);
      clearInterval(t);
    };
  }, [poll]);

  const meta = status ? LIVE_META[status] : null;

  return (
    <span
      className="hidden lg:inline-flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs"
      role="status"
      aria-live="polite"
      title="API health — polled every 60s"
    >
      <span
        className={cn(
          "size-1.5 rounded-full animate-pulse",
          meta ? meta.dot : "bg-muted-foreground",
        )}
        aria-hidden="true"
      />
      <span className={cn("font-medium", meta ? meta.text : "text-muted-foreground")}>
        {meta ? meta.label : "\u2026"}
      </span>
    </span>
  );
}

function NavLinks({
  onNavigate,
  variant = "desktop",
}: {
  onNavigate?: () => void;
  variant?: "desktop" | "sheet";
}) {
  const pathname = usePathname();
  return (
    <nav
      className={cn(
        // "sheet": vertical stack — a horizontal row of 8 links cannot fit a
        // 288px drawer (only the first two were reachable — critical bug).
        variant === "sheet" ? "flex flex-col gap-1" : "flex items-center gap-1",
      )}
      aria-label="Primary"
    >
      {NAV_ITEMS.map((item) => {
        const Icon = item.icon;
        const active =
          item.href === "/"
            ? pathname === "/"
            : pathname?.startsWith(item.href);
        return (
          <Link
            key={item.href}
            href={item.href}
            onClick={onNavigate}
            className={cn(
              "rounded-md font-medium transition-colors",
              variant === "sheet"
                ? // >=44px touch targets, full-width rows
                  "flex min-h-11 items-center gap-3 px-3 text-sm"
                : "inline-flex items-center gap-2 px-3 py-2 text-sm",
              active
                ? "bg-primary/15 text-primary"
                : "text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
            aria-current={active ? "page" : undefined}
          >
            <Icon className="size-4 shrink-0" aria-hidden="true" />
            <span>{item.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}

export function SiteHeader() {
  const [open, setOpen] = useState(false);

  return (
    <header className="sticky top-0 z-40 w-full border-b border-border bg-background/85 backdrop-blur supports-[backdrop-filter]:bg-background/70">
      <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6">
        {/* Brand */}
        <Link
          href="/"
          className="flex items-center gap-2.5 shrink-0"
          aria-label="MarketPlus home"
        >
          <span className="flex size-8 items-center justify-center rounded-md bg-primary text-primary-foreground">
            <Activity className="size-5" aria-hidden="true" />
          </span>
          <span className="hidden lg:flex flex-col leading-none">
            <span className="text-sm font-semibold tracking-tight">
              MarketPlus
            </span>
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
              Smart Crypto Market Intelligence
            </span>
          </span>
        </Link>

        {/* Global search (desktop) */}
        <GlobalSearch />

        {/* Desktop nav — lg+ only (768-1024px overflowed the header) */}
        <div className="hidden lg:flex lg:items-center lg:gap-1">
          <NavLinks />
        </div>

        {/* Right side: live status (desktop) + auth + mobile menu */}
        <div className="flex items-center gap-2">
          <LiveStatusBadge />
          <UserMenu />

          {/* Mobile menu */}
          <Sheet open={open} onOpenChange={setOpen}>
            <SheetTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="size-10 lg:hidden"
                aria-label="Open navigation menu"
              >
                <Menu className="size-5" />
              </Button>
            </SheetTrigger>
            <SheetContent
              side="left"
              className="w-72 max-w-[85vw] overflow-y-auto bg-background"
            >
              <SheetHeader>
                <SheetTitle className="flex items-center gap-2 text-left">
                  <span className="flex size-7 items-center justify-center rounded-md bg-primary text-primary-foreground">
                    <Activity className="size-4" aria-hidden="true" />
                  </span>
                  <span className="flex flex-col leading-none">
                    MarketPlus
                    <span className="mt-1 text-[9px] font-normal uppercase tracking-wider text-muted-foreground">
                      Smart Crypto Market Intelligence
                    </span>
                  </span>
                </SheetTitle>
              </SheetHeader>
              <div className="mt-2">
                {/* Mobile coin search — desktop-only search left mobile users
                    without any way to find a coin (bug fix). */}
                <GlobalSearch
                  variant="sheet"
                  onNavigate={() => setOpen(false)}
                />
              </div>
              <nav className="mt-4 flex flex-col gap-1 px-2 pb-6" aria-label="Mobile">
                <NavLinks variant="sheet" onNavigate={() => setOpen(false)} />
              </nav>
            </SheetContent>
          </Sheet>
        </div>
      </div>
    </header>
  );
}
