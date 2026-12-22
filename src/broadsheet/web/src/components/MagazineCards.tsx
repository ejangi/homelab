import { Lock } from "lucide-react";
import React from "react";
import {
  formatRelativeTime,
  type ArticleSummaryDto,
  type MagazineBlockDto,
} from "../api/client";
import { BookmarkButton, FeedbackButtons } from "./FeedbackButtons";
import { PublisherMark } from "./PublisherMark";

interface CardActionsProps {
  article: ArticleSummaryDto;
  onOpen: (a: ArticleSummaryDto) => void;
  onFeedback: (a: ArticleSummaryDto, value: number) => void;
  onBookmark: (a: ArticleSummaryDto) => void;
}

const ClusterSiblings: React.FC<{
  article: ArticleSummaryDto;
  onLight?: boolean;
  onOpenId: (id: string) => void;
}> = ({ article, onLight = false, onOpenId }) => {
  if (!article.cluster_siblings || article.cluster_siblings.length === 0) return null;
  return (
    <div
      className={`cluster-siblings ${onLight ? "on-light" : ""}`}
      onClick={(e) => e.stopPropagation()}
    >
      {article.cluster_siblings.slice(0, 3).map((sib) => (
        <button
          key={sib.article_id}
          type="button"
          className="btn-ghost sibling-link"
          style={{ textAlign: "left", color: "inherit", padding: "2px 0" }}
          onClick={() => onOpenId(sib.article_id)}
        >
          <strong>{sib.feed_title}:</strong>
          <span>{sib.title}</span>
        </button>
      ))}
    </div>
  );
};

