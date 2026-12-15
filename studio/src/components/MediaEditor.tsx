import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { useStudio } from '../app/StudioContext';
import { outputFileName, uploadOutputBlob, uploadOutputInfo } from '../app/uploadQueue';
import { DISPLAY_SIZE, KIND_LABEL, MAX_NAME_LENGTH } from '../domain/constants';
import {
  formatBytes,
  formatDuration,
  formatGifLoop,
  formatRotation,
  kindLabel,
  pluralize,
} from '../domain/format';
import {
  MAX_ZOOM,
  MIN_ZOOM,
  clampEditTransform,
  loadImageFromBlob,
  nudgeEditTransform,
  rotateEditTransform,
  type EditTransform,
} from '../domain/imageOps';
import type { MediaItem } from '../domain/types';
import { cancelMediaJobs, runMediaJob } from '../media/client';
import {
  createGifJob,
  createPhotoJob,
  defaultGifSettings,
  defaultPhotoSettings,
  withGifPreset,
  withPhotoPreset,
} from '../media/jobs';
import { drawTransformed } from '../media/surface';
import {
  FPS_OPTIONS,
  PALETTE_OPTIONS,
  PRESET_CONFIG,
  PRESET_ORDER,
  MediaEngineCancelledError,
  MediaEngineError,
  type GifPaletteMode,
  type GifPaletteSize,
  type GifSettings,
  type GifTargetFps,
  type MediaJob,
  type MediaOptimizeResult,
  type MediaSourceInfo,
  type OptimizationPreset,
  type PhotoFormat,
  type PhotoSettings,
  type ResampleMode,
} from '../media/types';
import { Icon } from './Icon';
import { SegmentedControl } from './SegmentedControl';
import { useObjectUrl } from './useObjectUrl';

interface MediaEditorProps {
  item: MediaItem;
  isActive: boolean;
  onShow: () => void;
  onOpenLibrary: () => void;
}

interface Outcome {
  result: MediaOptimizeResult;
  /** Settings fingerprint that produced this result. */
  key: string;
}

const FRAMING_OPTIONS = [
  { value: 'cover', label: 'Fill square' },
  { value: 'contain', label: 'Fit inside' },
] as const;

const RESAMPLE_OPTIONS: readonly { value: ResampleMode; label: string }[] = [
  { value: 'smooth', label: 'Smooth' },
  { value: 'pixel', label: 'Pixel art' },
];

const PHOTO_FORMAT_OPTIONS: readonly { value: PhotoFormat; label: string }[] = [
  { value: 'jpeg', label: 'JPEG' },
  { value: 'png', label: 'PNG' },
];

const PALETTE_MODE_OPTIONS: readonly { value: GifPaletteMode; label: string }[] = [
  { value: 'per-frame', label: 'Per frame' },
  { value: 'global', label: 'Global' },
];

function sourceInfoFor(item: MediaItem): MediaSourceInfo {
  return {
    kind: item.kind,
    name: item.name,
    size: item.size,
    width: item.width,
    height: item.height,
    ...(item.gif ? { gif: item.gif } : {}),
  };
}

function defaultCopyName(name: string): string {
  const suffix = ' 240';
  const base = name.trim() || 'Untitled';
  return `${base.slice(0, MAX_NAME_LENGTH - suffix.length)}${suffix}`;
}

function formatTrimTime(ms: number): string {
  return ms <= 0 ? '0 ms' : formatDuration(ms);
}

function describeEffective(result: MediaOptimizeResult): string {
  const effective = result.effective;
  if (result.kind === 'gif') {
    return [
      effective.paletteSize ? `${effective.paletteSize} colours` : null,
      effective.paletteMode === 'global' ? 'global palette' : 'per-frame palette',
      effective.dither ? 'dither on' : 'dither off',
      effective.targetFps ? `${effective.targetFps} FPS target` : 'original timing',
      `${(effective.effectiveFps ?? 0).toFixed(1)} FPS effective`,
      effective.preserveTransparency
        ? 'transparency kept'
        : `flattened on ${effective.background}`,
    ]
      .filter(Boolean)
      .join(' · ');
  }
  return [
    effective.format === 'jpeg'
      ? `JPEG ${Math.round((effective.quality ?? 0) * 100)}%`
      : 'PNG',
    effective.resample === 'pixel' ? 'pixel art (nearest)' : 'smooth',
    effective.format === 'png' && effective.keepTransparency
      ? 'transparency kept'
      : `background ${effective.background}`,
  ].join(' · ');
}

function compressionLabel(result: MediaOptimizeResult): string {
  if (result.passthrough) return 'Original bytes kept';
  const pct = Math.round(Math.abs(result.compressionRatio) * 100);
  if (result.compressionRatio === 0) return 'Same size as original';
  return `${pct}% ${result.compressionRatio > 0 ? 'smaller' : 'larger'}`;
}

