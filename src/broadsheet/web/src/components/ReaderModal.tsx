import DOMPurify from "dompurify";
import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  ListChecks,
  Lock,
  Share2,
  X,
} from "lucide-react";
import React, { useEffect, useRef, useState } from "react";
import {
  api,
  formatRelativeTime,
  newEventId,
  type ArticleDetailDto,
} from "../api/client";
import { BookmarkButton, FeedbackButtons } from "./FeedbackButtons";
import { PublisherMark } from "./PublisherMark";
import { trackExternalReadStart } from "../utils/externalReadTracker";

export interface ReaderPrefs {
  theme: "light" | "sepia" | "dark";
  fontSize: number;
}

interface Props {
  articleId: string;
  readerPrefs: ReaderPrefs;
  prevArticleId?: string | null;
  nextArticleId?: string | null;
  onClose: () => void;
  onOpenArticle: (id: string) => void;
  onNavigateArticle?: (id: string) => void;
  onStateChanged: () => void;
}

const FOLLOW_HREF_RE =
  /news\.google\.com\/publications|apple\.news\/|flipboard\.com\/@|twitter\.com\/intent|x\.com\/intent|facebook\.com\/sharer|linkedin\.com\/share|reddit\.com\/submit/i;
const BADGE_IMG_RE =
  /(follow[\s%_-]+(?:us|google|apple|on)|google[\s%_-]+news|apple[\s%_-]+news|subscribe[\s%_-]+button|doubleclick\.net|google-analytics\.com|googletagmanager\.com|scorecardresearch\.com|quantserve\.com|facebook\.com\/tr\b|t\.co\/i\/adsct|bat\.bing\.com)/i;
const ASCII_RULE_RE = /^([_=\-*~─━—–])(?:\s*\1){4,}$/;

const TRACKING_PARAMS = new Set([
  "fbclid",
  "gclid",
  "dclid",
  "msclkid",
  "yclid",
  "igshid",
  "mc_cid",
  "mc_eid",
  "_hsenc",
  "_hsmi",
  "hsctatracking",
  "ref_src",
  "ref_url",
  "spm",
  "si",
  "ocid",
  "cmpid",
  "ncid",
  "icid",
  "s_cid",
  "ns_mchannel",
  "ns_source",
  "ns_campaign",
]);

export function stripTrackingParams(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "http:" && u.protocol !== "https:") return rawUrl;
    for (const key of Array.from(u.searchParams.keys())) {
      const lower = key.toLowerCase();
      if (lower.startsWith("utm_") || TRACKING_PARAMS.has(lower)) {
        u.searchParams.delete(key);
      }
    }
    return u.toString();
  } catch {
    return rawUrl;
  }
}

const READER_PURIFY_CONFIG = {
  ALLOWED_TAGS: [
    "p",
    "br",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "blockquote",
    "ul",
    "ol",
    "li",
    "strong",
    "b",
    "em",
    "i",
    "u",
    "s",
    "del",
    "mark",
    "small",
    "sub",
    "sup",
    "a",
    "img",
    "figure",
    "figcaption",
    "pre",
    "code",
    "hr",
    "table",
    "thead",
    "tbody",
    "tr",
    "th",
    "td",
    "div",
    "span",
  ],
  ALLOWED_ATTR: [
    "href",
    "src",
    "alt",
    "title",
    "target",
    "rel",
    "loading",
    "referrerpolicy",
    "colspan",
    "rowspan",
  ],
  ALLOW_DATA_ATTR: false,
  ALLOWED_URI_REGEXP: /^(?:https?:\/\/|\/news\/)/i,
};

/**
 * Cleans article body HTML for the reader:
 * - Strict DOMPurify allowlist sanitization (blocks all scripts, embeds, event handlers, non-http URIs)
 * - Strips publisher follow/share widgets, tracker pixels, and tracking query parameters
 * - Sets referrerpolicy="no-referrer" on inline images & rel="noopener noreferrer" on links
 * - Removes a duplicate leading hero image when `article.image_url` is already shown above
 */
