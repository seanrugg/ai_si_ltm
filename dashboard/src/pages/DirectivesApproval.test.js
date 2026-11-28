// A leader's directives held for approval (#548): the Directives page and the swarm's Manage switch.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { MemoryRouter } from "react-router-dom";
import Directives from "./Directives.jsx";
import { LeaderApproval } from "./profile/Manage.jsx";
import { api } from "../api/client.js";
import { useApi } from "../api/useApi.js";

vi.mock("../api/client.js", () => ({ api: vi.fn(async () => ({})) }));
const SCOPE = { swarm: "s1", swarm_name: "echo-base" };
const DIRS = [
  { id: "p1", text: "Dock before 22:00", scope: SCOPE, issued_by: "m4-c2", issued_at: "2026-11-28T20:00:00Z",
    expires_at: "2026-12-05T20:00:00Z", status: "pending", signer: "leader" },
  { id: "r1", text: "Drive to the stairs", scope: SCOPE, issued_by: "m4-c2", issued_at: "2026-11-28T19:00:00Z",
    expires_at: "2026-12-05T19:00:00Z", status: "rejected", signer: "leader", decision_reason: "Vector can't do stairs" },
];
let settings = { leader_directives_need_approval: false };
const reload = vi.fn();
vi.mock("../api/useApi.js", () => ({ useApi: vi.fn() }));
function mockApi() {
  useApi.mockImplementation((path) => ({
    data: path === "/admin/directives" ? { directives: DIRS }
      : path.endsWith("/settings") ? { swarm: "echo-base", settings } : [],
    error: null, loading: false, reload,
  }));
}
afterEach(() => { cleanup(); vi.clearAllMocks(); settings = { leader_directives_need_approval: false }; });

describe("Directives waiting for approval (#548)", () => {
  it("lists held directives first, and shows a rejection's reason in the table", () => {
    mockApi();
    render(React.createElement(Directives));
    const panel = screen.getByRole("region", { name: /Waiting for your approval \(1\)/ });
    expect(panel.textContent).toContain("Dock before 22:00");
    expect(panel.textContent).toContain("From m4-c2, leader of echo-base");
    expect(panel.textContent).not.toContain("Drive to the stairs");
    expect(screen.getByText("Rejected")).toBeTruthy();
    expect(screen.getByText("Vector can't do stairs")).toBeTruthy();
  });

  it("approves with one click", async () => {
    mockApi();
    render(React.createElement(Directives));
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(api).toHaveBeenCalledWith("/admin/directives/p1/approve",
      { method: "POST", body: undefined }));
    expect(reload).toHaveBeenCalled();
  });

  it("rejects only with a reason", async () => {
    mockApi();
    render(React.createElement(Directives));
    fireEvent.click(screen.getByRole("button", { name: "Reject…" }));
    const reject = screen.getByRole("button", { name: "Reject" });
    expect(reject.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Why (the leader sees this)"), { target: { value: "Not tonight" } });
    fireEvent.click(reject);
    await waitFor(() => expect(api).toHaveBeenCalledWith("/admin/directives/p1/reject",
      { method: "POST", body: { reason: "Not tonight" } }));
  });

  it("shows no panel when nothing waits", () => {
    useApi.mockImplementation((path) => ({ data: path === "/admin/directives" ? { directives: [DIRS[1]] } : [],
      error: null, loading: false, reload }));
    render(React.createElement(Directives));
    expect(screen.queryByRole("region", { name: /Waiting for your approval/ })).toBeNull();
  });
});

describe("The leader-approval switch on a swarm's Manage tab (#548)", () => {
  const swarm = { name: "echo-base", members: [] };
  const el = () => React.createElement(MemoryRouter, null, React.createElement(LeaderApproval, { swarm }));

  it("is off by default and turns approval on", async () => {
    mockApi();
    render(el());
    const sw = screen.getByRole("switch", { name: /Wait for my approval/ });
    expect(sw.checked).toBe(false);
    fireEvent.click(sw);
    await waitFor(() => expect(api).toHaveBeenCalledWith("/admin/swarms/echo-base/settings",
      { method: "PATCH", body: { leader_directives_need_approval: true } }));
    expect(screen.getByRole("button", { name: /About approving the leader's directives/ })).toBeTruthy();
  });

  it("turns it off again", async () => {
    settings = { leader_directives_need_approval: true };
    mockApi();
    render(el());
    const sw = screen.getByRole("switch", { name: /Wait for my approval/ });
    expect(sw.checked).toBe(true);
    fireEvent.click(sw);
    await waitFor(() => expect(api).toHaveBeenCalledWith("/admin/swarms/echo-base/settings",
      { method: "PATCH", body: { leader_directives_need_approval: false } }));
  });
});
