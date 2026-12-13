import { useState } from "react";

export function CoverImage({ src, isR18, onError }: {
  src?: string | null;
  isR18?: boolean;
  onError?: () => void;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  if (!src || src === failedSrc) return null;

  if (/\.webm$/i.test(src)) return <span className="text-label text-text-2">WebM</span>;

  return (
    <img
      className="cover-image"
      src={src}
      alt=""
      data-r18={isR18 || undefined}
      loading="lazy"
      decoding="async"
      onError={() => {
        if (onError) onError();
        else setFailedSrc(src);
      }}
    />
  );
}
