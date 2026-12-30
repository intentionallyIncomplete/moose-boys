import {
  PLAYBACK_RATE_MAX,
  PLAYBACK_RATE_MIN,
  SYNC_NUDGE_SETTLED_S,
  SYNC_NUDGE_THRESHOLD_S,
  SYNC_SEEK_THRESHOLD_S
} from "./constants.js";

/**
 * Server-authoritative target position at the client's estimated server time.
 * `position` is the position (seconds) at `updatedAt` (server epoch ms).
 */
export function targetPosition(
  position: number,
  updatedAt: number,
  playing: boolean,
  serverNowEst: number
): number {
  if (!playing) return position;
  return position + Math.max(0, serverNowEst - updatedAt) / 1000;
}

export type DriftAction =
  { kind: "none" } | { kind: "seek"; to: number } | { kind: "nudge"; rate: number };

/**
 * Decide how to correct local drift against the target.
 * - off by more than 1.5s → seek
 * - off by more than 0.3s → nudge playbackRate within 0.95–1.05
 * - within 0.1s → reset rate to 1
 */
export function driftAction(currentTime: number, target: number): DriftAction {
  const drift = currentTime - target;
  const abs = Math.abs(drift);
  if (abs > SYNC_SEEK_THRESHOLD_S) return { kind: "seek", to: target };
  if (abs > SYNC_NUDGE_THRESHOLD_S) {
    // Play faster when behind, slower when ahead. Clamp to the allowed range.
    const rate = 1 - drift * 0.1;
    return { kind: "nudge", rate: clamp(rate, PLAYBACK_RATE_MIN, PLAYBACK_RATE_MAX) };
  }
  if (abs <= SYNC_NUDGE_SETTLED_S) return { kind: "nudge", rate: 1 };
  return { kind: "none" };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Median of clock-offset samples (serverNow + rtt/2 − clientReceiveTime). */
export function medianOffset(samples: number[]): number {
  if (samples.length === 0) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}
