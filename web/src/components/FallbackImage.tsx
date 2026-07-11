import { useMemo, useState } from "react";

/**
 * Walks an ordered candidate list ONE URL at a time. Only ever one request is
 * in flight per image — we never fire every candidate at once. On failure we
 * advance; once every candidate has failed we render the fallback instead of the
 * browser's broken-image icon.
 *
 * The candidate ORDER is decided by the asset resolver (thumbnails before
 * paintings) and is never reconstructed here. Nothing is cached or downloaded.
 */
export function useImageFallback(candidates: readonly string[]): {
  src: string | undefined;
  onError: () => void;
  exhausted: boolean;
} {
  const key = candidates.join("|");
  // Reset the walk whenever the candidate list itself changes.
  const [state, setState] = useState<{ key: string; index: number }>({ key, index: 0 });
  const index = state.key === key ? state.index : 0;

  const exhausted = index >= candidates.length;
  return {
    src: exhausted ? undefined : candidates[index],
    onError: () => setState({ key, index: index + 1 }),
    exhausted,
  };
}

export function FallbackImage({
  candidates,
  alt,
  className,
  fallback,
}: {
  candidates: readonly string[];
  alt: string;
  className?: string;
  fallback: React.ReactNode;
}): React.JSX.Element {
  const list = useMemo(() => [...candidates], [candidates]);
  const { src, onError } = useImageFallback(list);

  if (src === undefined) return <>{fallback}</>;

  return (
    <img
      // Re-mount on src change so the failure chain stays honest.
      key={src}
      className={className}
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      onError={onError}
    />
  );
}
