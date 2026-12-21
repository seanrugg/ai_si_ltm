// @vitest-environment jsdom
import { createElement } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import SignalTrace from "./SignalTrace.jsx";
import { Sparkline } from "./charts.jsx";

afterEach(cleanup);
const props = {
  series: [0, 4, 1, 0], name: "alpha", label: "alpha: records per bucket",
  since: "2026-11-28T00:00:00+00:00", bucketSeconds: 3600,
};

describe("SignalTrace", () => {
  it("draws one light per bucket that holds records", () => {
    const { container } = render(createElement(SignalTrace, props));
    expect(screen.getByRole("img", { name: "alpha: records per bucket" })).toBeTruthy();
    expect(container.querySelectorAll(".trace-node")).toHaveLength(2);
    expect(container.querySelectorAll(".trace-peak")).toHaveLength(1);
  });

  it("reads the peak at rest and any bucket from the keyboard", () => {
    render(createElement(SignalTrace, props));
    expect(screen.getByText(/^Peak .*4 records$/)).toBeTruthy();
    const slider = screen.getByRole("slider", { name: "alpha: read the trend by time" });
    fireEvent.change(slider, { target: { value: "2" } });
    expect(slider.getAttribute("aria-valuetext")).toMatch(/1 record$/);
    expect(screen.getByText(/· 1 record$/)).toBeTruthy();
    fireEvent.blur(slider);
    expect(screen.getByText(/^Peak /)).toBeTruthy();
  });

  it("says so when nothing arrived, and draws no lights", () => {
    const { container } = render(createElement(SignalTrace, { ...props, series: [0, 0, 0] }));
    expect(screen.getByText("Nothing has arrived in this range.")).toBeTruthy();
    expect(container.querySelectorAll(".trace-node")).toHaveLength(0);
  });

  it("keeps the small sparkline's accessible name", () => {
    render(createElement(Sparkline, { series: [1, 2], label: "beta: records per bucket" }));
    expect(screen.getByRole("img", { name: "beta: records per bucket" })).toBeTruthy();
  });

  it("opens a slot by click or Enter, steps to the next, and closes on Escape", () => {
    const renderSlot = vi.fn((slot) => `slot ${slot.index}`);
    const { container } = render(createElement(SignalTrace, { ...props, renderSlot }));
    const stage = container.querySelector(".trace-stage");
    stage.getBoundingClientRect = () => ({ left: 0, width: 400 });
    fireEvent.click(stage, { clientX: 250 });
    expect(screen.getByText("slot 2")).toBeTruthy();
    expect(renderSlot).toHaveBeenLastCalledWith({
      index: 2, from: "2026-11-28T02:00:00.000Z", to: "2026-11-28T03:00:00.000Z",
    });
    fireEvent.click(screen.getByRole("button", { name: "Later" }));
    expect(screen.getByText("slot 3")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Later" }).disabled).toBe(true);
    const slider = screen.getByRole("slider");
    fireEvent.keyDown(slider, { key: "Escape" });
    expect(screen.queryByText("slot 3")).toBeNull();
    fireEvent.change(slider, { target: { value: "1" } });
    fireEvent.keyDown(slider, { key: "Enter" });
    expect(screen.getByText("slot 1")).toBeTruthy();
  });
});
