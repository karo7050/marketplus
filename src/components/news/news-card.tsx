"use client";

import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import {
  ArrowUpRight,
  ArrowDownRight,
  Minus,
  ExternalLink,
  Flame,
  AlertTriangle,
  Info,
  Languages,
} from "lucide-react";
import type { NewsItem } from "@/types";
import type { NewsLang } from "@/hooks/use-news-language";
import { timeAgo, parseListField } from "@/lib/format";

const IMPACT_META: Record<
  string,
  { tone: string; icon: typeof Flame }
> = {
  HIGH: { tone: "bg-short text-short border-short", icon: Flame },
  MEDIUM: {
    tone: "bg-amber-500/15 text-amber-400 border-amber-500/30",
    icon: AlertTriangle,
  },
  LOW: { tone: "bg-muted text-muted-foreground border-border", icon: Info },
};

const DIRECTION_META: Record<
  string,
  { tone: string; label: string; icon: typeof ArrowUpRight }
> = {
  BULLISH: { tone: "text-long", label: "Bullish", icon: ArrowUpRight },
  BEARISH: { tone: "text-short", label: "Bearish", icon: ArrowDownRight },
  NEUTRAL: { tone: "text-muted-foreground", label: "Neutral", icon: Minus },
};

export function NewsCard({
  item,
  lang = "en",
}: {
  item: NewsItem;
  lang?: NewsLang;
}) {
  const direction = (item.direction || "neutral").toUpperCase();
  const impact = (item.impact || "LOW").toUpperCase();
  const impactMeta = IMPACT_META[impact] || IMPACT_META.LOW;
  const dirMeta =
    DIRECTION_META[direction] || DIRECTION_META.NEUTRAL;
  const ImpactIcon = impactMeta.icon;
  const DirIcon = dirMeta.icon;
  const keywords = parseListField(item.keywords);

  // Bilingual display. In FA mode the Persian title leads (RTL) and the English
  // original becomes the secondary line. When no Persian translation exists we
  // honestly fall back to the English title with an explicit "FA unavailable"
  // tag instead of pretending a translation is shown.
  const faTitle = (item.title_fa || "").trim();
  const enTitle = item.title;
  const faMode = lang === "fa";
  const primaryTitle = faMode && faTitle ? faTitle : enTitle;
  const secondaryTitle = faMode && faTitle ? enTitle : faMode ? null : faTitle;
  const showFaUnavailable = faMode && !faTitle;

  // Without a link the card is plain content: non-interactive (no hover
  // state, no pointer cursor, no title color shift). With a link it keeps
  // the clickable look.
  const hasLink = typeof item.link === "string" && item.link.length > 0;
  const Wrapper = (hasLink ? "a" : "div") as "a" | "div";
  const wrapperProps = hasLink
    ? {
        href: item.link as string,
        target: "_blank" as const,
        rel: "noopener noreferrer" as const,
      }
    : {};

  return (
    <Wrapper
      {...wrapperProps}
      className={cn(
        "group flex flex-col gap-3 rounded-lg border border-border bg-card p-4 transition-colors",
        hasLink && "cursor-pointer hover:bg-accent/40",
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Badge
            variant="outline"
            className={cn("border-transparent uppercase", impactMeta.tone)}
          >
            <ImpactIcon className="size-3" aria-hidden="true" />
            {impact}
          </Badge>
          <span
            className={cn(
              "inline-flex items-center gap-1 text-xs font-semibold uppercase",
              dirMeta.tone,
            )}
          >
            <DirIcon className="size-3.5" aria-hidden="true" />
            {dirMeta.label}
          </span>
        </div>
        <span className="text-[11px] text-muted-foreground">
          {timeAgo(item.published_at || item.created_at)}
        </span>
      </div>

      <div className="space-y-1">
        <h3
          className={cn(
            "text-sm font-semibold leading-snug text-foreground",
            hasLink && "group-hover:text-primary",
            faMode && faTitle && "text-[13px] leading-relaxed",
          )}
          dir={faMode && faTitle ? "rtl" : undefined}
          lang={faMode && faTitle ? "fa" : undefined}
        >
          {primaryTitle}
        </h3>
        {secondaryTitle && (
          <p
            className="text-xs leading-snug text-muted-foreground"
            dir={faMode ? "ltr" : "rtl"}
            lang={faMode ? "en" : "fa"}
          >
            {secondaryTitle}
          </p>
        )}
        {showFaUnavailable && (
          <span className="inline-flex items-center gap-1 rounded border border-border bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
            <Languages className="size-3" aria-hidden="true" />
            FA unavailable
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
        {item.source && (
          <span className="rounded bg-secondary px-1.5 py-0.5 font-medium">
            {item.source}
          </span>
        )}
        {keywords.slice(0, 4).map((k, i) => (
          <span
            key={i}
            className="rounded border border-border px-1.5 py-0.5"
          >
            #{k}
          </span>
        ))}
        {item.link && (
          <span className="ml-auto inline-flex items-center gap-0.5 text-primary opacity-0 transition-opacity group-hover:opacity-100">
            Read
            <ExternalLink className="size-3" aria-hidden="true" />
          </span>
        )}
      </div>
    </Wrapper>
  );
}
