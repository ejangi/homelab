import React from "react";

interface BroadsheetLogoProps {
  /** Icon mark height in px (default 28) */
  markSize?: number;
  /** Show the "Broadsheet" serif wordmark next to the mark (default true) */
  showWordmark?: boolean;
  /** Color scheme: "auto" uses :root CSS variables, or force "light" / "dark" */
  scheme?: "auto" | "light" | "dark";
}

export const BroadsheetLogo: React.FC<BroadsheetLogoProps> = ({
  markSize = 28,
  showWordmark = true,
  scheme = "auto",
}) => {
  const ink =
    scheme === "dark"
      ? "var(--dark-text)"
      : scheme === "light"
        ? "var(--text)"
        : "var(--text)";
  const accent =
    scheme === "dark"
      ? "var(--dark-accent)"
      : "var(--accent)";

  return (
    <span className="broadsheet-logo" style={{ color: ink }}>
      <svg
        width={markSize}
        height={markSize}
        viewBox="0 0 100 100"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden={showWordmark ? "true" : undefined}
        role={showWordmark ? undefined : "img"}
        aria-label={showWordmark ? undefined : "Broadsheet"}
        style={{ flexShrink: 0, display: "block" }}
      >
        <rect x="0" y="0" width="100" height="10.5" fill={accent} />
        <path
          d="M 0 18 H 10.5 V 86.5 Q 10.5 90 14 90 H 100 V 100 H 9 Q 0 100 0 91 Z"
          fill={ink}
        />
        <polygon points="17,18 27.5,18 27.5,69.4 17,78.1" fill={ink} />
        <polygon points="34,18 44.5,18 44.5,55.3 34,64.0" fill={ink} />
        <polygon points="51,18 61.5,18 61.5,41.2 51,49.9" fill={ink} />
        <polygon points="68,18 89.5,18 68,35.8" fill={ink} />
        <polygon points="40.9,73.5 100,73.5 100,83.5 28.8,83.5" fill={ink} />
        <polygon points="60.8,57 100,57 100,67 48.7,67" fill={ink} />
        <polygon points="80.7,40.5 100,40.5 100,50.5 68.6,50.5" fill={ink} />
        <polygon points="100,24.5 100,34 88.5,34" fill={ink} />
      </svg>
      {showWordmark && <span className="broadsheet-wordmark">Broadsheet</span>}
    </span>
  );
};
