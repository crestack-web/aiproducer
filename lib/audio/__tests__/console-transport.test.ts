import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isTrackAudible,
  getCaptureLatencyCompMs,
  type MixerSnapshot,
} from "../console-transport";

describe("isTrackAudible", () => {
  it("mutes win", () => {
    const mixer: MixerSnapshot = {
      muted: new Set(["a"]),
      soloed: new Set(),
      gainDb: new Map(),
    };
    assert.equal(isTrackAudible("a", mixer), false);
    assert.equal(isTrackAudible("b", mixer), true);
  });

  it("supports multi-solo", () => {
    const mixer: MixerSnapshot = {
      muted: new Set(),
      soloed: new Set(["lead", "harmony"]),
      gainDb: new Map(),
    };
    assert.equal(isTrackAudible("lead", mixer), true);
    assert.equal(isTrackAudible("harmony", mixer), true);
    assert.equal(isTrackAudible("beat", mixer), false);
  });

  it("empty solo means all unmuted audible", () => {
    const mixer: MixerSnapshot = {
      muted: new Set(["x"]),
      soloed: new Set(),
      gainDb: new Map(),
    };
    assert.equal(isTrackAudible("y", mixer), true);
  });
});

describe("getCaptureLatencyCompMs", () => {
  it("returns a non-negative compensation within a sane range", () => {
    const ms = getCaptureLatencyCompMs();
    assert.ok(ms >= 0);
    assert.ok(ms <= 250);
  });
});