function cleanPreviewText(raw: string | null | undefined, maxLen = 220): string | null {
  if (!raw) return null;
  const withoutBlocks = raw
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, " ");
  let text = withoutBlocks;
  if (/<[a-z][\s\S]*?>/i.test(withoutBlocks) || /&[#a-z0-9]+;/i.test(withoutBlocks)) {
    const doc = new DOMParser().parseFromString(withoutBlocks, "text/html");
    text = doc.body.textContent || "";
  }
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return null;
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen).replace(/\s+\S*$/, "").trimEnd()}…`;
}

export const MagazineBlockView: React.FC<{
  block: MagazineBlockDto;
  onOpen: (a: ArticleSummaryDto) => void;
  onOpenId: (id: string) => void;
  onFeedback: (a: ArticleSummaryDto, value: number) => void;
  onBookmark: (a: ArticleSummaryDto) => void;
}> = ({ block, onOpen, onOpenId, onFeedback, onBookmark }) => {
  if (block.block_type === "hero_full" && block.articles[0]) {
    const a = block.articles[0];
    return (
      <article className="hero-card" onClick={() => onOpen(a)}>
        {a.image_url && <img className="hero-bg" src={a.image_url} alt={a.title} />}
        <div className="hero-scrim" />
        <div className="hero-content">
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <PublisherMark
              title={a.feed_title}
              logoUrl={a.feed_logo_url}
              logoFormat={a.feed_logo_format}
              onDark
            />
            {a.reason_badge && <span className="badge badge-dark">{a.reason_badge}</span>}
            {a.is_paywalled && (
              <span className="badge badge-dark">
                <Lock size={11} style={{ marginRight: 4 }} />
                Subscriber
              </span>
            )}
          </div>
          <h2 className="hero-title">{a.title}</h2>
          {cleanPreviewText(a.editorial_blurb || a.summary_raw, 240) && (
            <p className="hero-blurb">
              {cleanPreviewText(a.editorial_blurb || a.summary_raw, 240)}
            </p>
          )}
          <div className="card-meta card-meta-on-dark" onClick={(e) => e.stopPropagation()}>
            <span style={{ display: "inline-flex", gap: 12, alignItems: "center" }}>
              <span>{formatRelativeTime(a.published_at)}</span>
              <span>{Math.max(1, Math.round(a.expected_read_seconds / 60))} min read</span>
            </span>
            <span className="card-meta-actions">
              <FeedbackButtons
                variant="compact"
                size={15}
                value={a.explicit_feedback}
                onThumbsUp={() => onFeedback(a, a.explicit_feedback > 0 ? 0 : 2)}
                onThumbsDown={() => onFeedback(a, a.explicit_feedback < 0 ? 0 : -2)}
              />
              <BookmarkButton
                variant="compact"
                size={15}
                bookmarked={Boolean(a.bookmarked_at)}
                onToggle={() => onBookmark(a)}
              />
            </span>
          </div>
          <ClusterSiblings article={a} onOpenId={onOpenId} />
        </div>
      </article>
    );
  }

  if (block.block_type === "grid_pair") {
    return (
      <div className="grid-pair">
        {block.articles.map((a) => (
          <EditorialCard
            key={a.id}
            article={a}
            onOpen={onOpen}
            onFeedback={onFeedback}
            onBookmark={onBookmark}
          />
        ))}
      </div>
    );
  }

  if (block.block_type === "editorial_highlight" && block.articles[0]) {
    const a = block.articles[0];
    const bg = a.feed_brand_color_hex || "var(--brand-fallback)";
    return (
      <article
        className="highlight-card"
        style={{ background: bg }}
        onClick={() => onOpen(a)}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <PublisherMark
            title={a.feed_title}
            logoUrl={a.feed_logo_url}
            logoFormat={a.feed_logo_format}
            onDark
          />
          {a.reason_badge && <span className="badge badge-dark">{a.reason_badge}</span>}
        </div>
        <h3 className="card-title">{a.title}</h3>
        {cleanPreviewText(a.editorial_blurb || a.summary_raw, 260) && (
          <p className="card-blurb">
            {cleanPreviewText(a.editorial_blurb || a.summary_raw, 260)}
          </p>
        )}
        <div className="card-meta card-meta-on-dark" onClick={(e) => e.stopPropagation()}>
          <span>
            {formatRelativeTime(a.published_at)} · {Math.max(1, Math.round(a.expected_read_seconds / 60))} min read
          </span>
          <span className="card-meta-actions">
            <FeedbackButtons
              variant="compact"
              size={15}
              value={a.explicit_feedback}
              onThumbsUp={() => onFeedback(a, a.explicit_feedback > 0 ? 0 : 2)}
              onThumbsDown={() => onFeedback(a, a.explicit_feedback < 0 ? 0 : -2)}
            />
            <BookmarkButton
              variant="compact"
              size={15}
              bookmarked={Boolean(a.bookmarked_at)}
              onToggle={() => onBookmark(a)}
            />
          </span>
        </div>
        <ClusterSiblings article={a} onOpenId={onOpenId} />
      </article>
    );
  }

  return (
    <div className="compact-list">
      {block.articles.map((a) => (
        <CompactArticleRow
          key={a.id}
          article={a}
          onOpen={onOpen}
          onFeedback={onFeedback}
          onBookmark={onBookmark}
        />
      ))}
    </div>
  );
};

export const EditorialCard: React.FC<CardActionsProps> = ({
  article: a,
  onOpen,
  onFeedback,
  onBookmark,
}) => (
  <article className="editorial-card" onClick={() => onOpen(a)}>
    {a.image_url && (
      <div className="card-image-wrap">
        <img src={a.image_url} alt={a.title} loading="lazy" />
      </div>
    )}
    <div className="card-body">
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
        <PublisherMark
          title={a.feed_title}
          logoUrl={a.feed_logo_url}
          logoFormat={a.feed_logo_format}
        />
        {a.topics[0] && <span className="badge">{a.topics[0]}</span>}
        {a.is_paywalled && <Lock size={13} color="var(--text-muted)" />}
      </div>
      <h3 className="card-title">{a.title}</h3>
      {cleanPreviewText(a.editorial_blurb || a.summary_raw, 180) && (
        <p className="card-blurb">
          {cleanPreviewText(a.editorial_blurb || a.summary_raw, 180)}
        </p>
      )}
      <div className="card-meta" onClick={(e) => e.stopPropagation()}>
        <span>
          {formatRelativeTime(a.published_at)} · {Math.max(1, Math.round(a.expected_read_seconds / 60))}m
        </span>
        <span style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
          <FeedbackButtons
            variant="compact"
            size={15}
            value={a.explicit_feedback}
            onThumbsUp={() => onFeedback(a, a.explicit_feedback > 0 ? 0 : 2)}
            onThumbsDown={() => onFeedback(a, a.explicit_feedback < 0 ? 0 : -2)}
          />
          <BookmarkButton
            variant="compact"
            size={15}
            bookmarked={Boolean(a.bookmarked_at)}
            onToggle={() => onBookmark(a)}
          />
        </span>
      </div>
    </div>
  </article>
);

export const CompactArticleRow: React.FC<CardActionsProps> = ({
  article: a,
  onOpen,
  onFeedback,
  onBookmark,
}) => (
  <div className="compact-row" onClick={() => onOpen(a)}>
    <div style={{ flex: 1, minWidth: 0 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
        <PublisherMark
          title={a.feed_title}
          logoUrl={a.feed_logo_url}
          logoFormat={a.feed_logo_format}
        />
        {a.topics[0] && <span className="badge">{a.topics[0]}</span>}
        {a.is_paywalled && <Lock size={12} color="var(--text-muted)" />}
      </div>
      <div
        style={{
          fontFamily: "var(--serif)",
          fontWeight: 700,
          fontSize: "1.08rem",
          lineHeight: 1.3,
          opacity: a.read_at ? 0.65 : 1,
        }}
      >
        {a.title}
      </div>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          marginTop: 10,
          fontSize: "0.78rem",
          color: "var(--text-muted)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <span>{formatRelativeTime(a.published_at)}</span>
        <span>{Math.max(1, Math.round(a.expected_read_seconds / 60))} min</span>
        <FeedbackButtons
          variant="compact"
          size={14}
          value={a.explicit_feedback}
          onThumbsUp={() => onFeedback(a, a.explicit_feedback > 0 ? 0 : 2)}
          onThumbsDown={() => onFeedback(a, a.explicit_feedback < 0 ? 0 : -2)}
        />
        <BookmarkButton
          variant="compact"
          size={14}
          bookmarked={Boolean(a.bookmarked_at)}
          onToggle={() => onBookmark(a)}
        />
      </div>
    </div>
    {a.image_url && <img className="compact-thumb" src={a.image_url} alt={a.title} loading="lazy" />}
  </div>
);
