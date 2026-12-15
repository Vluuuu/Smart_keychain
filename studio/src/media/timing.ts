/**
 * Pure GIF timeline maths: delay normalisation, trimming, frame-rate
 * resampling with duration preservation, and centisecond quantisation.
 *
 * GIF stores frame delays in hundredths of a second. Browsers treat a delay of
 * 0 or 1 centiseconds as 100 ms, so the same convention is applied here.
 */

export const GIF_CS_MS = 10;
/** Smallest delay we emit for multi-frame animations (browsers clamp below this). */
export const GIF_MIN_DELAY_MS = 20;
/** Browser convention for delay 0/1 cs. */
export const GIF_FALLBACK_DELAY_MS = 100;

export function normalizeGifDelayMs(rawCs: number): number {
  if (!Number.isFinite(rawCs) || rawCs <= 1) return GIF_FALLBACK_DELAY_MS;
  return Math.round(rawCs) * GIF_CS_MS;
}

export interface FrameTiming {
  delayMs: number;
}

export interface KeptFrameTiming {
  frameIndex: number;
  delayMs: number;
  /** Start offset inside the trimmed clip. */
  startMs: number;
}

export interface TrimTimelineResult {
  frames: KeptFrameTiming[];
  /** Exact trimmed duration in milliseconds (sum of kept delays). */
  durationMs: number;
  sourceDurationMs: number;
  startMs: number;
  endMs: number;
  trimmed: boolean;
}

export function totalDurationMs(frames: readonly FrameTiming[]): number {
  let total = 0;
  for (const frame of frames) total += frame.delayMs;
  return total;
}

function sumDelays(delays: readonly number[]): number {
  let total = 0;
  for (const delay of delays) total += delay;
  return total;
}

/**
 * Cut a clip to [trimStartMs, trimEndMs). Frames straddling either boundary
 * keep only the overlapping portion so the clip duration matches the trim
 * window exactly. Throws when the window is empty or invalid.
 */
export function trimTimeline(
  frames: readonly FrameTiming[],
  trimStartMs: number,
  trimEndMs: number | null,
): TrimTimelineResult {
  const sourceDurationMs = totalDurationMs(frames);
  if (frames.length === 0 || sourceDurationMs <= 0) {
    throw new Error('The animation has no frames to trim.');
  }

  const startMs = Math.min(Math.max(0, Math.round(trimStartMs)), sourceDurationMs);
  const endMs =
    trimEndMs === null
      ? sourceDurationMs
      : Math.min(Math.max(0, Math.round(trimEndMs)), sourceDurationMs);

  if (endMs - startMs < GIF_CS_MS) {
    throw new Error('The trim range is empty. Keep at least 10 ms between start and end.');
  }

  const kept: KeptFrameTiming[] = [];
  let cursor = 0;
  for (let i = 0; i < frames.length; i += 1) {
    const frame = frames[i] as FrameTiming;
    const frameStart = cursor;
    const frameEnd = cursor + frame.delayMs;
    cursor = frameEnd;
    if (frameEnd <= startMs || frameStart >= endMs) continue;
    const overlapStart = Math.max(frameStart, startMs);
    const overlapEnd = Math.min(frameEnd, endMs);
    const delayMs = overlapEnd - overlapStart;
    if (delayMs > 0) {
      kept.push({ frameIndex: i, delayMs, startMs: overlapStart - startMs });
    }
  }

  if (kept.length === 0) {
    throw new Error('The trim range does not overlap any frames.');
  }

  const durationMs = sumDelays(kept.map((frame) => frame.delayMs));
  return {
    frames: kept,
    durationMs,
    sourceDurationMs,
    startMs,
    endMs,
    trimmed: startMs > 0 || endMs < sourceDurationMs,
  };
}

/**
 * Quantise delays to GIF centiseconds using cumulative rounding so the total
 * duration stays within ±5 ms of the input. Multi-frame clips keep ≥ 20 ms per
 * frame so browsers do not reinterpret a tiny delay as 100 ms.
 */
