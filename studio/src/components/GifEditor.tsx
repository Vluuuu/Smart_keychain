import { formatBytes, formatDuration, formatGifLoop, kindLabel, pluralize } from '../domain/format';
import type { MediaItem } from '../domain/types';
import { Icon } from './Icon';
import { useObjectUrl } from './useObjectUrl';

interface GifEditorProps {
  item: MediaItem;
  isActive: boolean;
  onShow: () => void;
  onOpenLibrary: () => void;
}

export function GifEditor({ item, isActive, onShow, onOpenLibrary }: GifEditorProps) {
  const url = useObjectUrl(item.blob);
  const gif = item.gif;

  return (
    <div className="editor-layout">
      <section className="card editor-stage" aria-label="GIF preview">
        <div className="editor-stage__frame editor-stage__frame--gif">
          {url ? (
            <img
              className="editor-gif__media"
              src={url}
              alt={`${item.name} animated GIF preview`}
              draggable={false}
            />
          ) : (
            <div className="editor-stage__loading" role="status">
              <span className="spinner" aria-hidden="true" />
              <span>Loading GIF…</span>
            </div>
          )}
          <div className="editor-stage__badges" aria-hidden="true">
            <span className="chip chip--mono">Native GIF playback</span>
            <span className="chip chip--mono">240 × 240 preview</span>
          </div>
        </div>
        <p className="editor-stage__caption">
          <Icon name="info" size={14} />
          <span>Preview loops exactly as stored in the GIF. Nothing is re-encoded in M1.</span>
        </p>
      </section>

      <section className="card editor-controls" aria-label="GIF details">
        <header className="editor-controls__head">
          <p className="eyebrow">Animated GIF</p>
          <h2 className="editor-controls__title">{item.name}</h2>
          <p className="editor-controls__meta mono">
            {kindLabel(item.kind)} · {item.width} × {item.height} source · {formatBytes(item.size)}
          </p>
        </header>

        <dl className="spec-list">
          <div className="spec-row">
            <dt>Frames</dt>
            <dd className="mono">{gif ? gif.frameCount : '—'}</dd>
          </div>
          <div className="spec-row">
            <dt>Loop duration</dt>
            <dd className="mono">{gif ? formatDuration(gif.durationMs) : '—'}</dd>
          </div>
          <div className="spec-row">
            <dt>Loop count</dt>
            <dd className="mono">{gif ? formatGifLoop(gif.loopCount) : '—'}</dd>
          </div>
          <div className="spec-row">
            <dt>Stored size</dt>
            <dd className="mono">{formatBytes(item.size)}</dd>
          </div>
        </dl>

        <div className="editor-note editor-note--warning">
          <Icon name="info" size={15} />
          <p>
            Animated GIFs are read-only in M1. Frame timing, transparency and disposal are preserved
            untouched. {gif ? pluralize(gif.frameCount, 'frame') : 'Frames'} stay in their original
            file; frame-accurate transforms and GIF optimisation arrive with the M2 media engine.
          </p>
        </div>

        <div className="editor-controls__actions editor-controls__actions--stack">
          <button
            type="button"
            className="btn btn--secondary btn--block"
            onClick={onShow}
            disabled={isActive}
          >
            <Icon name={isActive ? 'check' : 'eye'} size={16} />
            {isActive ? 'Showing on device' : 'Show on device'}
          </button>
          <button type="button" className="btn btn--ghost btn--block" onClick={onOpenLibrary}>
            <Icon name="library" size={16} />
            Open media library
          </button>
        </div>
      </section>
    </div>
  );
}
