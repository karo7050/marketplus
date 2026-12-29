import Link from "next/link";
import { Activity } from "lucide-react";

export function SiteFooter() {
  return (
    <footer className="mt-auto border-t border-border bg-background/60">
      <div className="mx-auto flex max-w-7xl flex-col items-center justify-between gap-3 px-4 py-5 text-xs text-muted-foreground sm:flex-row sm:px-6">
        <div className="flex items-center gap-2">
          <span className="flex size-5 items-center justify-center rounded bg-primary/15 text-primary">
            <Activity className="size-3.5" aria-hidden="true" />
          </span>
          <span>
            <span className="font-medium text-foreground">MarketPlus</span>{" "}
            <span className="hidden sm:inline">
              Smart Crypto Market Intelligence
            </span>
          </span>
        </div>
        <p className="text-center sm:text-right">
          For educational and research purposes only. Not financial advice.
        </p>
        <nav className="flex flex-wrap items-center justify-center gap-1" aria-label="Footer">
          {[
            { href: "/scanner", label: "Scanner" },
            { href: "/signals", label: "Signals" },
            { href: "/news", label: "News" },
          ].map((l) => (
            <Link
              key={l.href}
              href={l.href}
              className="rounded px-3 py-2 hover:bg-accent hover:text-foreground"
            >
              {l.label}
            </Link>
          ))}
        </nav>
      </div>
    </footer>
  );
}