function prepareReaderHtml(html: string, hasHeroHeader: boolean): string {
  if (!html) return html;
  try {
    const purified = DOMPurify.sanitize(html, READER_PURIFY_CONFIG);
    const doc = new DOMParser().parseFromString(purified, "text/html");

    // 1. Strip follow/share widgets & tracking query params on links
    for (const a of Array.from(doc.body.querySelectorAll("a[href]"))) {
      const href = a.getAttribute("href") || "";
      const title = a.getAttribute("title") || "";
      if (
        !/^https?:\/\//i.test(href) ||
        FOLLOW_HREF_RE.test(href) ||
        /^follow\s+(us|on|google|apple)/i.test(title.trim())
      ) {
        a.remove();
      } else {
        a.setAttribute("href", stripTrackingParams(href));
        a.setAttribute("target", "_blank");
        a.setAttribute("rel", "noopener noreferrer");
      }
    }
    for (const img of Array.from(doc.body.querySelectorAll("img"))) {
      const src = img.getAttribute("src") || "";
      const alt = img.getAttribute("alt") || "";
      if (
        !/^(?:https?:\/\/|\/news\/)/i.test(src) ||
        BADGE_IMG_RE.test(src) ||
        BADGE_IMG_RE.test(alt)
      ) {
        img.remove();
      } else {
        img.setAttribute("referrerpolicy", "no-referrer");
      }
    }
    for (const el of Array.from(doc.body.querySelectorAll("div, p"))) {
      if (!el.isConnected) continue;
      const txt = (el.textContent || "").replace(/\s+/g, " ").trim();
      if (!el.querySelector("img, hr, table, pre") && (txt === "" || /^by\s*$/i.test(txt))) {
        el.remove();
        continue;
      }
      if (
        !el.querySelector("img, a, table, pre") &&
        ASCII_RULE_RE.test(txt)
      ) {
        el.replaceWith(doc.createElement("hr"));
      }
    }

    // Wrap top-level tables so wide tables scroll horizontally inside their own container
    for (const table of Array.from(doc.body.querySelectorAll("table"))) {
      if (
        table.parentElement?.classList.contains("reader-table-wrap") ||
        table.parentElement?.closest("table")
      ) {
        continue;
      }
      const wrap = doc.createElement("div");
      wrap.className = "reader-table-wrap";
      table.parentNode?.insertBefore(wrap, table);
      wrap.appendChild(table);
    }

    // 2. Remove duplicate leading hero image if reader already renders hero header
    if (hasHeroHeader) {
      const firstImg = doc.body.querySelector("img");
      if (firstImg) {
        const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
        let precedingChars = 0;
        let node: Node | null;
        while ((node = walker.nextNode())) {
          if (
            firstImg.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING ||
            firstImg.contains(node)
          ) {
            break;
          }
          precedingChars += (node.textContent || "").trim().length;
        }
        if (precedingChars < 80) {
          const fig = firstImg.closest("figure");
          if (fig && (fig.textContent || "").trim().length < 220) {
            fig.remove();
          } else {
            firstImg.remove();
          }
        }
      }
    }

    return doc.body.innerHTML;
  } catch {
    return html;
  }
}

