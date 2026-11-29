import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import React from "react";
import MeshView, { CHORD_CAP, chordCounts, drawMesh, meshArcs, meshSummary, spreadLabels, totalsByType } from "./MeshView.jsx";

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

const m = (key, by) => ({ key, by_type: by, total: Object.values(by).reduce((a, b) => a + b, 0) });
const MEMBERS = [m("v3-c7r", { perception: 40, action: 10 }), m("m4-c2", { communication: 3, lesson: 1 }), m("uno-q-1", {})];

let ctx;
let raf;
beforeEach(() => {
  ctx = fakeContext();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ctx);
  vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ left: 0, top: 0, width: 600, height: 320 }));
  raf = vi.fn(() => 1);
  globalThis.requestAnimationFrame = raf;
  globalThis.cancelAnimationFrame = vi.fn();
  window.matchMedia = vi.fn((q) => ({ matches: q.includes("reduce"), addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("mesh helpers", () => {
  it("one chord per record when under the cap", () => {
    const c = chordCounts(MEMBERS);
    expect(c.map((p) => [p.member, p.type, p.chords])).toEqual([
      ["v3-c7r", "perception", 40], ["v3-c7r", "action", 10], ["m4-c2", "communication", 3], ["m4-c2", "lesson", 1],
    ]);
  });

  it("samples to at most 600 chords, keeping one for small pairs", () => {
    const c = chordCounts([m("a", { perception: 100000, event: 50000 }), m("b", { policy: 1 })]);
    const total = c.reduce((s, p) => s + p.chords, 0);
    expect(total).toBeLessThanOrEqual(CHORD_CAP);
    expect(c.find((p) => p.type === "policy").chords).toBe(1);
    expect(c.find((p) => p.type === "perception").chords).toBeGreaterThan(c.find((p) => p.type === "event").chords);
  });

  it("puts members on the left and types on the right; zero arcs still have length", () => {
    const arcs = meshArcs(MEMBERS, totalsByType(MEMBERS));
    const mid = (a) => (a.a0 + a.a1) / 2;
    for (const a of arcs.filter((x) => x.kind === "member")) expect(Math.cos(mid(a))).toBeLessThan(0);
    for (const a of arcs.filter((x) => x.kind === "type")) expect(Math.cos(mid(a))).toBeGreaterThan(0);
    expect(arcs.filter((x) => x.kind === "type")).toHaveLength(9);
    for (const a of arcs) expect(a.a1).toBeGreaterThan(a.a0);
  });

  it("draws empty members and types dashed, and no chords for them", () => {
    const arcs = meshArcs(MEMBERS, totalsByType(MEMBERS));
    const c = fakeContext();
    drawMesh(c, { width: 600, height: 320, t: 0, animating: false }, { arcs, chords: chordCounts(MEMBERS), selected: null });
    const dashed = c.calls.filter(([n, a]) => n === "setLineDash" && a[0].length === 2).length;
    // uno-q-1, plus thought, decision, policy, event, system
    expect(dashed).toBe(6);
    expect(c.calls.filter(([n]) => n === "quadraticCurveTo")).toHaveLength(54);
  });
});

describe("label spacing", () => {
  it("pushes close labels apart and leaves spaced ones alone", () => {
    expect(spreadLabels([10, 12, 13, 100])).toEqual([10, 24, 38, 100]);
    expect(spreadLabels([50, 20])).toEqual([50, 20]);
  });
});

describe("MeshView (#505)", () => {
  it("lists each member's counts by type for screen readers, and the silent types", () => {
    const { container } = render(React.createElement(MeshView, { members: MEMBERS, scopeLabel: "echo-base" }));
    expect(container.querySelector("canvas").getAttribute("aria-hidden")).toBe("true");
    const items = within(screen.getByRole("list", { name: "echo-base: records by member and type" }))
      .getAllByRole("listitem").map((li) => li.textContent);
    expect(items).toEqual([
      "v3-c7r: 50 records (perception 40, action 10)",
      "m4-c2: 4 records (communication 3, lesson 1)",
      "uno-q-1: no records",
      "No records of type: thought, decision, policy, event, system",
    ]);
    expect(meshSummary(MEMBERS)[2]).toBe("uno-q-1: no records");
    expect(screen.getByText("3 members in echo-base")).toBeTruthy();
  });

  it("reduced motion: one static frame with every chord, no loop", () => {
    render(React.createElement(MeshView, { members: MEMBERS, scopeLabel: "echo-base" }));
    expect(raf).not.toHaveBeenCalled();
    expect(ctx.calls.filter(([n]) => n === "quadraticCurveTo")).toHaveLength(54);
  });
});
