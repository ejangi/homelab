import {
  Bookmark,
  ExternalLink,
  ListChecks,
  Lock,
  Share2,
  ThumbsDown,
  ThumbsUp,
  X,
} from "lucide-react";
import React, { useEffect, useRef, useState } from "react";
import {
  api,
  formatRelativeTime,
  newEventId,
  type ArticleDetailDto,
} from "../api/client";
import { PublisherMark } from "./PublisherMark";

export interface ReaderPrefs {
  theme: "light" | "sepia" | "dark";
  fontSize: number;
}

interface Props {
  articleId: string;
  readerPrefs: ReaderPrefs;
  onClose: () => void;
  onOpenArticle: (id: string) => void;
  onStateChanged: () => void;
}

const FOLLOW_HREF_RE =
  /news\.google\.com\/publications|apple\.news\/|flipboard\.com\/@|twitter\.com\/intent|x\.com\/intent|facebook\.com\/sharer|linkedin\.com\/share|reddit\.com\/submit/i;
const BADGE_IMG_RE =
  /(follow[\s%_-]+(?:us|google|apple|on)|google[\s%_-]+news|apple[\s%_-]+news|subscribe[\s%_-]+button)/i;

/**
 * Cleans article body HTML for the reader:
 * - Strips publisher follow/share widgets (e.g. Google News follow badges) & dangling "By" stubs
 * - Sets referrerpolicy="no-referrer" on inline images to avoid hotlink blocks
 * - Removes a duplicate leading hero image when `article.image_url` is already shown above
 */
function prepareReaderHtml(html: string, hasHeroHeader: boolean): string {
  if (!html) return html;
  try {
    const doc = new DOMParser().parseFromString(html, "text/html");

    // 1. Strip follow/share widgets & badges
    for (const a of Array.from(doc.body.querySelectorAll("a[href]"))) {
      const href = a.getAttribute("href") || "";
      const title = a.getAttribute("title") || "";
      if (FOLLOW_HREF_RE.test(href) || /^follow\s+(us|on|google|apple)/i.test(title.trim())) {
        a.remove();
      }
    }
    for (const img of Array.from(doc.body.querySelectorAll("img"))) {
      const src = img.getAttribute("src") || "";
      const alt = img.getAttribute("alt") || "";
      if (BADGE_IMG_RE.test(src) || BADGE_IMG_RE.test(alt)) {
        img.remove();
      } else {
        img.setAttribute("referrerpolicy", "no-referrer");
      }
    }
    for (const div of Array.from(doc.body.querySelectorAll("div, p"))) {
      const txt = (div.textContent || "").replace(/\s+/g, " ").trim();
      if (!div.querySelector("img") && (txt === "" || /^by\s*$/i.test(txt))) {
        div.remove();
      }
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
  onClose,
  onOpenArticle,
  onStateChanged,
}) => {
  const [article, setArticle] = useState<ArticleDetailDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);
  const { theme, fontSize } = readerPrefs;

  const scrollRef = useRef<HTMLDivElement>(null);
  const proseRef = useRef<HTMLDivElement>(null);
  const maxScrollRef = useRef(0);
  const activeSecondsRef = useRef(0);
  const flushedRef = useRef(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    maxScrollRef.current = 0;
    activeSecondsRef.current = 0;
    flushedRef.current = false;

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
      await navigator.clipboard.writeText(article.canonical_url);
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

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className={`modal-panel reader-modal theme-${theme}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="reader-toolbar">
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            {article && (
              <PublisherMark
                title={article.feed_title}
                logoUrl={article.feed_logo_url}
                logoFormat={article.feed_logo_format}
                onDark={theme === "dark"}
              />
            )}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            {article && (
              <>
                <button
                  className={`btn-ghost action-btn ${article.explicit_feedback > 0 ? "is-liked pop" : ""}`}
                  title="Suggest More"
                  onClick={() => handleFeedback(article.explicit_feedback > 0 ? 0 : 2)}
                >
                  <ThumbsUp
                    size={16}
                    fill={article.explicit_feedback > 0 ? "currentColor" : "none"}
                  />
                </button>
                <button
                  className={`btn-ghost action-btn ${article.explicit_feedback < 0 ? "is-disliked pop" : ""}`}
                  title="Suggest Less"
                  onClick={() => handleFeedback(article.explicit_feedback < 0 ? 0 : -2)}
                >
                  <ThumbsDown
                    size={16}
                    fill={article.explicit_feedback < 0 ? "currentColor" : "none"}
                  />
                </button>
                <button
                  className={`btn-ghost action-btn ${article.bookmarked_at ? "is-bookmarked pop" : ""}`}
                  title="Bookmark"
                  onClick={handleBookmark}
                >
                  <Bookmark
                    size={16}
                    fill={article.bookmarked_at ? "currentColor" : "none"}
                  />
                </button>
                <button className="btn" title="Copy link" onClick={handleShare}>
                  <Share2 size={15} />
                  {copied && <span style={{ fontSize: "0.75rem" }}>Copied</span>}
                </button>
                <a
                  className="btn"
                  href={article.canonical_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title="Open original website"
                >
                  <ExternalLink size={15} />
                </a>
              </>
            )}
            <button className="btn" onClick={onClose} aria-label="Close reader">
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="reader-scroll" ref={scrollRef} onScroll={handleScroll}>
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
                    href={article.canonical_url}
                    target="_blank"
                    rel="noopener noreferrer"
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
    </div>
  );
};
