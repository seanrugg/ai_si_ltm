import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import React from "react";
import OrbitalView, {
  PARTICLE_CAP, PITCH, drawOrbital, emptyShells, geometry, particleCounts, shellAt, shellRadius, summaryLines, typeForShell,
} from "./OrbitalView.jsx";
import { backingSize } from "../lib/useCanvasLoop.js";
import { clearGlowCache } from "../lib/light.js";
import { SHELLS, TYPE_SHELL } from "../lib/activity.js";
import { api } from "../api/client.js";

vi.mock("../api/client.js", () => ({ api: vi.fn(() => Promise.resolve({ streams: [{ tag: "vision", n: 3 }] })) }));

const W = 400;
const H = 280;
const BY_TYPE = { perception: 7264, action: 6530, communication: 38, event: 4210 };

// A 2D context that records calls and ignores everything else.
function fakeContext() {
  const calls = [];
  const target = { calls };
  return new Proxy(target, {
    get(obj, prop) {
      if (prop in obj) return obj[prop];
      if (prop === "createRadialGradient") return () => ({ addColorStop() {} });
      return (...args) => {
        calls.push([prop, args]);
        return undefined;
      };
    },
    set(obj, prop, value) {
      obj[prop] = value;
      return true;
    },
  });
}

let ctx;
let rafSpy;
let cafSpy;
let ioCallback;
let mediaReduce;

