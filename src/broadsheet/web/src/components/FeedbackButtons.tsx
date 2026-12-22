import React from "react";
import { Bookmark, ThumbsDown, ThumbsUp } from "lucide-react";

export type ActionButtonVariant = "surface" | "compact";

interface FeedbackButtonsProps {
  /** > 0 = liked/boosted, < 0 = disliked/muted, 0 = neutral */
  value: number;
  onThumbsUp: () => void;
  onThumbsDown: () => void;
  upTitle?: string;
  downTitle?: string;
  /** "surface": white rounded pill with border (default). "compact": small borderless inline buttons for article cards. */
  variant?: ActionButtonVariant;
  size?: number;
}

export const FeedbackButtons: React.FC<FeedbackButtonsProps> = ({
  value,
  onThumbsUp,
  onThumbsDown,
  upTitle = "Suggest More",
  downTitle = "Suggest Less",
  variant = "surface",
  size,
}) => {
  const iconSize = size ?? (variant === "compact" ? 14 : 15);
  const baseClass =
    variant === "surface" ? "action-btn action-btn-surface" : "btn-ghost action-btn";

  return (
    <span className="feedback-btn-group">
      <button
        type="button"
        className={`${baseClass} ${value > 0 ? "is-liked pop" : ""}`}
        title={upTitle}
        aria-pressed={value > 0}
        onClick={onThumbsUp}
      >
        <ThumbsUp size={iconSize} fill={value > 0 ? "currentColor" : "none"} />
      </button>
      <button
        type="button"
        className={`${baseClass} ${value < 0 ? "is-disliked pop" : ""}`}
        title={downTitle}
        aria-pressed={value < 0}
        onClick={onThumbsDown}
      >
        <ThumbsDown size={iconSize} fill={value < 0 ? "currentColor" : "none"} />
      </button>
    </span>
  );
};

interface BookmarkButtonProps {
  bookmarked: boolean;
  onToggle: () => void;
  title?: string;
  variant?: ActionButtonVariant;
  size?: number;
}

export const BookmarkButton: React.FC<BookmarkButtonProps> = ({
  bookmarked,
  onToggle,
  title = "Bookmark",
  variant = "surface",
  size,
}) => {
  const iconSize = size ?? (variant === "compact" ? 14 : 15);
  const baseClass =
    variant === "surface" ? "action-btn action-btn-surface" : "btn-ghost action-btn";

  return (
    <button
      type="button"
      className={`${baseClass} ${bookmarked ? "is-bookmarked pop" : ""}`}
      title={title}
      aria-pressed={bookmarked}
      onClick={onToggle}
    >
      <Bookmark size={iconSize} fill={bookmarked ? "currentColor" : "none"} />
    </button>
  );
};
