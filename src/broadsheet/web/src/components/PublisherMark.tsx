import React from "react";

interface Props {
  title: string;
  logoUrl: string | null;
  logoFormat: string | null;
  onDark?: boolean;
}

export const PublisherMark: React.FC<Props> = ({
  title,
  logoUrl,
  logoFormat,
  onDark = false,
}) => {
  const showImage = logoUrl && logoFormat !== "wordmark_only";
  return (
    <span className={`publisher-mark ${onDark ? "on-dark" : "on-light"}`}>
      {showImage ? (
        <img src={logoUrl} alt={title} loading="lazy" />
      ) : (
        <span>{title}</span>
      )}
    </span>
  );
};
