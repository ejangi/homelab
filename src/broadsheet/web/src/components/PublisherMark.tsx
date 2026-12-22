import React, { useEffect, useState } from "react";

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
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [logoUrl]);

  const showImage = Boolean(logoUrl && logoFormat !== "wordmark_only" && !imgFailed);
  const isMono = logoFormat === "svg_current_color";
  return (
    <span
      className={`publisher-mark ${onDark ? "on-dark" : "on-light"} ${
        isMono ? "is-mono" : "is-color"
      }`}
    >
      {showImage ? (
        <img
          src={logoUrl!}
          alt={title}
          loading="lazy"
          onError={() => setImgFailed(true)}
        />
      ) : (
        <span>{title}</span>
      )}
    </span>
  );
};