export function quantizeDelaysToCs(delaysMs: readonly number[]): number[] {
  if (delaysMs.length === 0) return [];
  if (delaysMs.length === 1) {
    const only = delaysMs[0] as number;
    return [Math.max(GIF_MIN_DELAY_MS, Math.round(only / GIF_CS_MS) * GIF_CS_MS)];
  }

  const result: number[] = [];
  let cumulative = 0;
  let previousCs = 0;
  for (let i = 0; i < delaysMs.length; i += 1) {
    cumulative += delaysMs[i] as number;
    const targetCs = Math.round(cumulative / GIF_CS_MS);
    const cs = Math.max(previousCs + 2, targetCs);
    result.push((cs - previousCs) * GIF_CS_MS);
    previousCs = cs;
  }
  return result;
}

export interface FpsPlan {
  /** Indices into the input frame list, one per output frame. */
  sourceIndices: number[];
  delaysMs: number[];
  durationMs: number;
  effectiveFps: number;
  /** True when frames were dropped to reach the target. */
  reduced: boolean;
}

/**
 * Resample a clip to a target FPS while preserving its total duration.
 *
 * - targetFps <= 0 keeps the original frames and timing (quantised to cs).
 * - Never duplicates frames when the source already runs at or below the
 *   target; the source timing is kept instead.
 * - Output frames are evenly spaced over the clip duration and delays are
 *   derived from cumulative centisecond boundaries so the sum matches the
 *   original duration exactly (±5 ms).
 */
export function planFps(frames: readonly FrameTiming[], targetFps: number): FpsPlan {
  if (frames.length === 0) {
    throw new Error('Cannot resample an empty animation.');
  }
  const total = totalDurationMs(frames);

  if (targetFps <= 0 || frames.length === 1) {
    const delaysMs = quantizeDelaysToCs(frames.map((frame) => frame.delayMs));
    const durationMs = sumDelays(delaysMs);
    return {
      sourceIndices: frames.map((_, index) => index),
      delaysMs,
      durationMs,
      effectiveFps: durationMs > 0 ? (frames.length * 1000) / durationMs : 0,
      reduced: false,
    };
  }

  const intervalMs = 1000 / targetFps;
  const desired = Math.max(1, Math.round(total / intervalMs));

  if (desired >= frames.length) {
    // Source is already at or below the target rate: keep every frame.
    const delaysMs = quantizeDelaysToCs(frames.map((frame) => frame.delayMs));
    const durationMs = sumDelays(delaysMs);
    return {
      sourceIndices: frames.map((_, index) => index),
      delaysMs,
      durationMs,
      effectiveFps: durationMs > 0 ? (frames.length * 1000) / durationMs : 0,
      reduced: false,
    };
  }

  const slotCount = desired;
  const totalCs = Math.max(slotCount * 2, Math.round(total / GIF_CS_MS));
  const boundariesCs: number[] = [];
  for (let k = 0; k <= slotCount; k += 1) {
    boundariesCs.push(Math.round((k * totalCs) / slotCount));
  }

  // Cumulative end times of source frames (ms).
  const ends: number[] = [];
  let acc = 0;
  for (const frame of frames) {
    acc += frame.delayMs;
    ends.push(acc);
  }

  const picks: { sourceIndex: number; delayMs: number }[] = [];
  let cursor = 0;
  for (let k = 0; k < slotCount; k += 1) {
    const slotStartMs = (boundariesCs[k] as number) * GIF_CS_MS;
    const slotDelayMs = ((boundariesCs[k + 1] as number) - (boundariesCs[k] as number)) * GIF_CS_MS;
    while (cursor < frames.length - 1 && (ends[cursor] as number) <= slotStartMs) {
      cursor += 1;
    }
    const previous = picks[picks.length - 1];
    if (previous && previous.sourceIndex === cursor) {
      previous.delayMs += slotDelayMs;
    } else {
      picks.push({ sourceIndex: cursor, delayMs: slotDelayMs });
    }
  }

  const delaysMs = picks.map((pick) => pick.delayMs);
  const durationMs = sumDelays(delaysMs);
  return {
    sourceIndices: picks.map((pick) => pick.sourceIndex),
    delaysMs,
    durationMs,
    effectiveFps: durationMs > 0 ? (picks.length * 1000) / durationMs : 0,
    reduced: picks.length < frames.length,
  };
}

export function effectiveFps(frameCount: number, durationMs: number): number {
  if (durationMs <= 0) return 0;
  return (frameCount * 1000) / durationMs;
}
