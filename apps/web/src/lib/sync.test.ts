import { describe, expect, it } from "vitest";
import {
  PLAYBACK_RATE_MAX,
  PLAYBACK_RATE_MIN,
  driftAction,
  medianOffset,
  targetPosition
} from "@moose-boys/shared";
import { renderSegments } from "./linkify";

describe("playback sync math (shared)", () => {
  it("targetPosition extrapolates only while playing", () => {
    expect(targetPosition(10, 1_000_000, true, 1_003_000)).toBeCloseTo(13, 5);
    expect(targetPosition(10, 1_000_000, false, 1_003_000)).toBe(10);
    expect(targetPosition(10, 1_000_000, true, 999_000)).toBe(10); // never negative drift
  });

  it("driftAction: seek beyond 1.5s, nudge within 0.3–1.5s, settle within 0.1s, none in between", () => {
    const seek = driftAction(10, 12.2);
    expect(seek).toEqual({ kind: "seek", to: 12.2 });

    const behind = driftAction(10, 11);
    expect(behind.kind).toBe("nudge");
    if (behind.kind === "nudge") {
      expect(behind.rate).toBeGreaterThan(1);
      expect(behind.rate).toBeLessThanOrEqual(PLAYBACK_RATE_MAX);
    }
    const ahead = driftAction(12, 11);
    if (ahead.kind === "nudge") {
      expect(ahead.rate).toBeLessThan(1);
      expect(ahead.rate).toBeGreaterThanOrEqual(PLAYBACK_RATE_MIN);
    }

    // Huge drift would exceed the allowed rate range; it must be clamped.
    const bigBehind = driftAction(0, 1.4);
    if (bigBehind.kind === "nudge") expect(bigBehind.rate).toBeLessThanOrEqual(PLAYBACK_RATE_MAX);

    expect(driftAction(10, 10.05)).toEqual({ kind: "nudge", rate: 1 });
    expect(driftAction(10, 10.2)).toEqual({ kind: "none" });
    expect(driftAction(10.2, 10)).toEqual({ kind: "none" });
  });

  it("medianOffset averages cleanly for odd and even sample counts", () => {
    expect(medianOffset([])).toBe(0);
    expect(medianOffset([5])).toBe(5);
    expect(medianOffset([10, 2, 6])).toBe(6);
    expect(medianOffset([1, 3, 5, 7])).toBe(4);
  });
});

describe("chat text rendering (no HTML)", () => {
  it("keeps plain text as text, links only http(s), renders known emote tokens", () => {
    const segs = renderSegments("hi :smile: https://example.com/x and :unknown: done");
    expect(segs).toEqual([
      { type: "text", value: "hi " },
      { type: "emote", token: ":smile:", glyph: "😄" },
      { type: "text", value: " " },
      { type: "link", href: "https://example.com/x", value: "https://example.com/x" },
      { type: "text", value: " and :unknown: done" }
    ]);
    // javascript: URLs are never linkified.
    const evil = renderSegments("javascript:alert(1)");
    expect(evil.every((s) => s.type === "text")).toBe(true);
  });
});
