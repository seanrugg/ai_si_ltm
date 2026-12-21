import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import React from "react";
import { MemoryRouter } from "react-router-dom";
import Activity from "./Activity.jsx";
import { useApi } from "../api/useApi.js";

// The orbital views (#504) fetch streams through the client and draw on a canvas.
vi.mock("../api/client.js", () => ({ api: vi.fn(() => Promise.resolve({ streams: [] })) }));
HTMLCanvasElement.prototype.getContext = () => null;

// Mirrors the mock pattern in Members.test.js: replace useApi with a fake so the
// page renders without a server and we can inspect the call it makes.
let pageData;
vi.mock("../api/useApi.js", () => ({
  useApi: vi.fn((path, params) => {
    if (path === "/admin/activity/breakdown") {
      return {
        data: {
          type: params.type, hours: 24, bucket_seconds: 3600, since: "2026-11-28T00:00:00+00:00",
          total: params.type === "thought" ? 0 : 5, streams: [], flags: { telemetry: 0, internal: 0 }, untagged: 0,
          sources: [], members: [], series: new Array(24).fill(0), latest: [], sampled: false,
        },
        error: null, loading: false, reload: () => {},
      };
    }
    if (path === "/admin/timeline") {
      const records = [{ agent: "vector", seq: 7, ts: "2026-11-28T00:10:00+00:00", type: "event", summary: "docked" }];
      return { data: { records }, error: null, loading: false, reload: () => {} };
    }
    if (path === "/admin/activity" && params?.group === "member") {
      return { data: { groups: [] }, error: null, loading: false, reload: () => {} };
    }
    return { data: pageData, error: null, loading: false, reload: () => {} };
  }),
}));

const zeros = () => new Array(24).fill(0);
function group(key, byType) {
  const total = Object.values(byType).reduce((a, b) => a + b, 0);
  return { key, total, previous_total: total, telemetry: 0, by_type: byType, series: zeros(),
    series_by_type: {}, telemetry_series: zeros() };
}

beforeEach(() => {
  pageData = {
    since: "2026-11-28T00:00:00+00:00", bucket_seconds: 3600,
    groups: [group("echo-base", { perception: 6, action: 4 }), group(null, { event: 2 })],
  };
  useApi.mockClear();
});

afterEach(() => {
  cleanup();
});

function renderAt(url) {
  return render(React.createElement(MemoryRouter, { initialEntries: [url] }, React.createElement(Activity)));
}

function panel() {
  return document.getElementById("detail-panel");
}

function scope() {
  const nav = within(panel()).getByRole("navigation", { name: "Scope" });
  return within(nav).getAllByRole("listitem").map((li) => li.textContent.replace("›", "").trim()).join(" › ");
}

function breakdownCalls() {
  return useApi.mock.calls.filter(([p]) => p === "/admin/activity/breakdown").map(([, params]) => params);
}

describe("Activity page (#426)", () => {
  it("sends the hours query as top-level useApi params", async () => {
    renderAt("/activity?hours=168");
    await waitFor(() => expect(useApi).toHaveBeenCalledWith("/admin/activity", { hours: 168 }));
  });
});

describe("Activity cards (#504)", () => {
  it("each swarm card has an orbital view with a hidden per-type summary, and keeps trend and Surge", () => {
    pageData.groups[0].previous_total = 5; // 10 records vs 5: a surge (isSurge)
    renderAt("/activity");
    const list = screen.getByRole("list", { name: "echo-base: records by type" });
    expect(within(list).getByText("perception: 6 records")).toBeTruthy();
    expect(within(list).getByText("thought: 0 records")).toBeTruthy();
    expect(screen.getByRole("list", { name: "Free agents: records by type" })).toBeTruthy();
    expect(screen.getByText("Surge")).toBeTruthy();
    expect(screen.getByRole("img", { name: "echo-base: records per bucket" })).toBeTruthy();
    expect(screen.queryByRole("group", { name: "echo-base by record type" })).toBeNull(); // stacked bar replaced
  });
});

