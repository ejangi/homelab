import { RefreshCw } from "lucide-react";
import React, { useEffect, useMemo, useRef } from "react";
import type { ArticleSummaryDto, MagazineBlockDto } from "../api/client";
import { MagazineBlockView } from "./MagazineCards";

function formatBrisbaneDayLabel(iso: string): string {
  const fmt = new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Brisbane",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const d = new Date(iso);
  const now = new Date();
  const yest = new Date(now.getTime() - 86_400_000);
  const key = fmt.format(d);
  if (key === fmt.format(now)) return "Today";
  if (key === fmt.format(yest)) return "Yesterday";
  return new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Brisbane",
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(d);
}

/**
 * Weaves feature/highlight magazine blocks into a strict reverse-chronological list
 * without ever reordering timestamps, inserting Brisbane day dividers when dates change.
 */
export function composeEditorialBlocks(articles: ArticleSummaryDto[]): MagazineBlockDto[] {
  const blocks: MagazineBlockDto[] = [];
  let i = 0;
  let compactBuf: ArticleSummaryDto[] = [];
  let compactDay: string | null = null;
  let sinceFeature = 0;

  const flushCompact = () => {
    if (compactBuf.length > 0) {
      blocks.push({
        block_type: "compact_list",
        section_title: compactDay,
        articles: compactBuf,
      });
      compactBuf = [];
    }
  };

  while (i < articles.length) {
    const a = articles[i];
    const day = formatBrisbaneDayLabel(a.published_at);

    if (compactBuf.length > 0 && compactDay !== day) {
      flushCompact();
    }

    const isLead = i === 0;
    const dueForFeature = isLead || sinceFeature >= 4;

    // 1) Hero feature for the lead visual story or periodic high-impact stories
    if (
      (isLead || sinceFeature >= 8) &&
      a.hero_image_eligible &&
      Boolean(a.image_url) &&
      (isLead || a.importance_score >= 6 || sinceFeature >= 10)
    ) {
      flushCompact();
      blocks.push({
        block_type: "hero_full",
        section_title: day,
        articles: [a],
      });
      i += 1;
      sinceFeature = 0;
      continue;
    }

    // 2) Side-by-side grid pair when two consecutive stories on the same day have good images
    if (
      dueForFeature &&
      i + 1 < articles.length &&
      a.image_url &&
      (a.image_width ?? 400) >= 400 &&
      articles[i + 1].image_url &&
      (articles[i + 1].image_width ?? 400) >= 400 &&
      formatBrisbaneDayLabel(articles[i + 1].published_at) === day
    ) {
      flushCompact();
      blocks.push({
        block_type: "grid_pair",
        section_title: day,
        articles: [a, articles[i + 1]],
      });
      i += 2;
      sinceFeature = 0;
      continue;
    }

    // 3) Editorial highlight card for a strong image-less story
    if (
      dueForFeature &&
      !a.image_url &&
      Boolean(a.editorial_blurb || a.summary_raw)
    ) {
      flushCompact();
      blocks.push({
        block_type: "editorial_highlight",
        section_title: day,
        articles: [a],
      });
      i += 1;
      sinceFeature = 0;
      continue;
    }

    // 4) Compact row (batched in even pairs of 4 for clean 2-up desktop grids)
    compactDay = day;
    compactBuf.push(a);
    sinceFeature += 1;
    i += 1;
    if (compactBuf.length >= 4) {
      flushCompact();
    }
  }

  flushCompact();
  return blocks;
}

interface EditorialStreamProps {
  articles: ArticleSummaryDto[];
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
  onOpen: (a: ArticleSummaryDto) => void;
  onOpenId: (id: string) => void;
  onFeedback: (a: ArticleSummaryDto, value: number) => void;
  onBookmark: (a: ArticleSummaryDto) => void;
  endLabel: string;
  showDayDividers?: boolean;
}

export const EditorialStream: React.FC<EditorialStreamProps> = ({
  articles,
  hasMore,
  loadingMore,
  onLoadMore,
  onOpen,
  onOpenId,
  onFeedback,
  onBookmark,
  endLabel,
  showDayDividers = true,
}) => {
  const sentinelRef = useRef<HTMLDivElement>(null);
  const blocks = useMemo(() => composeEditorialBlocks(articles), [articles]);

  useEffect(() => {
    if (!hasMore) return;
    const el = sentinelRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          onLoadMore();
        }
      },
      { rootMargin: "400px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasMore, onLoadMore]);

  return (
    <div className="magazine-stack">
      {blocks.map((block, idx) => {
        const prevDay = idx > 0 ? blocks[idx - 1].section_title : null;
        const showDivider =
          showDayDividers &&
          idx > 0 &&
          Boolean(block.section_title) &&
          block.section_title !== prevDay;
        return (
          <div key={`stream-${block.block_type}-${idx}`} className="today-block-wrap">
            {showDivider && (
              <div className="today-section-divider">
                <h2 className="today-section-title">{block.section_title}</h2>
              </div>
            )}
            <MagazineBlockView
              block={block}
              onOpen={onOpen}
              onOpenId={onOpenId}
              onFeedback={onFeedback}
              onBookmark={onBookmark}
            />
          </div>
        );
      })}

      <div ref={sentinelRef} className="chrono-footer">
        {loadingMore ? (
          <span className="loading-banner">
            <RefreshCw size={15} className="spin" /> Loading earlier stories…
          </span>
        ) : hasMore ? (
          <button type="button" className="btn" onClick={onLoadMore}>
            Load earlier stories
          </button>
        ) : articles.length > 0 ? (
          <span className="chrono-end-label">
            {endLabel} · {articles.length} stories loaded
          </span>
        ) : null}
      </div>
    </div>
  );
};