beforeEach(() => {
  ctx = fakeContext();
  mediaReduce = false;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ctx);
  vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect").mockImplementation(() => ({
    left: 0, top: 0, width: W, height: H, right: W, bottom: H, x: 0, y: 0,
  }));
  window.matchMedia = vi.fn((q) => ({
    matches: q.includes("reduce") ? mediaReduce : false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  rafSpy = vi.fn(() => 7);
  cafSpy = vi.fn();
  globalThis.requestAnimationFrame = rafSpy;
  globalThis.cancelAnimationFrame = cafSpy;
  globalThis.IntersectionObserver = class {
    constructor(cb) {
      ioCallback = cb;
    }
    observe() {}
    disconnect() {}
  };
  api.mockClear();
});

afterEach(() => {
  cleanup();
  clearGlowCache();
  vi.restoreAllMocks();
  delete globalThis.IntersectionObserver;
});

function show(props = {}) {
  return render(React.createElement(OrbitalView, {
    label: "echo-base", byType: BY_TYPE, hours: 24, swarm: "echo-base", includeTelemetry: true, ...props,
  }));
}

describe("shell hit-testing (pure)", () => {
  const { cx, cy, R } = geometry(W, H);

  it("finds each shell on its tilted equator, in any direction", () => {
    const squash = Math.sin(PITCH);
    for (let i = 0; i < SHELLS.length; i++) {
      const r = shellRadius(i) * R;
      expect(shellAt(cx + r, cy, W, H)).toBe(i);
      expect(shellAt(cx - r, cy, W, H)).toBe(i);
      expect(shellAt(cx, cy - r * squash, W, H)).toBe(i);
      expect(shellAt(cx - r * Math.SQRT1_2, cy + r * Math.SQRT1_2 * squash, W, H)).toBe(i);
    }
  });

  it("misses the center, the gaps between shells and outside", () => {
    expect(shellAt(cx, cy, W, H)).toBe(-1);
    expect(shellAt(cx + ((shellRadius(1) + shellRadius(2)) / 2) * R, cy, W, H)).toBe(-1);
    expect(shellAt(cx + 1.2 * R, cy, W, H)).toBe(-1);
    expect(shellAt(1, 1, 0, 0)).toBe(-1);
  });

  it("picks the busiest type on a shell, then cycles", () => {
    const think = TYPE_SHELL.thought;
    expect(typeForShell(think, { decision: 3 }, null)).toBe("decision");
    expect(typeForShell(think, { decision: 3 }, "decision")).toBe("thought");
    expect(typeForShell(think, {}, "thought")).toBe("decision");
    expect(typeForShell(TYPE_SHELL.perception, {}, null)).toBe("perception");
    expect(typeForShell(99, {}, null)).toBeNull();
  });
});

describe("particles and shells", () => {
  it("count ∝ log10(n+1), at least 1 per type with records", () => {
    const c = particleCounts({ perception: 9, action: 1, thought: 0 });
    expect(c.perception).toBe(36);
    expect(c.action).toBe(11);
    expect(c.thought).toBe(0);
  });

  it("caps the total", () => {
    const huge = Object.fromEntries(["perception", "thought", "decision", "action", "communication", "lesson",
      "policy", "event", "system"].map((t) => [t, 10 ** 9]));
    const c = particleCounts(huge);
    const total = Object.values(c).reduce((a, b) => a + b, 0);
    expect(total).toBeLessThanOrEqual(PARTICLE_CAP);
    expect(Object.values(c).every((n) => n >= 1)).toBe(true);
  });

  it("marks shells with no records as empty", () => {
    expect(emptyShells(BY_TYPE)).toEqual([false, true, false, false, true, false]);
  });

  it("backing store follows devicePixelRatio, capped at 2", () => {
    expect(backingSize(400, 280, 1.5)).toEqual({ width: 600, height: 420, ratio: 1.5 });
    expect(backingSize(400, 280, 3).ratio).toBe(2);
    expect(backingSize(400, 280, undefined).ratio).toBe(1);
  });
});

describe("OrbitalView (#504)", () => {
  it("hides the canvas and lists counts per type for screen readers", () => {
    const { container } = show();
    expect(container.querySelector("canvas").getAttribute("aria-hidden")).toBe("true");
    const list = screen.getByRole("list", { name: "echo-base: records by type" });
    const items = within(list).getAllByRole("listitem").map((li) => li.textContent);
    expect(items).toEqual(summaryLines(BY_TYPE));
    expect(items).toContain("perception: 7,264 records");
    expect(items).toContain("thought: 0 records");
    expect(items).toHaveLength(9);
  });

  it("draws empty shells dashed", () => {
    mediaReduce = true;
    show();
    const dashes = ctx.calls.filter(([name, args]) => name === "setLineDash" && args[0].length === 2);
    expect(dashes.length).toBe(2); // Think and Learn & govern
  });

  it("reduced motion: one static frame, no animation loop", () => {
    mediaReduce = true;
    show();
    expect(rafSpy).not.toHaveBeenCalled();
    expect(ctx.calls.some(([name]) => name === "fillRect")).toBe(true);
  });

  it("animates otherwise, and pauses when the tab is hidden or the view is offscreen", () => {
    show();
    expect(rafSpy).toHaveBeenCalledTimes(1);

    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(cafSpy).toHaveBeenCalledTimes(1);
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(rafSpy).toHaveBeenCalledTimes(2);

    act(() => ioCallback([{ isIntersecting: false }]));
    expect(cafSpy).toHaveBeenCalledTimes(2);
    act(() => ioCallback([{ isIntersecting: true }]));
    expect(rafSpy).toHaveBeenCalledTimes(3);
  });

  it("a click on a shell picks a type on it", () => {
    const onPickType = vi.fn();
    const { container } = show({ onPickType });
    const { cx, cy, R } = geometry(W, H);
    const canvas = container.querySelector("canvas");
    fireEvent.click(canvas, { clientX: cx + shellRadius(TYPE_SHELL.communication) * R, clientY: cy });
    expect(onPickType).toHaveBeenCalledWith("communication");
    fireEvent.click(canvas, { clientX: cx, clientY: cy });
    expect(onPickType).toHaveBeenCalledTimes(1);
  });

  it("fetches streams for the selected type only when this view shows the selection", async () => {
    show({ selectedType: "perception", showSelection: false });
    expect(api).not.toHaveBeenCalled();
    cleanup();
    show({ selectedType: "perception", showSelection: true, includeTelemetry: false });
    expect(api).toHaveBeenCalledWith("/admin/activity/breakdown", {
      params: { type: "perception", hours: 24, swarm: "echo-base", include_telemetry: "false" },
    });
    cleanup();
    api.mockClear();
    show({ selectedType: "thought", showSelection: true });
    expect(api).not.toHaveBeenCalled(); // nothing to break down
  });
});

describe("drawOrbital", () => {
  const frame = { width: W, height: H, t: 0, animating: false };

  it("draws one arc per stream in the wedge and a leader label", () => {
    const c = fakeContext();
    drawOrbital(c, frame, {
      particles: [], byType: BY_TYPE, selected: "perception",
      streams: [{ tag: "vision", n: 3 }, { tag: "audio", n: 2 }, { tag: "battery", n: 1 }],
    });
    const arcs = c.calls.filter(([name, args]) => name === "arc" && args[2] === shellRadius(0) * geometry(W, H).R);
    expect(arcs).toHaveLength(3);
    const texts = c.calls.filter(([name]) => name === "fillText").map(([, args]) => args[0]);
    expect(texts).toContain("perception: 7,264 records");
    expect(texts).toContain("vision · audio · battery");
  });

  it("an empty type gets a dashed wedge arc and a 0 label", () => {
    const c = fakeContext();
    drawOrbital(c, frame, { particles: [], byType: BY_TYPE, selected: "thought", streams: null });
    const texts = c.calls.filter(([name]) => name === "fillText").map(([, args]) => args[0]);
    expect(texts).toContain("thought: 0 records");
  });
});
