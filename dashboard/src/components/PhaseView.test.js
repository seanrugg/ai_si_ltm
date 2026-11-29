import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import React from "react";
import PhaseView, { axisSeries, busiestMember, drawPhase, phasePoints, surgeBuckets } from "./PhaseView.jsx";

function fakeContext() {
  const calls = [];
  return new Proxy({ calls }, {
    get(obj, prop) {
      if (prop in obj) return obj[prop];
      return (...args) => { calls.push([prop, args]); };
    },
    set(obj, prop, value) {
      obj[prop] = value;
      return true;
    },
  });
}

const fill = (n, at = {}) => Array.from({ length: 24 }, (_, i) => (i in at ? at[i] : n));
function member(key, sbt, tele = fill(0)) {
  const total = Object.values(sbt).flat().reduce((a, b) => a + b, 0);
  return { key, total, by_type: {}, series_by_type: sbt, telemetry_series: tele };
}

const QUIET = member("jetson-mind", { perception: fill(1), event: fill(1) });
const BUSY = member("v3-c7r", { perception: fill(10, { 20: 200 }), event: fill(8, { 20: 90 }), action: fill(2) }, fill(4));

let ctx;
let raf;
beforeEach(() => {
  ctx = fakeContext();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ctx);
  vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ left: 0, top: 0, width: 400, height: 280 }));
  raf = vi.fn(() => 1);
  globalThis.requestAnimationFrame = raf;
  globalThis.cancelAnimationFrame = vi.fn();
  window.matchMedia = vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("phase helpers", () => {
  it("picks the busiest member", () => {
    expect(busiestMember([QUIET, BUSY]).key).toBe("v3-c7r");
    expect(busiestMember([])).toBeNull();
  });

  it("reads perception / event / action per bucket; hidden telemetry comes off perception", () => {
    const [p, e, a] = axisSeries(BUSY);
    expect([p[0], e[0], a[0]]).toEqual([10, 8, 2]);
    expect(axisSeries(BUSY, false)[0][0]).toBe(6);
    expect(axisSeries(member("x", {}))[2]).toEqual(fill(0));
  });

  it("marks a bucket at least double the member's median (≥5) as a surge", () => {
    const surges = surgeBuckets(axisSeries(BUSY));
    expect(surges[20]).toBe(true);
    expect(surges.filter(Boolean)).toHaveLength(1);
    expect(surgeBuckets(axisSeries(QUIET)).some(Boolean)).toBe(false); // median 2 < 5
  });

  it("scales each axis's log10 counts into [-1, 1]; a flat axis sits at 0", () => {
    const pts = phasePoints(axisSeries(BUSY));
    expect(pts).toHaveLength(24);
    for (const p of pts) for (const v of p) expect(v >= -1 && v <= 1).toBe(true);
    expect(pts[20][0]).toBeCloseTo(1); // perception's busiest bucket
    expect(pts[0][0]).toBeCloseTo(-1); // perception's quietest
    expect(pts[0][2]).toBe(0); // action is flat
    expect(phasePoints([fill(0), fill(0), fill(0)])[0]).toEqual([0, 0, 0]);
  });
});

describe("PhaseView (#505)", () => {
  it("says which member it shows and lists every bucket for screen readers", () => {
    const { container } = render(React.createElement(PhaseView, {
      members: [QUIET, BUSY], scopeLabel: "echo-base", since: "2026-11-28T00:00:00Z", bucketSeconds: 3600,
    }));
    expect(screen.getByText(/Busiest member in echo-base:/).textContent).toMatch(/v3-c7r \(752 records\) · 1 surge bucket in gold/);
    expect(container.querySelector("canvas").getAttribute("aria-hidden")).toBe("true");
    const list = screen.getByRole("list", { name: "v3-c7r: perception, event and action per bucket, oldest first" });
    const items = within(list).getAllByRole("listitem").map((li) => li.textContent);
    expect(items).toHaveLength(24);
    expect(items[0]).toMatch(/perception 10, event 8, action 2$/);
    expect(items[20]).toMatch(/perception 200, event 90, action 2 \(surge\)$/);
  });

  it("animates with the shared loop, and draws one static frame under reduced motion", () => {
    render(React.createElement(PhaseView, { members: [BUSY], scopeLabel: "echo-base" }));
    expect(raf).toHaveBeenCalled();
    cleanup();
    raf.mockClear();
    window.matchMedia = vi.fn((q) => ({ matches: q.includes("reduce"), addEventListener() {}, removeEventListener() {} }));
    render(React.createElement(PhaseView, { members: [BUSY], scopeLabel: "echo-base" }));
    expect(raf).not.toHaveBeenCalled();
    expect(ctx.calls.some(([name]) => name === "fillRect")).toBe(true);
  });

  it("says so when there are no members", () => {
    render(React.createElement(PhaseView, { members: [], scopeLabel: "echo-base" }));
    expect(screen.getByText("No member records in this window.")).toBeTruthy();
  });

  it("draws surge segments in gold and labels the axes", () => {
    const c = fakeContext();
    const strokes = [];
    const proxy = new Proxy(c, {
      set(obj, prop, value) {
        if (prop === "strokeStyle") strokes.push(value);
        obj[prop] = value;
        return true;
      },
      get: (obj, prop) => obj[prop],
    });
    const series = axisSeries(BUSY);
    drawPhase(proxy, { width: 400, height: 280, t: 0, animating: false }, { points: phasePoints(series), surges: surgeBuckets(series) });
    expect(strokes.filter((s) => s === "#E8A23A")).toHaveLength(2); // into and out of bucket 20
    const texts = c.calls.filter(([n]) => n === "fillText").map(([, a]) => a[0]);
    expect(texts).toEqual(expect.arrayContaining(["perception", "event", "action"]));
  });
});
