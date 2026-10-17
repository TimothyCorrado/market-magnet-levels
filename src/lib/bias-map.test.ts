/// <reference types="bun" />
import { describe, expect, test } from "bun:test";
import { buildBiasMap, gravityAlignment } from "./bias-map";

describe("isolated Bias Meter map", () => {
  const levels = [{ strike: 757, m: -49.3 }, { strike: 760, m: -69.9 }, { strike: 765, m: -99.6 }, { strike: 768, m: -52.3 }, { strike: 772, m: -146.3 }, { strike: 775, m: 83.6 }];
  const active = levels.filter((r) => Math.abs(r.m) >= 88);
  test("navigation includes below-threshold 768, 760 and 757", () => {
    const map = buildBiasMap(levels, active, 769.15);
    expect(map.below.slice(0, 3).map((r) => r.strike)).toEqual([768, 765, 760]);
    expect(map.next.map((r) => r.strike)).toEqual([760, 757]);
  });
  test("more than 30% drop from 146.3 to 99.6 selects 765, with 760 secondary", () => {
    const map = buildBiasMap(levels, active, 769.15);
    expect(map.primary?.strike).toBe(765);
    expect(map.next[0]?.strike).toBe(760);
    expect(map.reason).toBe("drop");
  });
  test("exactly 30% drop does not qualify", () => {
    const rows = [{ strike: 772, m: -100 }, { strike: 765, m: -70 }];
    expect(buildBiasMap(rows, rows, 769).primary).toBeNull();
  });
  test("nearest negative flanks determine regime and stronger upper wall points down", () => {
    const rows = [{ strike: 765, m: -102 }, { strike: 772, m: -139 }];
    const map = buildBiasMap(rows, rows, 768.78);
    expect(map.betweenNegatives).toBe(true);
    expect(map.flankDirection).toBe("down");
    expect((map.upper?.m ?? 0) + (map.lower?.m ?? 0)).toBe(-241);
    expect(buildBiasMap(rows, rows, 765).betweenNegatives).toBe(false);
  });
  test("gravity retains signed pull, uses 0.5 offset and absolute-weight center", () => {
    const rows = [{ strike: 768, m: -53.1 }, { strike: 772, m: -137.9 }, { strike: 775, m: 75.5 }];
    const map = buildBiasMap(rows, [], 769.15);
    const expected = [-53.1 / 1.65, -137.9 / 3.35, 75.5 / 6.35];
    expect(map.totalPull).toBeCloseTo(expected.reduce((a, b) => a + b, 0), 8);
    expect(map.gravityPrice).toBeCloseTo((768 * Math.abs(expected[0]) + 772 * Math.abs(expected[1]) + 775 * Math.abs(expected[2])) / expected.reduce((a, b) => a + Math.abs(b), 0), 8);
    expect(map.topPulls.map((r) => r.strike)).toEqual([772, 768, 775]);
  });
  test("empty and zero data never invent a gravity target", () => {
    expect(buildBiasMap([], [], 769).gravityPrice).toBeNull();
    expect(buildBiasMap([{ strike: 769, m: 0 }], [], 769).gravityPrice).toBeNull();
    expect(buildBiasMap([{ strike: 769, m: 10 }], [], 769).totalPull).toBe(20);
  });
  test("VWAP alignment compares both directions and never substitutes example VWAP", () => {
    expect(gravityAlignment(769.28, 768, 771.17)).toBe("opposed");
    expect(gravityAlignment(769.28, 772, 768)).toBe("opposed");
    expect(gravityAlignment(769.28, 772, 771.17)).toBe("aligned");
    expect(gravityAlignment(769.28, 772, null)).toBe("unavailable");
  });
});