export const ReaderModal: React.FC<Props> = ({
  articleId,
  readerPrefs,
  prevArticleId = null,
  nextArticleId = null,
  onClose,
  onOpenArticle,
  onNavigateArticle,
  onStateChanged,
}) => {
  const [article, setArticle] = useState<ArticleDetailDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);
  const [swipeOffset, setSwipeOffset] = useState(0);
  const { theme, fontSize } = readerPrefs;

  const scrollRef = useRef<HTMLDivElement>(null);
  const proseRef = useRef<HTMLDivElement>(null);
  const maxScrollRef = useRef(0);
  const activeSecondsRef = useRef(0);
  const flushedRef = useRef(false);
  const touchStartRef = useRef<{
    x: number;
    y: number;
    time: number;
    locked: "horizontal" | "vertical" | null;
    skip: boolean;
  } | null>(null);

  const navigateTo = onNavigateArticle ?? onOpenArticle;

  // Lock background page scroll while reader modal is open
  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, []);

  // Desktop keyboard navigation: Esc to close, Left/Right arrows for prev/next article
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowLeft" && prevArticleId) {
        e.preventDefault();
        navigateTo(prevArticleId);
      } else if (e.key === "ArrowRight" && nextArticleId) {
        e.preventDefault();
        navigateTo(nextArticleId);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, prevArticleId, nextArticleId, navigateTo]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setSwipeOffset(0);
    maxScrollRef.current = 0;
    activeSecondsRef.current = 0;
    flushedRef.current = false;
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }

    api
      .getArticle(articleId)
      .then((data) => {
        if (active) setArticle(data);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        activeSecondsRef.current += 1;
      }
    }, 1000);

    return () => {
      active = false;
      window.clearInterval(timer);
      if (!flushedRef.current && (activeSecondsRef.current > 0 || maxScrollRef.current > 0)) {
        flushedRef.current = true;
        api
          .sendEvents([
            {
              event_id: newEventId(),
              article_id: articleId,
              occurred_at: new Date().toISOString(),
              type: "read_progress",
              dwell_seconds_delta: activeSecondsRef.current,
              max_scroll_depth: Number(maxScrollRef.current.toFixed(3)),
            },
          ])
          .catch(() => {});
      }
    };
  }, [articleId]);

  // Hide any broken inline images cleanly so readers never see broken-image icons
  useEffect(() => {
    const container = proseRef.current;
    if (!container) return;
    const imgs = Array.from(container.querySelectorAll("img"));
    const handlers: Array<[HTMLImageElement, () => void]> = [];
    for (const img of imgs) {
      const hide = () => {
        const fig = img.closest("figure");
        if (fig && fig.querySelectorAll("img").length <= 1) {
          (fig as HTMLElement).style.display = "none";
        } else {
          img.style.display = "none";
        }
      };
      if (img.complete && img.naturalWidth === 0) {
        hide();
      } else {
        img.addEventListener("error", hide);
        handlers.push([img, hide]);
      }
    }
    return () => {
      for (const [img, hide] of handlers) {
        img.removeEventListener("error", hide);
      }
    };
  }, [article?.id, article?.content_html]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const maxScrollable = el.scrollHeight - el.clientHeight;
    const pct = maxScrollable <= 0 ? 1 : Math.min(1, el.scrollTop / maxScrollable);
    if (pct > maxScrollRef.current) {
      maxScrollRef.current = pct;
    }
  };

  const handleFeedback = async (value: number) => {
    if (!article) return;
    await api.sendEvents([
      {
        event_id: newEventId(),
        article_id: article.id,
        occurred_at: new Date().toISOString(),
        type: "explicit_feedback",
        feedback_value: value,
      },
    ]);
    setArticle({ ...article, explicit_feedback: value });
    onStateChanged();
  };

  const handleBookmark = async () => {
    if (!article) return;
    const isBookmarked = Boolean(article.bookmarked_at);
    await api.sendEvents([
      {
        event_id: newEventId(),
        article_id: article.id,
        occurred_at: new Date().toISOString(),
        type: isBookmarked ? "unbookmark" : "bookmark",
      },
    ]);
    setArticle({
      ...article,
      bookmarked_at: isBookmarked ? null : new Date().toISOString(),
    });
    onStateChanged();
  };

  const handleShare = async () => {
    if (!article) return;
    try {
      await navigator.clipboard.writeText(stripTrackingParams(article.canonical_url));
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
    await api.sendEvents([
      {
        event_id: newEventId(),
        article_id: article.id,
        occurred_at: new Date().toISOString(),
        type: "share",
      },
    ]);
  };

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 1) {
      touchStartRef.current = null;
      return;
    }
    const target = e.target as HTMLElement | null;
    const scrollableAncestor = target?.closest("pre, .reader-table-wrap, table") as HTMLElement | null;
    const skip = Boolean(
      scrollableAncestor && scrollableAncestor.scrollWidth > scrollableAncestor.clientWidth + 4
    );
    const t = e.touches[0];
    touchStartRef.current = {
      x: t.clientX,
      y: t.clientY,
      time: Date.now(),
      locked: null,
      skip,
    };
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    const start = touchStartRef.current;
    if (!start || start.skip || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;

    if (start.locked === null) {
      if (Math.abs(dx) < 12 && Math.abs(dy) < 12) return;
      start.locked = Math.abs(dx) > Math.abs(dy) * 1.4 ? "horizontal" : "vertical";
    }

    if (start.locked === "horizontal") {
      const hasTarget = dx > 0 ? Boolean(prevArticleId) : Boolean(nextArticleId);
      const damped = hasTarget
        ? Math.max(-88, Math.min(88, dx * 0.42))
        : Math.max(-22, Math.min(22, dx * 0.14));
      setSwipeOffset(damped);
    }
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (start && !start.skip && start.locked === "horizontal" && e.changedTouches.length > 0) {
      const dx = e.changedTouches[0].clientX - start.x;
      const elapsed = Date.now() - start.time;
      const triggered = Math.abs(dx) > 65 || (Math.abs(dx) > 36 && elapsed < 260);
      if (triggered) {
        if (dx < 0 && nextArticleId) {
          setSwipeOffset(0);
          navigateTo(nextArticleId);
          return;
        }
        if (dx > 0 && prevArticleId) {
          setSwipeOffset(0);
          navigateTo(prevArticleId);
          return;
        }
      }
    }
    setSwipeOffset(0);
  };

  const handleTouchCancel = () => {
    touchStartRef.current = null;
    setSwipeOffset(0);
  };

  const hasSiblingNav = Boolean(prevArticleId || nextArticleId);

  return (
    <div className="modal-backdrop reader-backdrop" onClick={onClose}>
      <div className="reader-modal-stage" onClick={(e) => e.stopPropagation()}>
        {hasSiblingNav && (
          <button
            type="button"
            className="reader-nav-btn reader-nav-prev"
            disabled={!prevArticleId}
            aria-label="Previous article"
            title="Previous article (←)"
            onClick={() => prevArticleId && navigateTo(prevArticleId)}
          >
            <ChevronLeft size={24} />
          </button>
        )}

        <div
          className={`modal-panel reader-modal theme-${theme}`}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          onTouchCancel={handleTouchCancel}
        >
          <div className="reader-toolbar">
            <div className="reader-toolbar-left">
              <button
                type="button"
                className="reader-mobile-back-btn"
                onClick={onClose}
                aria-label="Back to feed"
              >
                <ChevronLeft size={22} />
              </button>
              <div className="reader-desktop-publisher">
                {article && (
                  <PublisherMark
                    title={article.feed_title}
                    logoUrl={article.feed_logo_url}
                    logoFormat={article.feed_logo_format}
                    onDark={theme === "dark"}
                  />
                )}
              </div>
            </div>
            <div className="reader-toolbar-actions">
              {article && (
                <>
                  <FeedbackButtons
                    variant="surface"
                    size={15}
                    value={article.explicit_feedback}
                    onThumbsUp={() => handleFeedback(article.explicit_feedback > 0 ? 0 : 2)}
                    onThumbsDown={() => handleFeedback(article.explicit_feedback < 0 ? 0 : -2)}
                  />
                  <BookmarkButton
                    variant="surface"
                    size={15}
                    bookmarked={Boolean(article.bookmarked_at)}
                    onToggle={handleBookmark}
                  />
                  <button className="btn reader-action-btn" title="Copy link" onClick={handleShare}>
                    <Share2 size={15} />
                    {copied && <span style={{ fontSize: "0.75rem" }}>Copied</span>}
                  </button>
                  <a
                    className="btn reader-action-btn"
                    href={stripTrackingParams(article.canonical_url)}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Open original website"
                    onClick={() => trackExternalReadStart(article.id)}
                  >
                    <ExternalLink size={15} />
                  </a>
                </>
              )}
              <button
                className="btn reader-desktop-close-btn"
                onClick={onClose}
                aria-label="Close reader"
                title="Close (Esc)"
              >
                <X size={16} />
              </button>
            </div>
          </div>

          {swipeOffset > 20 && prevArticleId && (
            <div className="reader-swipe-pill reader-swipe-pill-left" aria-hidden="true">
              <ChevronLeft size={16} /> Previous
            </div>
          )}
          {swipeOffset < -20 && nextArticleId && (
            <div className="reader-swipe-pill reader-swipe-pill-right" aria-hidden="true">
              Next <ChevronRight size={16} />
            </div>
          )}

          <div
            className="reader-scroll"
            ref={scrollRef}
            onScroll={handleScroll}
            style={
              swipeOffset !== 0
                ? {
                    transform: `translateX(${swipeOffset}px)`,
                    transition: "none",
                  }
                : {
                    transform: "translateX(0px)",
                    transition: "transform 0.18s ease-out",
                  }
            }
          >
          {loading && <p>Loading article…</p>}
          {!loading && article && (
            <>
              <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                <PublisherMark
                  title={article.feed_title}
                  logoUrl={article.feed_logo_url}
                  logoFormat={article.feed_logo_format}
                  onDark={theme === "dark"}
                />
                {article.topics.map((t) => (
                  <span key={t} className="badge">
                    {t}
                  </span>
                ))}
              </div>
              <h1 className="reader-article-title">{article.title}</h1>
              <div style={{ fontSize: "0.85rem", opacity: 0.75, marginBottom: 20 }}>
                {article.author && <span>By {article.author} · </span>}
                <span>{formatRelativeTime(article.published_at)}</span>
                <span>
                  {" "}
                  · {Math.max(1, Math.round(article.expected_read_seconds / 60))} min read
                </span>
              </div>

              {article.image_url && (
                <img
                  src={article.image_url}
                  alt={article.title}
                  style={{ width: "100%", borderRadius: 12, marginBottom: 22 }}
                />
              )}

              {(() => {
                const raw = article.ai_metadata?.brass_tacks;
                const bullets = Array.isArray(raw)
                  ? raw.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
                  : [];
                if (bullets.length === 0) return null;
                return (
                  <aside className="brass-tacks-box" aria-label="Brass Tacks key points">
                    <div className="brass-tacks-header">
                      <ListChecks size={15} />
                      <span>Brass Tacks</span>
                    </div>
                    <ul className="brass-tacks-list">
                      {bullets.map((point, idx) => (
                        <li key={idx}>{point}</li>
                      ))}
                    </ul>
                  </aside>
                );
              })()}

              {article.is_paywalled || !article.content_html ? (
                <div
                  style={{
                    padding: 24,
                    borderRadius: 12,
                    border: "1px solid var(--border)",
                    textAlign: "center",
                  }}
                >
                  <Lock size={24} style={{ marginBottom: 8 }} />
                  <h3 style={{ margin: "0 0 8px" }}>Subscriber-only or link-only article</h3>
                  <p style={{ opacity: 0.8, marginBottom: 16 }}>
                    {article.editorial_blurb || article.summary_raw || "Open on the publisher's site to read with your subscriber session."}
                  </p>
                  <a
                    className="btn btn-primary"
                    href={stripTrackingParams(article.canonical_url)}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => trackExternalReadStart(article.id)}
                  >
                    Open Original Article <ExternalLink size={14} />
                  </a>
                </div>
              ) : (
                <div
                  ref={proseRef}
                  className="reader-prose"
                  style={{ fontSize: `${fontSize}px` }}
                  dangerouslySetInnerHTML={{
                    __html: prepareReaderHtml(
                      article.content_html,
                      Boolean(article.image_url)
                    ),
                  }}
                />
              )}

              {article.cluster_siblings.length > 0 && (
                <div style={{ marginTop: 32, paddingTop: 18, borderTop: "1px solid var(--border)" }}>
                  <h4 style={{ margin: "0 0 10px", fontSize: "0.85rem", textTransform: "uppercase", letterSpacing: "0.06em" }}>
                    Related Coverage
                  </h4>
                  {article.cluster_siblings.map((sib) => (
                    <div key={sib.article_id} style={{ marginBottom: 8 }}>
                      <button
                        className="btn-ghost"
                        style={{ padding: "4px 0", textAlign: "left", color: "inherit" }}
                        onClick={() => {
                          api
                            .sendEvents([
                              {
                                event_id: newEventId(),
                                article_id: sib.article_id,
                                occurred_at: new Date().toISOString(),
                                type: "cluster_expand",
                              },
                            ])
                            .catch(() => {});
                          onOpenArticle(sib.article_id);
                        }}
                      >
                        <strong>{sib.feed_title}:</strong> {sib.title}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
          </div>
        </div>

        {hasSiblingNav && (
          <button
            type="button"
            className="reader-nav-btn reader-nav-next"
            disabled={!nextArticleId}
            aria-label="Next article"
            title="Next article (→)"
            onClick={() => nextArticleId && navigateTo(nextArticleId)}
          >
            <ChevronRight size={24} />
          </button>
        )}
      </div>
    </div>
  );
};
