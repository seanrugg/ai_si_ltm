import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import React from "react";
import { MemoryRouter } from "react-router-dom";
import CategoryDetail, { breakdownParams, shareOf } from "./CategoryDetail.jsx";
import { useApi } from "../api/useApi.js";
import { TYPE_COLORS } from "../lib/activity.js";

let response;
vi.mock("../api/useApi.js", () => ({
  useApi: vi.fn(() => ({ data: response, error: null, loading: false, reload: () => {} })),
}));

const SINCE = "2026-11-28T00:00:00+00:00";

function breakdown(over = {}) {
  return {
    type: "perception", hours: 24, bucket_seconds: 3600, since: SINCE, total: 50,
    streams: [{ tag: "vision", n: 30 }, { tag: "audio", n: 12 }],
    flags: { telemetry: 7, internal: 2 }, untagged: 3,
    sources: [{ sw: "sidecar/0.4", n: 50 }],
    members: [{ agent: "v3-c7r", n: 40 }, { agent: "m4-c2", n: 10 }],
    series: Array.from({ length: 24 }, (_, i) => (i === 5 ? 20 : i === 6 ? 30 : 0)),
    latest: [
      { agent: "v3-c7r", seq: 9, ts: "2026-11-28T23:00:00+00:00", summary: "<b>Saw a face</b>" },
      { agent: "v3-c7r", seq: 8, ts: "2026-11-28T22:00:00+00:00", summary: "Heard his name" },
    ],
    sampled: false,
    ...over,
  };
}

function show(props = {}) {
  return render(
    React.createElement(
      MemoryRouter,
      null,
      React.createElement(CategoryDetail, {
        type: "perception", swarm: "echo-base", scopeLabel: "echo-base", scopeTotal: 200,
        hours: 24, includeTelemetry: true, ...props,
      }),
    ),
  );
}

beforeEach(() => {
  response = breakdown();
  useApi.mockClear();
});
afterEach(() => cleanup());

describe("breakdownParams", () => {
  it("passes window, scope and telemetry setting", () => {
    expect(breakdownParams({ type: "action", hours: 168, swarm: "echo-base", includeTelemetry: false }))
      .toEqual({ type: "action", hours: 168, swarm: "echo-base", include_telemetry: "false" });
    expect(breakdownParams({ type: "action", hours: 24, swarm: "none", includeTelemetry: true }).swarm).toBe("none");
    expect(breakdownParams({ type: "action", hours: 24, member: "v3-c7r", includeTelemetry: true }))
      .toEqual({ type: "action", hours: 24, member: "v3-c7r", include_telemetry: "true" });
    expect("swarm" in breakdownParams({ type: "action", hours: 24, includeTelemetry: true })).toBe(false);
  });
});

describe("shareOf", () => {
  it("rounds, marks tiny shares and handles an empty scope", () => {
    expect(shareOf(50, 200)).toBe("25%");
    expect(shareOf(1, 1000)).toBe("<1%");
    expect(shareOf(0, 10)).toBe("0%");
    expect(shareOf(5, 0)).toBe("");
  });
});

describe("CategoryDetail (#503)", () => {
  it("requests the breakdown with the page's settings", () => {
    show({ includeTelemetry: false, hours: 168, swarm: "none", scopeLabel: "Free agents" });
    expect(useApi).toHaveBeenCalledWith("/admin/activity/breakdown", {
      type: "perception", hours: 168, swarm: "none", include_telemetry: "false",
    });
  });

  it("shows count and share of the group total", () => {
    const { container } = show();
    expect(container.querySelector(".text-3xl").textContent).toBe("50");
    expect(screen.getByText(/25% of echo-base's 200 records in this window/)).toBeTruthy();
  });

  it("lists streams, flags, untagged, members, sources", () => {
    show();
    const streams = within(screen.getByRole("region", { name: "Streams" }));
    expect(streams.getByText("vision")).toBeTruthy();
    expect(streams.getByText("30")).toBeTruthy();
    expect(streams.getByText(/7 records tagged telemetry · 2 records tagged internal · 3 records with no other tag/)).toBeTruthy();
    const members = within(screen.getByRole("region", { name: "Members and sources" }));
    expect(members.getByRole("link", { name: "v3-c7r" }).getAttribute("href")).toContain("/timeline?agent=v3-c7r&type=perception");
    expect(members.getByText("sidecar/0.4")).toBeTruthy();
  });

  it("links the latest records and renders summaries as text, never HTML", () => {
    const { container } = show();
    const latest = within(screen.getByRole("region", { name: "Latest records" }));
    expect(latest.getByRole("link", { name: "v3-c7r:9" }).getAttribute("href")).toContain("/record/v3-c7r/9");
    expect(latest.getByText(/<b>Saw a face<\/b>/)).toBeTruthy();
    expect(container.querySelector("b")).toBeNull();
  });

  it("gives the histogram a text equivalent", () => {
    show();
    const list = screen.getByRole("list", { name: "perception records per bucket, oldest first" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(24);
    expect(items[6].textContent).toMatch(/30 records$/);
    expect(items[0].textContent).toMatch(/0 records$/);
  });

  it("uses the type's color from TYPE_COLORS", () => {
    const { container } = show();
    const colored = [...container.querySelectorAll("[style*='background-color']")];
    expect(colored.length).toBeGreaterThan(0);
    const expected = document.createElement("span");
    expected.style.backgroundColor = TYPE_COLORS.perception;
    for (const el of colored) expect(el.style.backgroundColor).toBe(expected.style.backgroundColor);
  });

  it("explains a type with no records instead of an empty panel", () => {
    response = breakdown({ type: "thought", total: 0, streams: [], members: [], sources: [], latest: [],
      series: new Array(24).fill(0), flags: { telemetry: 0, internal: 0 }, untagged: 0 });
    show({ type: "thought" });
    expect(screen.getByText(/No member of echo-base emitted/).textContent)
      .toMatch(/No member of echo-base emitted thought records in this window/);
    expect(screen.queryByRole("region", { name: "Streams" })).toBeNull();
  });

  it("notes when tag counts are sampled", () => {
    response = breakdown({ sampled: true });
    show();
    expect(screen.getByText(/newest 20,000 records only/)).toBeTruthy();
  });
});