describe("Activity views (#505)", () => {
  function viewButtons() {
    return within(screen.getByRole("group", { name: "View" })).getAllByRole("button");
  }

  it("defaults to Orbital and switches with aria-pressed", () => {
    renderAt("/activity");
    expect(viewButtons().map((b) => [b.textContent, b.getAttribute("aria-pressed")])).toEqual([
      ["Orbital", "true"], ["Phase space", "false"], ["Mesh", "false"],
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Mesh" }));
    expect(screen.getByRole("button", { name: "Mesh" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("list", { name: "echo-base: records by type" })).toBeNull();
    expect(useApi).toHaveBeenCalledWith("/admin/activity", { hours: 24, group: "member", swarm: "echo-base" });
    expect(useApi).toHaveBeenCalledWith("/admin/activity", { hours: 24, group: "member", swarm: "none" });
  });

  it("restores the view from ?view= on load, and keeps it when the window changes", () => {
    renderAt("/activity?view=phase&hours=168");
    expect(screen.getByRole("button", { name: "Phase space" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "24h" }));
    expect(screen.getByRole("button", { name: "Phase space" }).getAttribute("aria-pressed")).toBe("true");
    expect(useApi).toHaveBeenLastCalledWith("/admin/activity", { hours: 24, group: "member", swarm: "none" });
  });

  it("ignores an unknown ?view=", () => {
    renderAt("/activity?view=bogus");
    expect(screen.getByRole("button", { name: "Orbital" }).getAttribute("aria-pressed")).toBe("true");
  });
});

describe("Activity detail panel (#503)", () => {
  it("is closed until something is picked", () => {
    renderAt("/activity");
    expect(panel()).toBeNull();
  });

  it("a type chip opens the type across all swarms", () => {
    renderAt("/activity");
    const chip = screen.getAllByRole("button", { name: /^action/ })[0];
    fireEvent.click(chip);
    expect(chip.getAttribute("aria-pressed")).toBe("true");
    expect(panel().getAttribute("aria-live")).toBe("polite");
    expect(scope()).toBe("All swarms › action");
    const last = breakdownCalls().at(-1);
    expect(last).toEqual({ type: "action", hours: 24, include_telemetry: "true" });
    expect(within(panel()).getByText(/42% of all 12 records/)).toBeTruthy();
  });

  it("a swarm name opens the swarm; a chip then narrows within it", () => {
    renderAt("/activity");
    fireEvent.click(screen.getByRole("button", { name: "echo-base" }));
    expect(scope()).toBe("All swarms › echo-base");
    expect(within(panel()).getByRole("button", { name: "Show as table" })).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: /^perception/ })[0]);
    expect(scope()).toBe("All swarms › echo-base › perception");
    expect(breakdownCalls().at(-1)).toMatchObject({ type: "perception", swarm: "echo-base" });
  });

  it("swarm name then chip opens that type within that swarm; free agents are swarm=none", () => {
    renderAt("/activity");
    fireEvent.click(screen.getByRole("button", { name: "Free agents" }));
    fireEvent.click(screen.getAllByRole("button", { name: /^event/ })[0]);
    expect(scope()).toBe("All swarms › Free agents › event");
    expect(breakdownCalls().at(-1)).toMatchObject({ type: "event", swarm: "none" });
  });

  it("crumbs widen the scope and Clear type goes back to the swarm", () => {
    renderAt("/activity");
    const name = () => screen.getByRole("button", { name: "echo-base" });
    const chip = () => screen.getAllByRole("button", { name: /^action/ })[0];
    fireEvent.click(name());
    fireEvent.click(chip());
    fireEvent.click(within(panel()).getByRole("button", { name: "All swarms" }));
    expect(scope()).toBe("All swarms › action");
    fireEvent.click(name());
    fireEvent.click(chip());
    fireEvent.click(within(panel()).getByRole("button", { name: "Clear type" }));
    expect(scope()).toBe("All swarms › echo-base");
  });

  it("passes the telemetry setting through", () => {
    renderAt("/activity");
    fireEvent.click(screen.getByRole("checkbox", { name: /Include telemetry/ }));
    fireEvent.click(screen.getAllByRole("button", { name: /^perception/ })[0]);
    expect(breakdownCalls().at(-1)).toMatchObject({ include_telemetry: "false" });
  });

  it("explains a type with no records", () => {
    renderAt("/activity");
    fireEvent.click(screen.getAllByRole("button", { name: /^thought/ })[0]);
    expect(within(panel()).getByText(/No member emitted/)).toBeTruthy();
  });

  it("Escape and Close close the one panel and return focus to the opener", () => {
    renderAt("/activity");
    const chip = screen.getAllByRole("button", { name: /^action/ })[0];
    chip.focus();
    fireEvent.click(chip);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(chip);

    const name = screen.getByRole("button", { name: "echo-base" });
    name.focus();
    fireEvent.click(name);
    expect(document.querySelectorAll("#detail-panel")).toHaveLength(1);
    fireEvent.click(within(panel()).getByRole("button", { name: "Close" }));
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(name);
  });
});

describe("Trend slots", () => {
  it("a slot shows what it means, its types, who sent it and its records", () => {
    pageData.groups[1].series[0] = 2; // the free agents' card
    pageData.groups[1].series_by_type = { event: [2, ...zeros().slice(1)] };
    renderAt("/activity");
    const slider = screen.getByRole("slider", { name: /^Free agents: read the trend/ });
    fireEvent.keyDown(slider, { key: "Enter" }); // starts on the peak
    const slot = screen.getByRole("region", { name: /^Free agents: .*2 records$/ });
    expect(within(slot).getByText(/^The peak of this window/)).toBeTruthy();
    expect(within(slot).getByText("docked", { exact: false })).toBeTruthy();
    expect(within(slot).getByRole("link", { name: "vector:7" })).toBeTruthy();
    expect(useApi).toHaveBeenCalledWith("/admin/timeline", expect.objectContaining({
      swarm: "none", from: "2026-11-28T00:00:00.000Z", to: "2026-11-28T01:00:00.000Z",
    }));
    const url = within(slot).getByRole("link", { name: /^event/ }).getAttribute("href");
    expect(url).toContain("until=2026-11-28T01");
  });
});
