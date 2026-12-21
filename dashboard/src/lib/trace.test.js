import { describe, expect, it } from "vitest";
import { bucketAt, peakIndex, traceArea, tracePath, tracePoints } from "./trace.js";

const numbers = (d) => [...d.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);

describe("signal trace geometry", () => {
  it("puts each bucket at its centre, the peak highest and zero on the floor", () => {
    const p = tracePoints([0, 5, 10, 0]);
    expect(p.map((q) => q.x)).toEqual([12.5, 37.5, 62.5, 87.5]);
    expect(p[2].y).toBeLessThan(p[1].y);
    expect(p[1].y).toBeLessThan(p[0].y);
    expect(p[3].y).toBe(p[0].y);
  });

  it("draws an empty or all-zero series as a flat line, with no NaN", () => {
    for (const s of [[], [0], [0, 0, 0], undefined]) {
      const d = tracePath(tracePoints(s));
      expect(d).not.toMatch(/NaN|Infinity/);
      expect(new Set(numbers(d).map(([, y]) => y)).size).toBe(1);
    }
    expect(traceArea([])).toBe("");
  });

  it("never overshoots: every segment stays between its two buckets", () => {
    const p = tracePoints([3, 9, 5, 2, 9, 5, 11, 12, 2, 2, 2, 5, 9, 2, 2]);
    const pts = numbers(tracePath(p)).slice(1); // [c1, c2, end] per segment
    for (let i = 0; i < p.length - 1; i++) {
      const [lo, hi] = [p[i].y, p[i + 1].y].sort((a, b) => a - b);
      for (const [, y] of pts.slice(i * 3, i * 3 + 3)) {
        expect(y).toBeGreaterThanOrEqual(lo - 0.01);
        expect(y).toBeLessThanOrEqual(hi + 0.01);
      }
    }
  });

  it("finds the peak (latest on a tie) and the bucket under a position", () => {
    expect(peakIndex([1, 7, 7, 2])).toBe(2);
    expect(peakIndex([0, 0])).toBe(-1);
    expect(bucketAt(0, 24)).toBe(0);
    expect(bucketAt(0.5, 24)).toBe(12);
    expect(bucketAt(1, 24)).toBe(23);
    expect(bucketAt(-0.2, 24)).toBe(0);
  });
});
