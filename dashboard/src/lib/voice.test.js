import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import React from "react";
import { VOICES, applyVoicePack, lines, pick, say } from "./voice.js";
import { THEMES, setTheme } from "./theme.js";
import { EmptyState, ErrorNote, Flavor, Loading, PageHeader } from "../components/ui.jsx";

afterEach(() => {
  cleanup();
  applyVoicePack(null);
  setTheme("classic");
  try { window.localStorage.clear(); } catch { /* ignore */ }
});

describe("say / pick (#509)", () => {
  it("uses the theme's line, else the plain fallback", () => {
    expect(say("villain", "signOut", "Sign out")).toBe("Sign out (mask off)");
    expect(say("classic", "signOut", "Sign out")).toBe("Sign out");
    expect(say("holo", "tagline", null)).toBeNull();
  });
  it("fills slots in both the voice and the fallback", () => {
    expect(say("villain", "signedInAs", "Signed in as {name}", { name: "sean" })).toBe("Behind the mask: sean");
    expect(say("classic", "signedInAs", "Signed in as {name}", { name: "sean" })).toBe("Signed in as sean");
  });
  it("picks within the pool for any seed, and null without one", () => {
    const pool = VOICES.villain.loading;
    expect(pick("villain", "loading", 0)).toBe(pool[0]);
    expect(pick("villain", "loading", 0.999999)).toBe(pool[pool.length - 1]);
    expect(pick("classic", "loading", 0.5)).toBeNull();
  });
  it("every voice belongs to a real theme and has no empty lines", () => {
    const keys = THEMES.map((t) => t.key);
    for (const [theme, voice] of Object.entries(VOICES)) {
      expect(keys).toContain(theme);
      for (const v of Object.values(voice)) {
        for (const line of [].concat(v)) expect(line.trim().length).toBeGreaterThan(0);
      }
    }
  });
  it("action lines still lead with the plain action", () => {
    expect(VOICES.villain.signOut.startsWith("Sign out")).toBe(true);
  });
});

describe("themed Loading and EmptyState (#509)", () => {
  it("adds an aria-hidden flourish in Villain, and keeps the status text plain", () => {
    setTheme("villain");
    render(React.createElement(Loading, { what: "Loading members" }));
    const status = screen.getByRole("status");
    expect(status.textContent).toMatch(/^Loading members…/);
    const flourish = status.querySelector("[aria-hidden='true']");
    expect(VOICES.villain.loading).toContain(flourish.textContent);
  });
  it("has no flourish in Classic", () => {
    render(React.createElement(EmptyState, { title: "No members yet" }));
    expect(screen.getByText("No members yet")).toBeTruthy();
    expect(document.querySelector(".voice-line")).toBeNull();
  });
  it("re-renders when the theme changes", () => {
    render(React.createElement(EmptyState, { title: "No members yet" }));
    expect(document.querySelector(".voice-line")).toBeNull();
    act(() => { setTheme("villain"); });
    expect(VOICES.villain.empty).toContain(document.querySelector(".voice-line").textContent);
  });
});

describe("voice pack (#511)", () => {
  it("without a pack, the built-in lines are used", () => {
    expect(lines("villain", "tombstone")).toEqual([VOICES.villain.tombstone]);
    expect(lines("classic", "tombstone")).toEqual([]);
  });
  it("a pack string replaces a line; a pack list adds to a pool", () => {
    applyVoicePack({ villain: { "page.health": "Deployment line", loading: ["Extra one"] } });
    expect(say("villain", "page.health", "x")).toBe("Deployment line");
    expect(pick("villain", "page.health", 0.7)).toBe("Deployment line");
    expect(lines("villain", "loading")).toEqual(["Extra one", ...VOICES.villain.loading]);
  });
  it("a pack can give a theme without a voice some lines, and plain themes stay plain", () => {
    applyVoicePack({ holo: { tombstone: "Holo line" } });
    expect(pick("holo", "tombstone", 0)).toBe("Holo line");
    expect(pick("classic", "tombstone", 0)).toBeNull();
  });
  it("ignores junk in a pack and can be cleared", () => {
    applyVoicePack({ villain: { error: ["", 3, "  Real  "], blank: "  " }, bad: "nope" });
    expect(lines("villain", "error")[0]).toBe("Real");
    expect(lines("villain", "blank")).toEqual([]);
    applyVoicePack(null);
    expect(lines("villain", "error")).toEqual(VOICES.villain.error);
  });
  it("re-renders themed text when a pack arrives", () => {
    setTheme("villain");
    render(React.createElement(Flavor, { k: "tombstone" }));
    expect(document.querySelector("[data-voice='tombstone']").textContent).toBe(VOICES.villain.tombstone);
    act(() => { applyVoicePack({ villain: { tombstone: "From the pack" } }); });
    expect(document.querySelector("[data-voice='tombstone']").textContent).toBe("From the pack");
  });
});

describe("persistent Villain lines (#511)", () => {
  const PAGES = ["overview", "members", "health", "volume", "timeline", "integrity", "audit", "export", "datasets",
    "charter", "conversation", "geography", "directives", "swarms", "access", "retention", "settings", "system",
    "lessons", "outcomes", "lrs"];
  it("every page has a subtitle, and every moment has a line", () => {
    for (const page of PAGES) expect(lines("villain", `page.${page}`).length, page).toBeGreaterThan(0);
    for (const k of ["healthAllClear", "chainsOk", "chainsBroken", "tombstone", "error", "pingAnswered",
      "rateLimited", "soundTip"]) expect(lines("villain", k).length, k).toBeGreaterThan(0);
  });
  it("lines stay short", () => {
    for (const v of Object.values(VOICES.villain)) {
      for (const line of [].concat(v)) expect(line.length).toBeLessThanOrEqual(80);
    }
  });
  it("PageHeader keeps the plain title and adds an aria-hidden subtitle only in Villain", () => {
    render(React.createElement(PageHeader, { title: "Health", voice: "health" }));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Health");
    expect(document.querySelector(".voice-line")).toBeNull();
    act(() => { setTheme("villain"); });
    const sub = document.querySelector("[data-voice='page.health']");
    expect(sub.getAttribute("aria-hidden")).toBe("true");
    expect(sub.textContent).toBe(VOICES.villain["page.health"]);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Health");
  });
  it("ErrorNote keeps the error message plain and hides its flourish from screen readers", () => {
    setTheme("villain");
    render(React.createElement(ErrorNote, { error: new Error("Server said no") }));
    const alert = screen.getByRole("alert");
    expect(alert.querySelector("p").textContent).toBe("Server said no");
    const flourish = alert.querySelector("[data-voice='error']");
    expect(flourish.getAttribute("aria-hidden")).toBe("true");
    expect(VOICES.villain.error).toContain(flourish.textContent);
  });
});
