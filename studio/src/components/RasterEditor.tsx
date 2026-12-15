import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { useStudio } from '../app/StudioContext';
import { DISPLAY_SIZE, KIND_LABEL, MIME_BY_KIND } from '../domain/constants';
import { formatBytes, formatRotation, kindLabel } from '../domain/format';
import {
  DEFAULT_EDIT_TRANSFORM,
  MAX_ZOOM,
  MIN_ZOOM,
  clampEditTransform,
  exportEditedBlob,
  isDefaultEditTransform,
  loadImageFromBlob,
  nudgeEditTransform,
  renderEditorPreview,
  rotateEditTransform,
  type EditTransform,
} from '../domain/imageOps';
import type { MediaItem } from '../domain/types';
import { errorMessage } from '../transport/types';
import { Icon } from './Icon';
import { SegmentedControl } from './SegmentedControl';

interface RasterEditorProps {
  item: MediaItem;
  isActive: boolean;
  onShow: () => void;
}

const FRAMING_OPTIONS = [
  { value: 'cover', label: 'Fill square' },
  { value: 'contain', label: 'Fit inside' },
] as const;

export function RasterEditor({ item, isActive, onShow }: RasterEditorProps) {
  const { actions } = useStudio();
  const { notify } = actions;
  const zoomId = useId();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    offsetX: number;
    offsetY: number;
    size: number;
  } | null>(null);

  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [transform, setTransform] = useState<EditTransform>(DEFAULT_EDIT_TRANSFORM);
  const [dragging, setDragging] = useState(false);
  const [saving, setSaving] = useState(false);

  const imageWidth = image?.naturalWidth ?? item.width;
  const imageHeight = image?.naturalHeight ?? item.height;

  useEffect(() => {
    let cancelled = false;
    setImage(null);
    setLoadError(null);
    loadImageFromBlob(item.blob)
      .then((loaded) => {
        if (!cancelled) setImage(loaded);
      })
      .catch(() => {
        if (!cancelled) setLoadError('This image could not be loaded for editing.');
      });
    return () => {
      cancelled = true;
    };
  }, [item.blob]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !image) return;
    renderEditorPreview(
      canvas,
      image,
      image.naturalWidth,
      image.naturalHeight,
      transform,
      720,
      item.kind === 'jpeg' ? '#000000' : null,
    );
  }, [image, transform, item.kind]);

  const handlePointerDown = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!image || saving) return;
    const rect = event.currentTarget.getBoundingClientRect();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      offsetX: transform.offsetX,
      offsetY: transform.offsetY,
      size: Math.max(1, rect.width),
    };
    setDragging(true);
  };

  const handlePointerMove = (event: PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const deltaX = ((event.clientX - drag.startX) / drag.size) * DISPLAY_SIZE;
    const deltaY = ((event.clientY - drag.startY) / drag.size) * DISPLAY_SIZE;
    setTransform((current) =>
      clampEditTransform(
        {
          ...current,
          offsetX: drag.offsetX + deltaX,
          offsetY: drag.offsetY + deltaY,
        },
        imageWidth,
        imageHeight,
      ),
    );
  };

  const endDrag = (event: PointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handleCanvasKeyDown = (event: KeyboardEvent<HTMLCanvasElement>) => {
    if (!image || saving) return;
    const step = event.shiftKey ? 12 : 4;
    let deltaX = 0;
    let deltaY = 0;
    if (event.key === 'ArrowLeft') deltaX = -step;
    else if (event.key === 'ArrowRight') deltaX = step;
    else if (event.key === 'ArrowUp') deltaY = -step;
    else if (event.key === 'ArrowDown') deltaY = step;
    else return;

    event.preventDefault();
    setTransform((current) => nudgeEditTransform(current, imageWidth, imageHeight, deltaX, deltaY));
  };

  const handleSave = async () => {
    if (!image || saving) return;
    setSaving(true);
    try {
      const blob = await exportEditedBlob(
        image,
        image.naturalWidth,
        image.naturalHeight,
        transform,
        item.kind,
      );
      const ok = await actions.replaceMedia(item.id, {
        kind: item.kind,
        mimeType: MIME_BY_KIND[item.kind],
        width: DISPLAY_SIZE,
        height: DISPLAY_SIZE,
        blob,
      });
      if (ok) {
        notify(
          `Saved a 240 × 240 ${KIND_LABEL[item.kind]} copy of “${item.name}”.`,
          'success',
        );
      }
    } catch (error) {
      notify(errorMessage(error, 'The edited copy could not be exported.'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const zoomFill = ((transform.zoom - MIN_ZOOM) / (MAX_ZOOM - MIN_ZOOM)) * 100;
  const zoomStyle = { '--fill': `${zoomFill}%` } as CSSProperties;

  return (
    <div className="editor-layout">
      <section className="card editor-stage" aria-label="Edit preview">
        <div className="editor-stage__frame">
          <canvas
            ref={canvasRef}
            className={`editor-canvas${dragging ? ' is-dragging' : ''}`}
            width={720}
            height={720}
            tabIndex={0}
            role="application"
            aria-label="Crop preview. Drag or use arrow keys to reposition the image."
            data-arrow-keys-local="true"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            onKeyDown={handleCanvasKeyDown}
          />

          {!image && !loadError && (
            <div className="editor-stage__loading" role="status">
              <span className="spinner" aria-hidden="true" />
              <span>Loading image…</span>
            </div>
          )}

          {loadError && (
            <div className="editor-stage__error" role="alert">
              <Icon name="alert" size={20} />
              <p>{loadError}</p>
            </div>
          )}

          <div className="editor-stage__badges" aria-hidden="true">
            <span className="chip chip--mono">240 × 240 preview</span>
            {transform.rotation !== 0 && (
              <span className="chip chip--mono">{formatRotation(transform.rotation)}</span>
            )}
          </div>
        </div>
        <p className="editor-stage__caption">
          <Icon name="info" size={14} />
          <span>Drag to reposition · Arrow keys nudge · Shift + arrows move faster</span>
        </p>
      </section>

      <section className="card editor-controls" aria-label="Edit controls">
        <header className="editor-controls__head">
          <p className="eyebrow">Adjust</p>
          <h2 className="editor-controls__title">{item.name}</h2>
          <p className="editor-controls__meta mono">
            {kindLabel(item.kind)} · {item.width} × {item.height} source · {formatBytes(item.size)}
          </p>
        </header>

        <div className="control-group">
          <span className="control-label">Framing</span>
          <SegmentedControl
            options={FRAMING_OPTIONS}
            value={transform.fit}
            onChange={(fit) =>
              setTransform((current) => ({ ...current, fit, offsetX: 0, offsetY: 0 }))
            }
            ariaLabel="Framing mode"
            disabled={!image || saving}
          />
        </div>

        <div className="control-group">
          <span className="control-label">Rotate</span>
          <div className="rotate-row">
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={() => setTransform((current) => rotateEditTransform(current, 'left'))}
              disabled={!image || saving}
            >
              <Icon name="rotateCcw" size={15} />
              Left 90°
            </button>
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={() => setTransform((current) => rotateEditTransform(current, 'right'))}
              disabled={!image || saving}
            >
              <Icon name="rotateCw" size={15} />
              Right 90°
            </button>
            <span className="control-readout mono" aria-live="polite">
              {formatRotation(transform.rotation)}
            </span>
          </div>
        </div>

        <div className="control-group">
          <div className="control-row">
            <label className="control-label" htmlFor={zoomId}>
              Zoom
            </label>
            <span className="control-value mono">{Math.round(transform.zoom * 100)}%</span>
          </div>
          <input
            id={zoomId}
            type="range"
            className="range"
            min={MIN_ZOOM * 100}
            max={MAX_ZOOM * 100}
            step={5}
            value={Math.round(transform.zoom * 100)}
            style={zoomStyle}
            onChange={(event) =>
              setTransform((current) =>
                clampEditTransform(
                  { ...current, zoom: Number(event.target.value) / 100 },
                  imageWidth,
                  imageHeight,
                ),
              )
            }
            disabled={!image || saving}
          />
          <div className="range-scale mono" aria-hidden="true">
            <span>100%</span>
            <span>200%</span>
            <span>300%</span>
          </div>
        </div>

        <div className="editor-note">
          <Icon name="info" size={15} />
          <p>
            Saving re-encodes a 240 × 240 {KIND_LABEL[item.kind]} copy in your browser and replaces
            the simulator item. The original file on your computer is never touched.
          </p>
        </div>

        <div className="editor-controls__actions">
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => setTransform(DEFAULT_EDIT_TRANSFORM)}
            disabled={!image || saving || isDefaultEditTransform(transform)}
          >
            <Icon name="refresh" size={15} />
            Reset
          </button>
          <button
            type="button"
            className="btn btn--primary"
            onClick={() => void handleSave()}
            disabled={!image || saving}
            data-testid="editor-save"
          >
            {saving ? (
              <>
                <span className="spinner spinner--sm" aria-hidden="true" />
                Saving…
              </>
            ) : (
              <>
                <Icon name="check" size={16} />
                Save 240 × 240 copy
              </>
            )}
          </button>
        </div>

        <button
          type="button"
          className="btn btn--secondary btn--block"
          onClick={onShow}
          disabled={saving || isActive}
        >
          <Icon name={isActive ? 'check' : 'eye'} size={16} />
          {isActive ? 'Showing on device' : 'Show on device'}
        </button>
      </section>
    </div>
  );
}
