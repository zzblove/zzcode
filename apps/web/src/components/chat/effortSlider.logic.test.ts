import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_EFFORT_SLIDER_PREFERENCES,
  EFFORT_SLIDER_PALETTES,
  EFFORT_SLIDER_SPARKLES,
  clamp01,
  effortTextColors,
  energyForPosition,
  getEffortSliderPreferencesSnapshot,
  hexToRgb,
  indexForPosition,
  knobOffsetCss,
  mixRgb,
  paletteColorAt,
  positionForIndex,
  resetEffortSliderPreferencesForTests,
  starPlaybackRate,
  subscribeEffortSliderPreferences,
  updateEffortSliderPreferences,
} from "./effortSlider.logic";

describe("effortSlider math", () => {
  it("clamps and maps between discrete indices and continuous positions", () => {
    expect(clamp01(-0.25)).toBe(0);
    expect(clamp01(1.5)).toBe(1);
    expect(clamp01(Number.NaN)).toBe(0);

    expect(positionForIndex(0, 1)).toBe(1);
    expect(positionForIndex(0, 4)).toBe(0);
    expect(positionForIndex(1, 4)).toBeCloseTo(1 / 3, 5);
    expect(positionForIndex(3, 4)).toBe(1);

    expect(indexForPosition(0.1, 4)).toBe(0);
    expect(indexForPosition(0.45, 4)).toBe(1);
    expect(indexForPosition(0.65, 4)).toBe(2);
    expect(indexForPosition(0.95, 4)).toBe(3);
    expect(indexForPosition(0.5, 1)).toBe(0);
  });

  it("computes progressive energy, knob offset, and sparkle playback rate", () => {
    expect(energyForPosition(0)).toBe(0);
    expect(energyForPosition(1 / 3)).toBe(0);
    expect(energyForPosition(2 / 3)).toBeCloseTo(0.5, 5);
    expect(energyForPosition(1)).toBe(1);

    expect(knobOffsetCss(0)).toBe("calc(0% + 15px)");
    expect(knobOffsetCss(0.5)).toBe("calc(50% + 0px)");
    expect(knobOffsetCss(1)).toBe("calc(100% + -15px)");

    expect(EFFORT_SLIDER_SPARKLES).toHaveLength(18);
    expect(EFFORT_SLIDER_SPARKLES[0]).toMatchObject({
      "--spark-y": expect.stringContaining("%"),
      "--spark-duration": expect.stringContaining("s"),
      "--spark-delay": expect.stringContaining("s"),
    });
    expect(starPlaybackRate(0)).toBe(1);
    expect(starPlaybackRate(1)).toBeCloseTo(2.5, 5);
  });

  it("interpolates 3-stop palette colors and text contrast colors", () => {
    expect(hexToRgb("#bfd993")).toEqual([191, 217, 147]);
    expect(mixRgb([0, 0, 0], [100, 200, 250], 0.5)).toBe("rgb(50, 100, 125)");

    const classic = EFFORT_SLIDER_PALETTES.classic;
    expect(paletteColorAt(0, classic)).toBe("rgb(191, 217, 147)");
    expect(paletteColorAt(2 / 3, classic)).toBe("rgb(185, 154, 89)");
    expect(paletteColorAt(1, classic)).toBe("rgb(207, 146, 182)");

    expect(effortTextColors(0, "off", "classic")).toBeNull();
    expect(effortTextColors(0, "none", "classic")).toBeNull();
    expect(effortTextColors(0, null, "classic")).toBeNull();
    expect(effortTextColors(1, "max", "classic")).toEqual({
      light: "rgb(137, 53, 95)",
      dark: "rgb(234, 178, 208)",
    });
    expect(effortTextColors(1, "high", "amethyst")).toEqual({
      light: "rgb(86, 59, 113)",
      dark: "rgb(230, 206, 254)",
    });
  });
});

describe("effortSlider preferences store", () => {
  beforeEach(() => {
    resetEffortSliderPreferencesForTests();
  });

  it("persists palette and maxEffect updates and notifies subscribers", () => {
    expect(getEffortSliderPreferencesSnapshot()).toEqual(DEFAULT_EFFORT_SLIDER_PREFERENCES);
    let calls = 0;
    const unsubscribe = subscribeEffortSliderPreferences(() => {
      calls += 1;
    });

    updateEffortSliderPreferences({ palette: "glacier", maxEffect: "ultracode" });
    expect(calls).toBe(1);
    expect(getEffortSliderPreferencesSnapshot()).toEqual({
      palette: "glacier",
      maxEffect: "ultracode",
    });

    // Updating with identical values is a no-op.
    updateEffortSliderPreferences({ palette: "glacier" });
    expect(calls).toBe(1);
    unsubscribe();
  });
});
