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
} from "lucide-react";
import { api } from "@/lib/api";

const NAV_ITEMS = [
  { href: "/", label: "Dashboard", icon: LayoutDashboard },
  { href: "/scanner", label: "Scanner", icon: Radar },
  { href: "/signals", label: "Signals", icon: Signal },
  { href: "/news", label: "News", icon: Newspaper },
];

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

function NavLinks({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  return (
    <nav className="flex items-center gap-1" aria-label="Primary">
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
              "inline-flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium transition-colors",
              active
                ? "bg-primary/15 text-primary"
                : "text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
            aria-current={active ? "page" : undefined}
          >
            <Icon className="size-4" aria-hidden="true" />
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
          <span className="hidden sm:flex flex-col leading-none">
            <span className="text-sm font-semibold tracking-tight">
              MarketPlus
            </span>
            <span className="text-[10px] uppercase tracking-wider text-muted-foreground">
              Smart Crypto Market Intelligence
            </span>
          </span>
        </Link>

        {/* Desktop nav */}
        <div className="hidden md:flex md:items-center md:gap-1">
          <NavLinks />
        </div>

        {/* Right side: live status (desktop) + mobile menu */}
        <div className="flex items-center gap-2">
          <LiveStatusBadge />

          {/* Mobile menu */}
          <Sheet open={open} onOpenChange={setOpen}>
            <SheetTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="md:hidden"
                aria-label="Open navigation menu"
              >
                <Menu className="size-5" />
              </Button>
            </SheetTrigger>
            <SheetContent side="left" className="w-72 bg-background">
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
              <div className="mt-4 flex flex-col gap-1 px-2">
                <NavLinks onNavigate={() => setOpen(false)} />
              </div>
            </SheetContent>
          </Sheet>
        </div>
      </div>
    </header>
  );
}