export function MediaEditor({ item, isActive, onShow, onOpenLibrary }: MediaEditorProps) {
  const { snapshot, actions } = useStudio();
  const { notify } = actions;
  const isGif = item.kind === 'gif';
  const originalUrl = useObjectUrl(item.blob);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    offsetX: number;
    offsetY: number;
    size: number;
  } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const skipAutoKeyRef = useRef<string | null>(null);

  const sourceInfo = useMemo(() => sourceInfoFor(item), [item]);
  const sourceWidth = item.width;
  const sourceHeight = item.height;
  const gifDurationMs = item.gif?.durationMs ?? 0;

  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [sourceBytes, setSourceBytes] = useState<Uint8Array | null>(null);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [preset, setPreset] = useState<OptimizationPreset>('balanced');
  const [autoTune, setAutoTune] = useState(true);
  const [preserveOriginal, setPreserveOriginal] = useState(true);
  const [photo, setPhoto] = useState<PhotoSettings>(() =>
    defaultPhotoSettings(sourceInfo, 'balanced'),
  );
  const [gif, setGif] = useState<GifSettings>(() => defaultGifSettings('balanced'));
  const [runNonce, setRunNonce] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ value: number; message: string }>({
    value: 0,
    message: '',
  });
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [engineError, setEngineError] = useState<string | null>(null);
  const [cancelled, setCancelled] = useState(false);
  const [playKey, setPlayKey] = useState(0);
  const [copyName, setCopyName] = useState(() => defaultCopyName(item.name));
  const [saving, setSaving] = useState<'copy' | 'replace' | null>(null);
  const [confirmReplace, setConfirmReplace] = useState(false);

  const zoomId = useId();
  const qualityId = useId();
  const backgroundId = useId();
  const copyNameId = useId();
  const trimStartId = useId();
  const trimEndId = useId();
  const fpsId = useId();
  const paletteId = useId();

  const transform = isGif ? gif.transform : photo.transform;
  const resample = isGif ? gif.resample : photo.resample;
  const previewBackground = isGif
    ? gif.preserveTransparency
      ? null
      : gif.background
    : photo.format === 'png' && photo.keepTransparency
      ? null
      : photo.background;

  const imageWidth = image?.naturalWidth ?? sourceWidth;
  const imageHeight = image?.naturalHeight ?? sourceHeight;

  const patchPhoto = useCallback((patch: Partial<PhotoSettings>) => {
    setPhoto((current) => ({ ...current, ...patch }));
  }, []);
  const patchGif = useCallback((patch: Partial<GifSettings>) => {
    setGif((current) => ({ ...current, ...patch }));
  }, []);

  const setFramingTransform = useCallback(
    (next: EditTransform) => {
      if (isGif) patchGif({ transform: next });
      else patchPhoto({ transform: next });
    },
    [isGif, patchGif, patchPhoto],
  );
  const setResampleMode = useCallback(
    (next: ResampleMode) => {
      if (isGif) patchGif({ resample: next });
      else patchPhoto({ resample: next });
    },
    [isGif, patchGif, patchPhoto],
  );
  const setBackgroundColor = useCallback(
    (next: string) => {
      if (isGif) patchGif({ background: next });
      else patchPhoto({ background: next });
    },
    [isGif, patchGif, patchPhoto],
  );

  const settingsKey = useMemo(
    () =>
      JSON.stringify({
        preset,
        autoTune,
        preserveOriginal,
        nonce: runNonce,
        settings: isGif ? gif : photo,
      }),
    [preset, autoTune, preserveOriginal, runNonce, isGif, gif, photo],
  );

  // Load the source bytes (for the worker) and an image element (for the live
  // framing canvas) whenever the library item changes.
  useEffect(() => {
    let cancelledLoad = false;
    setImage(null);
    setSourceBytes(null);
    setSourceError(null);
    item.blob
      .arrayBuffer()
      .then((buffer) => {
        if (!cancelledLoad) setSourceBytes(new Uint8Array(buffer));
      })
      .catch(() => {
        if (!cancelledLoad) setSourceError('This media item could not be read for editing.');
      });
    loadImageFromBlob(item.blob)
      .then((loaded) => {
        if (!cancelledLoad) setImage(loaded);
      })
      .catch(() => {
        if (!cancelledLoad) setImage(null);
      });
    return () => {
      cancelledLoad = true;
    };
  }, [item.blob]);

  // Live framing preview on the interactive canvas.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !image) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    drawTransformed(
      ctx,
      image,
      image.naturalWidth,
      image.naturalHeight,
      transform,
      resample,
      previewBackground,
      720,
    );
  }, [image, transform, resample, previewBackground]);

  const buildJob = useCallback((): MediaJob | null => {
    if (!sourceBytes) return null;
    if (isGif) {
      return createGifJob({
        bytes: sourceBytes,
        source: sourceInfo,
        preset,
        autoTune,
        preserveOriginal,
        settings: gif,
      });
    }
    return createPhotoJob({
      bytes: sourceBytes,
      source: sourceInfo,
      preset,
      autoTune,
      preserveOriginal,
      settings: photo,
    });
  }, [sourceBytes, isGif, sourceInfo, preset, autoTune, preserveOriginal, gif, photo]);

  const runOptimization = useCallback(async () => {
    const job = buildJob();
    if (!job) return;

    const previous = abortRef.current;
    if (previous) {
      abortRef.current = null;
      previous.abort();
      cancelMediaJobs();
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    setCancelled(false);
    setEngineError(null);
    setProgress({ value: 0, message: 'Preparing…' });

    try {
      const result = await runMediaJob(job, {
        signal: controller.signal,
        onProgress: (update) => {
          if (abortRef.current !== controller) return;
          setProgress({
            value: Math.max(0, Math.min(1, update.progress)),
            message: update.message,
          });
        },
      });
      if (abortRef.current !== controller) return;
      setOutcome({ result, key: settingsKey });
      setProgress({ value: 1, message: result.message ?? 'Optimised.' });
    } catch (error) {
      if (abortRef.current !== controller) return;
      if (
        error instanceof MediaEngineCancelledError ||
        (error instanceof MediaEngineError && error.code === 'cancelled')
      ) {
        setCancelled(true);
        setProgress({ value: 0, message: 'Optimisation cancelled.' });
      } else {
        setEngineError(
          error instanceof Error ? error.message : 'The media could not be optimised.',
        );
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setRunning(false);
      }
    }
  }, [buildJob, settingsKey]);

  // Auto-optimise shortly after the source loads or settings change, so the
  // before/after previews and output size stay live without extra clicks.
  const canAutoRun = Boolean(sourceBytes && image);
  useEffect(() => {
    if (!canAutoRun) return;
    if (skipAutoKeyRef.current === settingsKey) return;
    const timer = window.setTimeout(() => {
      void runOptimization();
    }, 300);
    return () => window.clearTimeout(timer);
  }, [canAutoRun, settingsKey, runOptimization]);

  // Stop any in-flight job when leaving the editor.
  useEffect(
    () => () => {
      const controller = abortRef.current;
      abortRef.current = null;
      if (controller) {
        controller.abort();
        cancelMediaJobs();
      }
    },
    [],
  );

  const outputBlob = useMemo(
    () => (outcome ? uploadOutputBlob(outcome.result) : null),
    [outcome],
  );
  const outputUrl = useObjectUrl(outputBlob);

  const result = outcome?.result ?? null;
  const stale = Boolean(outcome) && outcome?.key !== settingsKey;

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
    setFramingTransform(
      clampEditTransform(
        {
          ...transform,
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
    setFramingTransform(nudgeEditTransform(transform, imageWidth, imageHeight, deltaX, deltaY));
  };

  const applyPreset = (next: OptimizationPreset) => {
    setPreset(next);
    setPhoto((current) => withPhotoPreset(current, next));
    setGif((current) => withGifPreset(current, next));
  };

  const handleOptimize = () => {
    skipAutoKeyRef.current = null;
    void runOptimization();
  };

  const handleCancel = () => {
    skipAutoKeyRef.current = settingsKey;
    const controller = abortRef.current;
    abortRef.current = null;
    if (controller) {
      controller.abort();
      cancelMediaJobs();
    }
    setRunning(false);
    setCancelled(true);
    setProgress({ value: 0, message: 'Optimisation cancelled.' });
  };

  const handleReset = () => {
    const controller = abortRef.current;
    abortRef.current = null;
    if (controller) {
      controller.abort();
      cancelMediaJobs();
    }
    skipAutoKeyRef.current = null;
    setPreset('balanced');
    setAutoTune(true);
    setPreserveOriginal(true);
    setPhoto(defaultPhotoSettings(sourceInfo, 'balanced'));
    setGif(defaultGifSettings('balanced'));
    setOutcome(null);
    setEngineError(null);
    setCancelled(false);
    setRunning(false);
    setProgress({ value: 0, message: '' });
    setConfirmReplace(false);
    setCopyName(defaultCopyName(item.name));
    setRunNonce((value) => value + 1);
  };

  const handleSaveCopy = async () => {
    if (!result || stale || running || saving) return;
    setSaving('copy');
    try {
      const info = uploadOutputInfo(result);
      const cleanName =
        copyName.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME_LENGTH) ||
        defaultCopyName(item.name);
      const ok = await actions.addMedia({
        name: cleanName,
        fileName: outputFileName(item.fileName || item.name, info.kind),
        kind: info.kind,
        mimeType: info.mimeType,
        width: info.width,
        height: info.height,
        blob: uploadOutputBlob(result),
        ...(info.gif ? { gif: info.gif } : {}),
      });
      if (ok) {
        notify(`Saved a 240 × 240 ${KIND_LABEL[info.kind]} copy as “${cleanName}”.`, 'success');
      }
    } finally {
      setSaving(null);
    }
  };

  const handleReplace = async () => {
    if (!result || stale || running || saving) return;
    setSaving('replace');
    try {
      const info = uploadOutputInfo(result);
      const ok = await actions.replaceMedia(item.id, {
        kind: info.kind,
        mimeType: info.mimeType,
        width: info.width,
        height: info.height,
        blob: uploadOutputBlob(result),
        ...(info.gif ? { gif: info.gif } : {}),
      });
      if (ok) {
        notify(
          `Replaced “${item.name}” with the optimised 240 × 240 ${KIND_LABEL[info.kind]}.`,
          'success',
        );
        setConfirmReplace(false);
      }
    } finally {
      setSaving(null);
    }
  };

  const zoomFill = ((transform.zoom - MIN_ZOOM) / (MAX_ZOOM - MIN_ZOOM)) * 100;
  const zoomStyle = { '--fill': `${zoomFill}%` } as CSSProperties;
  const qualityFill = ((photo.quality - 0.4) / 0.6) * 100;
  const qualityStyle = { '--fill': `${qualityFill}%` } as CSSProperties;

  const freeBytes = Math.max(
    0,
    snapshot.device.storage.totalBytes - snapshot.device.storage.usedBytes,
  );
  const freeSlots = Math.max(0, snapshot.device.storage.maxItems - snapshot.media.length);
  const copyBlocked = Boolean(
    result && (freeSlots <= 0 || result.size > freeBytes),
  );

  const trimStart = Math.min(gif.trimStartMs, Math.max(0, gifDurationMs - 10));
  const trimEnd = gif.trimEndMs === null ? gifDurationMs : Math.min(gif.trimEndMs, gifDurationMs);
  const trimmed = trimStart > 0 || trimEnd < gifDurationMs;
  const canSave = Boolean(result) && !stale && !running && !saving;

  return (
    <div className="editor-layout editor-layout--m2">
      <div className="editor-stage-col">
        <section className="card editor-stage" aria-label="Framing preview">
          <div className="editor-stage__frame">
            <canvas
              ref={canvasRef}
              className={`editor-canvas${dragging ? ' is-dragging' : ''}${resample === 'pixel' ? ' is-pixel' : ''}`}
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

            {(!image || !sourceBytes) && !sourceError && (
              <div className="editor-stage__loading" role="status">
                <span className="spinner" aria-hidden="true" />
                <span>Loading media…</span>
              </div>
            )}

            {sourceError && (
              <div className="editor-stage__error" role="alert">
                <Icon name="alert" size={20} />
                <p>{sourceError}</p>
              </div>
            )}

            <div className="editor-stage__badges" aria-hidden="true">
              <span className="chip chip--mono">240 × 240 preview</span>
              {transform.rotation !== 0 && (
                <span className="chip chip--mono">{formatRotation(transform.rotation)}</span>
              )}
              <span className="chip chip--mono">
                {resample === 'pixel' ? 'Pixel art · nearest' : 'Smooth'}
              </span>
            </div>
          </div>
          <p className="editor-stage__caption">
            <Icon name="info" size={14} />
            <span>
              {isGif
                ? 'Framing preview shows the first frame. Drag to reposition · Arrow keys nudge · Shift + arrows move faster.'
                : 'Drag to reposition · Arrow keys nudge · Shift + arrows move faster'}
            </span>
          </p>
        </section>

        <section className="card editor-compare" aria-label="Before and after preview">
          <header className="editor-compare__head">
            <div>
              <p className="eyebrow">Before / After</p>
              <h2 className="editor-compare__title">Original vs optimized output</h2>
            </div>
            {isGif && result && (
              <button
                type="button"
                className="btn btn--ghost btn--xs"
                onClick={() => setPlayKey((value) => value + 1)}
                data-testid="editor-replay"
              >
                <Icon name="refresh" size={13} />
                Replay both
              </button>
            )}
          </header>

          <div className="editor-compare__grid">
            <figure className="editor-compare__panel">
              <div className="editor-compare__frame">
                {originalUrl ? (
                  <img
                    key={`orig-${playKey}`}
                    src={originalUrl}
                    alt={`${item.name} original preview`}
                    draggable={false}
                    className={resample === 'pixel' ? 'is-pixel' : undefined}
                  />
                ) : (
                  <span className="spinner" aria-hidden="true" />
                )}
              </div>
              <figcaption>
                <strong>Original</strong>
                <span className="mono">
                  {item.width} × {item.height} · {formatBytes(item.size)}
                </span>
              </figcaption>
            </figure>

            <figure className="editor-compare__panel">
              <div className="editor-compare__frame editor-compare__frame--output" data-testid="editor-output-preview">
                {outputUrl && result ? (
                  <img
                    key={`out-${playKey}-${outcome?.key ?? ''}`}
                    src={outputUrl}
                    alt={`${item.name} optimized 240 × 240 output preview`}
                    draggable={false}
                    className={resample === 'pixel' ? 'is-pixel' : undefined}
                  />
                ) : (
                  <div className="editor-compare__placeholder">
                    {running ? (
                      <>
                        <span className="spinner" aria-hidden="true" />
                        <span>Building 240 × 240 output…</span>
                      </>
                    ) : (
                      <>
                        <Icon name="sparkle" size={18} />
                        <span>
                          {cancelled
                            ? 'Optimization cancelled'
                            : engineError
                              ? 'Optimization failed'
                              : 'Press Optimize to build the output'}
                        </span>
                      </>
                    )}
                  </div>
                )}
                {running && outputUrl && (
                  <span className="editor-compare__busy">
                    <span className="spinner spinner--xs" aria-hidden="true" />
                    Updating…
                  </span>
                )}
              </div>
              <figcaption>
                <strong>Optimized</strong>
                <span className="mono" data-testid="editor-output-caption">
                  {result
                    ? `${result.width} × ${result.height} · ${formatBytes(result.size)}${stale ? ' · updating' : ''}`
                    : running
                      ? 'Processing…'
                      : 'No output yet'}
                </span>
              </figcaption>
            </figure>
          </div>

          <p className="editor-compare__hint">
            <Icon name="info" size={13} />
            <span>
              {isGif
                ? 'Both panels play the real GIF files. Use “Replay both” to restart them together; the source loop count is preserved.'
                : 'The right panel shows the actual encoded output bytes — exactly what will be stored in the simulator.'}
            </span>
          </p>
        </section>
      </div>

      <section className="card editor-controls" aria-label="Optimization controls">
        <header className="editor-controls__head">
          <p className="eyebrow">{isGif ? 'Animated GIF' : 'Photo'} · Media Engine</p>
          <h2 className="editor-controls__title">{item.name}</h2>
          <p className="editor-controls__meta mono">
            {kindLabel(item.kind)} · {item.width} × {item.height} source · {formatBytes(item.size)}
            {item.gif
              ? ` · ${pluralize(item.gif.frameCount, 'frame')} · ${formatDuration(item.gif.durationMs)}`
              : ''}
          </p>
        </header>

        <div className="control-group">
          <span className="control-label">Optimization preset</span>
          <div className="preset-grid" role="group" aria-label="Optimization preset">
            {PRESET_ORDER.map((option) => {
              const config = PRESET_CONFIG[option];
              const active = preset === option;
              return (
                <button
                  key={option}
                  type="button"
                  className={`preset-card${active ? ' is-active' : ''}`}
                  aria-pressed={active}
                  onClick={() => applyPreset(option)}
                  disabled={saving !== null}
                  data-testid={`preset-${option}`}
                >
                  <span className="preset-card__name">{config.label}</span>
                  <span className="preset-card__desc">{config.description}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="toggle-row">
          <label className="check">
            <input
              type="checkbox"
              checked={autoTune}
              onChange={(event) => setAutoTune(event.target.checked)}
              data-testid="toggle-auto-tune"
            />
            <span className="check__box" aria-hidden="true">
              <Icon name="check" size={12} />
            </span>
            <span className="check__label">Auto-tune to 512 KB</span>
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={preserveOriginal}
              onChange={(event) => setPreserveOriginal(event.target.checked)}
              data-testid="toggle-preserve-original"
            />
            <span className="check__box" aria-hidden="true">
              <Icon name="check" size={12} />
            </span>
            <span className="check__label">Keep compliant originals byte-for-byte</span>
          </label>
        </div>

        <div className="control-group">
          <span className="control-label">Framing</span>
          <SegmentedControl
            options={FRAMING_OPTIONS}
            value={transform.fit}
            onChange={(fit) => setFramingTransform({ ...transform, fit, offsetX: 0, offsetY: 0 })}
            ariaLabel="Framing mode"
            disabled={!image || saving !== null}
          />
        </div>

        <div className="control-group">
          <span className="control-label">Rotate</span>
          <div className="rotate-row">
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={() => setFramingTransform(rotateEditTransform(transform, 'left'))}
              disabled={!image || saving !== null}
            >
              <Icon name="rotateCcw" size={15} />
              Left 90°
            </button>
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={() => setFramingTransform(rotateEditTransform(transform, 'right'))}
              disabled={!image || saving !== null}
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
              setFramingTransform(
                clampEditTransform(
                  { ...transform, zoom: Number(event.target.value) / 100 },
                  imageWidth,
                  imageHeight,
                ),
              )
            }
            disabled={!image || saving !== null}
          />
          <div className="range-scale mono" aria-hidden="true">
            <span>100%</span>
            <span>200%</span>
            <span>300%</span>
          </div>
        </div>

        <div className="control-group">
          <span className="control-label">Rendering mode</span>
          <SegmentedControl
            options={RESAMPLE_OPTIONS}
            value={resample}
            onChange={setResampleMode}
            ariaLabel="Rendering mode"
            disabled={saving !== null}
          />
        </div>

        {isGif ? (
          <div className="editor-section" aria-label="GIF settings">
            <div className="control-group">
              <div className="control-row">
                <span className="control-label">Trim clip</span>
                <span className="control-readout mono" data-testid="editor-trim-readout">
                  {formatTrimTime(trimStart)} – {formatDuration(trimEnd)} of{' '}
                  {formatDuration(gifDurationMs)}
                  {trimmed ? ' · trimmed' : ''}
                </span>
              </div>
              <label className="sr-only" htmlFor={trimStartId}>
                Trim start (milliseconds)
              </label>
              <input
                id={trimStartId}
                type="range"
                className="range"
                min={0}
                max={Math.max(0, gifDurationMs - 10)}
                step={10}
                value={trimStart}
                onChange={(event) => {
                  const nextStart = Number(event.target.value);
                  patchGif({
                    trimStartMs: nextStart,
                    trimEndMs:
                      gif.trimEndMs !== null && gif.trimEndMs < nextStart + 10
                        ? Math.min(gifDurationMs, nextStart + 10)
                        : gif.trimEndMs,
                  });
                }}
                disabled={gifDurationMs <= 10 || saving !== null}
                data-testid="gif-trim-start"
              />
              <label className="sr-only" htmlFor={trimEndId}>
                Trim end (milliseconds)
              </label>
              <input
                id={trimEndId}
                type="range"
                className="range"
                min={Math.min(gifDurationMs, trimStart + 10)}
                max={gifDurationMs}
                step={10}
                value={trimEnd}
                onChange={(event) => {
                  const nextEnd = Number(event.target.value);
                  patchGif({ trimEndMs: nextEnd >= gifDurationMs ? null : nextEnd });
                }}
                disabled={gifDurationMs <= 10 || saving !== null}
                data-testid="gif-trim-end"
              />
              <div className="control-row">
                <span className="range-scale mono" aria-hidden="true">
                  <span>Start {formatTrimTime(trimStart)}</span>
                  <span>End {formatDuration(trimEnd)}</span>
                </span>
                <button
                  type="button"
                  className="btn btn--ghost btn--xs"
                  onClick={() => patchGif({ trimStartMs: 0, trimEndMs: null })}
                  disabled={!trimmed || saving !== null}
                  data-testid="gif-trim-reset"
                >
                  Full clip
                </button>
              </div>
            </div>

            <div className="control-grid-2">
              <div className="control-group">
                <label className="control-label" htmlFor={fpsId}>
                  Target FPS
                </label>
                <div className="select-wrap">
                  <select
                    id={fpsId}
                    className="select"
                    value={gif.targetFps}
                    onChange={(event) =>
                      patchGif({ targetFps: Number(event.target.value) as GifTargetFps })
                    }
                    disabled={saving !== null}
                    data-testid="gif-fps"
                  >
                    {FPS_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                  <Icon name="chevronDown" size={14} className="select-wrap__icon" />
                </div>
              </div>

              <div className="control-group">
                <label className="control-label" htmlFor={paletteId}>
                  Palette colours
                </label>
                <div className="select-wrap">
                  <select
                    id={paletteId}
                    className="select"
                    value={gif.paletteSize}
                    onChange={(event) =>
                      patchGif({ paletteSize: Number(event.target.value) as GifPaletteSize })
                    }
                    disabled={saving !== null}
                    data-testid="gif-palette"
                  >
                    {PALETTE_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                  <Icon name="chevronDown" size={14} className="select-wrap__icon" />
                </div>
              </div>
            </div>

            <div className="control-group">
              <span className="control-label">Palette mode</span>
              <SegmentedControl
                options={PALETTE_MODE_OPTIONS}
                value={gif.paletteMode}
                onChange={(paletteMode) => patchGif({ paletteMode })}
                ariaLabel="Palette mode"
                disabled={saving !== null}
              />
            </div>

            <div className="toggle-row">
              <label className="check">
                <input
                  type="checkbox"
                  checked={gif.dither}
                  onChange={(event) => patchGif({ dither: event.target.checked })}
                  data-testid="toggle-dither"
                />
                <span className="check__box" aria-hidden="true">
                  <Icon name="check" size={12} />
                </span>
                <span className="check__label">Dithering</span>
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={gif.preserveTransparency}
                  onChange={(event) => patchGif({ preserveTransparency: event.target.checked })}
                  data-testid="toggle-transparency"
                />
                <span className="check__box" aria-hidden="true">
                  <Icon name="check" size={12} />
                </span>
                <span className="check__label">Preserve transparency</span>
              </label>
            </div>

            <div className="control-group">
              <div className="control-row">
                <label className="control-label" htmlFor={backgroundId}>
                  Background
                </label>
                <span className="control-value mono">{gif.background}</span>
              </div>
              <div className="color-row">
                <input
                  id={backgroundId}
                  type="color"
                  className="color-input"
                  value={gif.background}
                  onChange={(event) => setBackgroundColor(event.target.value)}
                  disabled={saving !== null}
                />
                <span className="color-row__hint">
                  Used when transparency is flattened or the clip is fitted inside the square.
                </span>
              </div>
            </div>
          </div>
        ) : (
          <div className="editor-section" aria-label="Photo settings">
            <div className="control-group">
              <span className="control-label">Output format</span>
              <SegmentedControl
                options={PHOTO_FORMAT_OPTIONS}
                value={photo.format}
                onChange={(format) => patchPhoto({ format })}
                ariaLabel="Output format"
                disabled={saving !== null}
              />
            </div>

            {photo.format === 'jpeg' ? (
              <div className="control-group">
                <div className="control-row">
                  <label className="control-label" htmlFor={qualityId}>
                    JPEG quality
                  </label>
                  <span className="control-value mono">
                    {Math.round(photo.quality * 100)}%
                    {autoTune ? ' starting' : ''}
                  </span>
                </div>
                <input
                  id={qualityId}
                  type="range"
                  className="range"
                  min={40}
                  max={100}
                  step={1}
                  value={Math.round(photo.quality * 100)}
                  style={qualityStyle}
                  onChange={(event) => patchPhoto({ quality: Number(event.target.value) / 100 })}
                  disabled={saving !== null}
                  data-testid="photo-quality"
                />
                <div className="range-scale mono" aria-hidden="true">
                  <span>40%</span>
                  <span>70%</span>
                  <span>100%</span>
                </div>
              </div>
            ) : (
              <div className="toggle-row">
                <label className="check">
                  <input
                    type="checkbox"
                    checked={photo.keepTransparency}
                    onChange={(event) => patchPhoto({ keepTransparency: event.target.checked })}
                    data-testid="toggle-transparency"
                  />
                  <span className="check__box" aria-hidden="true">
                    <Icon name="check" size={12} />
                  </span>
                  <span className="check__label">Keep transparency (PNG)</span>
                </label>
              </div>
            )}

            <div className="control-group">
              <div className="control-row">
                <label className="control-label" htmlFor={backgroundId}>
                  Background
                </label>
                <span className="control-value mono">{photo.background}</span>
              </div>
              <div className="color-row">
                <input
                  id={backgroundId}
                  type="color"
                  className="color-input"
                  value={photo.background}
                  onChange={(event) => setBackgroundColor(event.target.value)}
                  disabled={saving !== null}
                />
                <span className="color-row__hint">
                  Fills transparent areas (JPEG, or PNG with transparency off) and letterboxed space.
                </span>
              </div>
            </div>
          </div>
        )}

        <div className="editor-actions">
          <div className="editor-actions__buttons">
            <button
              type="button"
              className="btn btn--primary"
              onClick={handleOptimize}
              disabled={!canAutoRun || saving !== null || running}
              data-testid="editor-optimize"
            >
              {running ? (
                <>
                  <span className="spinner spinner--sm" aria-hidden="true" />
                  Optimizing…
                </>
              ) : (
                <>
                  <Icon name="sparkle" size={16} />
                  Optimize
                </>
              )}
            </button>
            {running && (
              <button
                type="button"
                className="btn btn--secondary"
                onClick={handleCancel}
                data-testid="editor-cancel"
              >
                <Icon name="x" size={15} />
                Cancel
              </button>
            )}
            <button
              type="button"
              className="btn btn--ghost"
              onClick={handleReset}
              disabled={saving !== null}
              data-testid="editor-reset"
            >
              <Icon name="refresh" size={15} />
              Reset
            </button>
          </div>

          {(running || progress.message) && (
            <div className="editor-progress" data-testid="editor-progress">
              <div
                className="progress progress--thin"
                role="progressbar"
                aria-label="Optimization progress"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(progress.value * 100)}
              >
                <span style={{ width: `${Math.round(progress.value * 100)}%` }} />
              </div>
              <p className="editor-progress__text">
                <span>{progress.message}</span>
                <span className="mono">{Math.round(progress.value * 100)}%</span>
              </p>
            </div>
          )}
        </div>

        {engineError && (
          <div className="editor-note editor-note--warning" role="alert">
            <Icon name="alert" size={15} />
            <p>{engineError}</p>
          </div>
        )}

        {cancelled && !running && !engineError && (
          <div className="editor-note" role="status">
            <Icon name="info" size={15} />
            <p>Optimization cancelled. Adjust settings or press Optimize to run again.</p>
          </div>
        )}

        {result && result.tradeoffs.length > 0 && (
          <div className="editor-note" data-testid="editor-tradeoffs">
            <Icon name="info" size={15} />
            <div>
              <strong className="editor-note__title">Automatic adjustments</strong>
              <ul className="editor-tradeoffs">
                {result.tradeoffs.map((itemText) => (
                  <li key={itemText}>{itemText}</li>
                ))}
              </ul>
            </div>
          </div>
        )}

        {result && !result.targetMet && result.message && (
          <div className="editor-note editor-note--warning" role="note" data-testid="editor-unreachable">
            <Icon name="alert" size={15} />
            <p>{result.message}</p>
          </div>
        )}

        <div className="editor-results">
          <h3 className="editor-results__title">Output details</h3>
          <dl className="spec-list">
            <div className="spec-row">
              <dt>Original resolution</dt>
              <dd className="mono" data-testid="stat-original-resolution">
                {item.width} × {item.height}
              </dd>
            </div>
            <div className="spec-row">
              <dt>Output resolution</dt>
              <dd className="mono" data-testid="stat-output-resolution">
                {result ? `${result.width} × ${result.height}` : '—'}
              </dd>
            </div>
            <div className="spec-row">
              <dt>Original size</dt>
              <dd className="mono" data-testid="stat-original-size">
                {formatBytes(item.size)}
              </dd>
            </div>
            <div className="spec-row">
              <dt>Output size</dt>
              <dd className="mono" data-testid="stat-output-size">
                {result ? formatBytes(result.size) : '—'}
              </dd>
            </div>
            <div className="spec-row">
              <dt>Compression</dt>
              <dd className="mono" data-testid="stat-compression">
                {result ? compressionLabel(result) : '—'}
              </dd>
            </div>
            {isGif && (
              <>
                <div className="spec-row">
                  <dt>Frames</dt>
                  <dd className="mono" data-testid="stat-frames">
                    {result?.gif
                      ? result.gif.frameCount === (item.gif?.frameCount ?? result.gif.frameCount)
                        ? String(result.gif.frameCount)
                        : `${result.gif.frameCount} (from ${item.gif?.frameCount ?? '—'})`
                      : item.gif
                        ? String(item.gif.frameCount)
                        : '—'}
                  </dd>
                </div>
                <div className="spec-row">
                  <dt>Animation duration</dt>
                  <dd className="mono" data-testid="stat-duration">
                    {result?.gif
                      ? formatDuration(result.gif.durationMs)
                      : item.gif
                        ? formatDuration(item.gif.durationMs)
                        : '—'}
                  </dd>
                </div>
                <div className="spec-row">
                  <dt>Effective FPS</dt>
                  <dd className="mono" data-testid="stat-fps">
                    {result?.gif ? result.gif.effectiveFps.toFixed(1) : '—'}
                  </dd>
                </div>
                <div className="spec-row">
                  <dt>Loop</dt>
                  <dd className="mono" data-testid="stat-loop">
                    {formatGifLoop(result?.gif ? result.gif.loopCount : (item.gif?.loopCount ?? null))}
                  </dd>
                </div>
                <div className="spec-row">
                  <dt>Trim</dt>
                  <dd className="mono" data-testid="stat-trim">
                    {result?.gif
                      ? result.gif.trimmed
                        ? `Trimmed · ${formatDuration(result.effective.trimStartMs ?? 0)}–${formatDuration(result.effective.trimEndMs ?? result.gif.durationMs)}`
                        : 'Full clip'
                      : trimmed
                        ? 'Trimmed'
                        : 'Full clip'}
                  </dd>
                </div>
              </>
            )}
            <div className="spec-row">
              <dt>Rendering mode</dt>
              <dd className="mono" data-testid="stat-resample">
                {resample === 'pixel' ? 'Pixel art (nearest)' : 'Smooth (photo)'}
              </dd>
            </div>
            <div className="spec-row">
              <dt>Optimization preset</dt>
              <dd className="mono" data-testid="stat-preset">
                {PRESET_CONFIG[preset].label}
              </dd>
            </div>
            <div className="spec-row">
              <dt>Effective settings</dt>
              <dd className="mono editor-results__effective" data-testid="stat-effective">
                {result ? describeEffective(result) : '—'}
              </dd>
            </div>
            <div className="spec-row">
              <dt>Processing</dt>
              <dd className="mono" data-testid="stat-processing">
                {result
                  ? result.passthrough
                    ? `Preserved · ${Math.round(result.elapsedMs)} ms`
                    : `${pluralize(result.attempts, 'attempt')} · ${Math.round(result.elapsedMs)} ms`
                  : '—'}
              </dd>
            </div>
          </dl>
        </div>

        <div className="editor-save">
          <h3 className="editor-results__title">Save output</h3>
          <div className="control-group">
            <label className="control-label" htmlFor={copyNameId}>
              Copy name
            </label>
            <input
              id={copyNameId}
              className="input input--sm"
              value={copyName}
              maxLength={MAX_NAME_LENGTH}
              onChange={(event) => setCopyName(event.target.value)}
              disabled={saving !== null}
              autoComplete="off"
              spellCheck={false}
              data-testid="editor-copy-name"
            />
          </div>

          <p className="editor-save__quota mono">
            {formatBytes(freeBytes)} free · {freeSlots} slots left · save a copy keeps the original
            library item
          </p>

          {copyBlocked && result && (
            <div className="editor-note editor-note--warning" role="note">
              <Icon name="alert" size={15} />
              <p>
                {freeSlots <= 0
                  ? 'The library is full (24 items). Replace the original or delete an item first.'
                  : `A new copy needs ${formatBytes(result.size)} but only ${formatBytes(freeBytes)} is free. Replace the original or free up space.`}
              </p>
            </div>
          )}

          <div className="editor-save__buttons">
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => void handleSaveCopy()}
              disabled={!canSave || copyBlocked}
              data-testid="editor-save"
            >
              {saving === 'copy' ? (
                <>
                  <span className="spinner spinner--sm" aria-hidden="true" />
                  Saving…
                </>
              ) : (
                <>
                  <Icon name="check" size={16} />
                  Save as new copy
                </>
              )}
            </button>

            {confirmReplace ? (
              <div className="editor-save__confirm" role="group" aria-label="Confirm replace">
                <span>Overwrite “{item.name}” in the library?</span>
                <button
                  type="button"
                  className="btn btn--danger btn--sm"
                  onClick={() => void handleReplace()}
                  disabled={!canSave}
                  data-testid="editor-confirm-replace"
                >
                  {saving === 'replace' ? 'Replacing…' : 'Confirm replace'}
                </button>
                <button
                  type="button"
                  className="btn btn--ghost btn--sm"
                  onClick={() => setConfirmReplace(false)}
                  disabled={saving !== null}
                >
                  Keep copy only
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="btn btn--secondary"
                onClick={() => setConfirmReplace(true)}
                disabled={!canSave || confirmReplace}
                data-testid="editor-replace"
              >
                <Icon name="layers" size={16} />
                Replace original…
              </button>
            )}
          </div>

          <p className="editor-save__hint">
            Saving a copy adds a new 240 × 240 item and leaves “{item.name}” untouched. Replacing
            overwrites the existing item atomically after checking the 2 MB simulator budget.
          </p>

          <div className="editor-controls__actions editor-controls__actions--stack">
            <button
              type="button"
              className="btn btn--secondary btn--block"
              onClick={onShow}
              disabled={saving !== null || isActive}
            >
              <Icon name={isActive ? 'check' : 'eye'} size={16} />
              {isActive ? 'Showing on device' : 'Show on device'}
            </button>
            <button
              type="button"
              className="btn btn--ghost btn--block"
              onClick={onOpenLibrary}
              disabled={saving !== null}
            >
              <Icon name="library" size={16} />
              Open media library
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
