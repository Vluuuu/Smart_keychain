import { KIND_LABEL } from './constants';
import type { MediaKind, MediaMetadata } from './types';

const KB = 1024;
const MB = 1024 * 1024;

/** Compact binary size: "512 B", "42.1 KB", "332 KB", "2.00 MB". */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < KB) return `${Math.round(bytes)} B`;
  if (bytes < MB) {
    const value = bytes / KB;
    return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} KB`;
  }
  return `${(bytes / MB).toFixed(2)} MB`;
}

/** Storage figures keep two decimals so small changes stay legible. */
export function formatMegabytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  return `${(bytes / MB).toFixed(2)} MB`;
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.round(seconds % 60);
  return `${minutes}m ${remainder.toString().padStart(2, '0')}s`;
}

/** Raw GIF loop count: 0 means loop forever; null means no loop extension. */
export function formatGifLoop(loopCount: number | null): string {
  if (loopCount === null) return 'plays once';
  if (loopCount === 0) return 'loops ∞';
  return `loops ${loopCount}×`;
}

export function formatRotation(degrees: number): string {
  return `${degrees}°`;
}

export function clamp(value: number, min: number, max: number): number {
  const result = Math.min(max, Math.max(min, value));
  // Normalise -0 so offsets never render or compare as negative zero.
  return result === 0 ? 0 : result;
}

export function kindLabel(kind: MediaKind): string {
  return KIND_LABEL[kind];
}

export function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/** One-line technical summary used in cards and panels. */
export function mediaTechSummary(item: MediaMetadata): string {
  const parts: string[] = [kindLabel(item.kind), `${item.width} × ${item.height}`];
  if (item.gif) {
    parts.push(pluralize(item.gif.frameCount, 'frame'));
    if (item.gif.durationMs > 0) parts.push(formatDuration(item.gif.durationMs));
    parts.push(formatGifLoop(item.gif.loopCount));
  }
  parts.push(formatBytes(item.size));
  return parts.join(' · ');
}

/** Short metadata line for dense cards. */
export function mediaShortMeta(item: MediaMetadata): string {
  const parts: string[] = [`${item.width}×${item.height}`];
  if (item.gif) parts.push(formatDuration(item.gif.durationMs));
  parts.push(formatBytes(item.size));
  return parts.join(' · ');
}

export function formatDate(timestamp: number): string {
  if (!Number.isFinite(timestamp)) return '—';
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' }).format(
    new Date(timestamp),
  );
}

export function percent(used: number, total: number): number {
  if (total <= 0) return 0;
  return clamp(Math.round((used / total) * 100), 0, 100);
}
