import type { MediaItem } from '../domain/types';
import { useObjectUrl } from './useObjectUrl';

interface MediaThumbProps {
  item: MediaItem;
  className?: string;
  alt?: string;
  loading?: 'eager' | 'lazy';
}

/** Square thumbnail with a dark checkerboard behind transparent PNGs. */
export function MediaThumb({ item, className, alt, loading = 'lazy' }: MediaThumbProps) {
  const url = useObjectUrl(item.blob);

  return (
    <div className={`media-thumb${className ? ` ${className}` : ''}`}>
      {url ? (
        <img
          src={url}
          alt={alt ?? `${item.name} thumbnail`}
          loading={loading}
          draggable={false}
          onError={(event) => {
            event.currentTarget.style.visibility = 'hidden';
          }}
        />
      ) : null}
    </div>
  );
}
