// Orbital view of one swarm's (or member's) records (issue #504).
// The center is the swarm; one shell per TYPE_GROUPS stage, inner to outer
// (Sense, Think, Act, Social, Learn & govern, Other). Particles are records:
// count ∝ log10(n + 1), at most ~400, colored from TYPE_COLORS and added with
// "lighter" blending for the glow. A shell with no records is dashed.
// Selecting a type opens a 90° wedge cutaway on its shell, one arc segment per
// stream (record tag) from /admin/activity/breakdown, with a leader-line label.
//
// The canvas is decorative (aria-hidden). Its facts are in the visually hidden
// summary below it, and selection works from the type chips and swarm names.
import { useEffect, useMemo, useState } from "react";
import { api } from "../api/client.js";
import { breakdownParams } from "./CategoryDetail.jsx";
import { SHELLS, TYPE_GROUPS, TYPE_ORDER, TYPE_SHELL, typeColor } from "../lib/activity.js";
import { drawGlow, withAlpha } from "../lib/light.js";
import { useCanvasLoop } from "../lib/useCanvasLoop.js";
import { plural } from "../lib/format.js";

export const PARTICLE_CAP = 400;
const PARTICLES_PER_DECADE = 36;
export const PITCH = 0.42; // radians the viewer looks down on the shells
const STATIC_YAW = 0.6;
const HIT_TOLERANCE = 0.07; // of the outer radius
const WEDGE_FROM = -Math.PI / 2; // top ...
const WEDGE_TO = 0; // ... to the right: a 90° cutaway
const VOID = "#000000";
const LINE = "rgba(147, 160, 184, 0.22)"; // paper-muted, faint
const LINE_EMPTY = "rgba(147, 160, 184, 0.55)";
const INK_TEXT = "#E7EAF0";
const MUTED_TEXT = "#93A0B8";

/** Shell radius as a fraction of the outer radius R, inner (0) to outer. */
export function shellRadius(i) {
  return 0.26 + i * 0.145;
}

/** Center and outer radius for a canvas of this CSS size. */
export function geometry(width, height) {
  return { cx: width / 2, cy: height / 2, R: Math.min(width, height) * 0.48 };
}

/**
 * Which shell a point (CSS px from the canvas's top left) is on: the nearest
 * shell within HIT_TOLERANCE of R, or -1. Shells are drawn tilted by PITCH, so
 * each one's equator is an ellipse r wide and r·sin(PITCH) tall; the vertical
 * distance is stretched back before comparing.
 */
export function shellAt(x, y, width, height) {
  const { cx, cy, R } = geometry(width, height);
  if (!R) return -1;
  const d = Math.hypot(x - cx, (y - cy) / Math.sin(PITCH)) / R;
  let best = -1;
  let bestGap = HIT_TOLERANCE;
  for (let i = 0; i < SHELLS.length; i++) {
    const gap = Math.abs(d - shellRadius(i));
    if (gap < bestGap) {
      bestGap = gap;
      best = i;
    }
  }
  return best;
}

/**
 * The type a click on `shell` selects: the next type on that shell after the
 * current selection (so repeated clicks cycle), else its busiest type.
 */
export function typeForShell(shell, byType, current) {
  const types = TYPE_GROUPS[shell]?.types;
  if (!types) return null;
  const at = types.indexOf(current);
  if (at >= 0) return types[(at + 1) % types.length];
  return [...types].sort((a, b) => (byType[b] || 0) - (byType[a] || 0))[0];
}

/** Particles per type: round(36·log10(n+1)), scaled down to at most `cap`; ≥1 for any record. */
export function particleCounts(byType, cap = PARTICLE_CAP) {
  const raw = {};
  let sum = 0;
  for (const type of TYPE_ORDER) {
    const n = byType[type] || 0;
    raw[type] = n > 0 ? Math.max(1, Math.round(PARTICLES_PER_DECADE * Math.log10(n + 1))) : 0;
    sum += raw[type];
  }
  if (sum <= cap) return raw;
  const scale = cap / sum;
  const out = {};
  for (const type of TYPE_ORDER) out[type] = raw[type] ? Math.max(1, Math.floor(raw[type] * scale)) : 0;
  return out;
}

/** Shells with no records at all (drawn dashed). */
export function emptyShells(byType) {
  return TYPE_GROUPS.map((g) => g.types.every((t) => !(byType[t] > 0)));
}

/** One line per type for screen readers: "perception: 7,264 records". */
export function summaryLines(byType) {
  return TYPE_ORDER.map((type) => `${type}: ${plural(byType[type] || 0, "record")}`);
}

// Small seeded PRNG so a static frame is the same frame every time.
function rng(seedText) {
  let h = 1779033703 ^ seedText.length;
  for (let i = 0; i < seedText.length; i++) h = Math.imul(h ^ seedText.charCodeAt(i), 3432918353);
  return () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
  };
}

function seedParticles(label, counts) {
  const rand = rng(label);
  const out = [];
  for (const type of TYPE_ORDER) {
    const shell = TYPE_SHELL[type];
    for (let i = 0; i < counts[type]; i++) {
      out.push({
        type,
        shell,
        ax: rand() * Math.PI,
        inc: (rand() - 0.5) * 2.4,
        ph: rand() * Math.PI * 2,
        sp: 0.25 + rand() * 0.5,
        jit: (rand() - 0.5) * 0.06,
      });
    }
  }
  return out;
}

function project(x, y, z, yaw, pitch, R, cx, cy) {
  const cyw = Math.cos(yaw), syw = Math.sin(yaw);
  const x1 = x * cyw - z * syw, z1 = x * syw + z * cyw;
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const y1 = y * cp - z1 * sp, z2 = y * sp + z1 * cp;
  const f = 3.2 / (3.2 + z2);
  return [cx + x1 * R * f, cy + y1 * R * f, z2, f];
}

// r is a fraction of R (project() scales by R).
function ring(ctx, r, lat, yaw, R, cx, cy) {
  ctx.beginPath();
  for (let a = 0; a <= 64; a++) {
    const th = (a / 64) * Math.PI * 2;
    const rr = Math.cos(lat) * r;
    const p = project(rr * Math.cos(th), Math.sin(lat) * r, rr * Math.sin(th), yaw, PITCH, R, cx, cy);
    if (a) ctx.lineTo(p[0], p[1]);
    else ctx.moveTo(p[0], p[1]);
  }
  ctx.stroke();
}

function inWedge(x, y, cx, cy, R) {
  return x > cx && y < cy && Math.hypot(x - cx, y - cy) < shellRadius(SHELLS.length - 1) * R * 1.02;
}

function fontFamily() {
  try {
    return getComputedStyle(document.body).fontFamily || "system-ui, sans-serif";
  } catch {
    return "system-ui, sans-serif";
  }
}

/** Paint one frame. Exported for tests with a fake context. */
export function drawOrbital(ctx, { width, height, t, animating }, { particles, byType, selected, streams }) {
  const { cx, cy, R } = geometry(width, height);
  const yaw = animating ? t * 0.00012 : STATIC_YAW;
  const empty = emptyShells(byType);
  const selShell = selected ? TYPE_SHELL[selected] : -1;
  const family = fontFamily();

  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = 1;
  ctx.fillStyle = animating ? "rgba(0, 0, 0, 0.3)" : VOID; // short trails while moving
  ctx.fillRect(0, 0, width, height);

  // Shells: three latitude rings each; dashed when the shell has no records.
  SHELLS.forEach((_, i) => {
    const on = i === selShell;
    ctx.strokeStyle = on ? withAlpha(typeColor(selected), 0.6) : empty[i] ? LINE_EMPTY : LINE;
    ctx.lineWidth = on ? 1.4 : 1;
    ctx.setLineDash(empty[i] ? [3, 5] : []);
    for (const lat of [0, 0.5, -0.5]) ring(ctx, shellRadius(i), lat, yaw, R, cx, cy);
  });
  ctx.setLineDash([]);

  // Particles: additive light.
  ctx.globalCompositeOperation = "lighter";
  for (const p of particles) {
    const r = shellRadius(p.shell) + p.jit;
    const a = p.ph + (animating ? t * 0.0006 * p.sp : 0);
    let x = Math.cos(a) * r, y = 0, z = Math.sin(a) * r;
    const ci = Math.cos(p.inc), si = Math.sin(p.inc);
    [y, z] = [y * ci - z * si, y * si + z * ci];
    const ca = Math.cos(p.ax), sa = Math.sin(p.ax);
    [x, z] = [x * ca - z * sa, x * sa + z * ca];
    const [px, py, depth, f] = project(x, y, z, yaw, PITCH, R, cx, cy);
    const isSel = selected && p.type === selected;
    if (isSel && inWedge(px, py, cx, cy, R)) continue;
    const color = typeColor(p.type);
    const alpha = selected && !isSel ? 0.1 : 0.4 + 0.5 * (1 - (depth + 1) / 2);
    const size = (isSel ? 2.4 : 1.7) * f;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.fillRect(px - size / 2, py - size / 2, size, size);
    if (!selected || isSel) drawGlow(ctx, px, py, color, 4 * f, alpha * 0.35);
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";

  // Center: the swarm or member.
  ctx.fillStyle = INK_TEXT;
  ctx.beginPath();
  ctx.arc(cx, cy, 3.5, 0, Math.PI * 2);
  ctx.fill();

  if (selected) {
    const outer = shellRadius(SHELLS.length - 1) * R;
    const r = shellRadius(selShell) * R;
    const color = typeColor(selected);
    // The cutaway: darken the quadrant, edge it, then the stream arcs on the shell.
    ctx.fillStyle = "rgba(0, 0, 0, 0.6)";
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, outer * 1.02, WEDGE_FROM, WEDGE_TO);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = withAlpha(color, 0.8);
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(cx, cy - outer);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx + outer, cy);
    ctx.stroke();

    const n = byType[selected] || 0;
    const list = (streams || []).filter((s) => s.n > 0);
    const sum = list.reduce((acc, s) => acc + s.n, 0);
    if (n > 0 && sum > 0) {
      let a0 = WEDGE_FROM;
      list.forEach((s, i) => {
        const a1 = a0 + (s.n / sum) * (WEDGE_TO - WEDGE_FROM);
        ctx.strokeStyle = withAlpha(color, [1, 0.7, 0.5, 0.35][i % 4]);
        ctx.lineWidth = 7;
        ctx.beginPath();
        ctx.arc(cx, cy, r, a0 + 0.012, Math.max(a0 + 0.013, a1 - 0.012));
        ctx.stroke();
        a0 = a1;
      });
    } else {
      ctx.strokeStyle = withAlpha(color, n > 0 ? 0.9 : 0.6);
      ctx.lineWidth = n > 0 ? 7 : 1.5;
      ctx.setLineDash(n > 0 ? [] : [3, 5]);
      ctx.beginPath();
      ctx.arc(cx, cy, r, WEDGE_FROM, WEDGE_TO);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Leader line to the label.
    const mx = cx + r * Math.SQRT1_2, my = cy - r * Math.SQRT1_2;
    const lx = Math.min(width - 12, cx + outer * 1.05);
    const ly = Math.max(28, cy - outer * 0.95);
    ctx.strokeStyle = withAlpha(color, 0.7);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(mx, my);
    ctx.lineTo(lx, ly);
    ctx.lineTo(Math.min(width - 4, lx + 16), ly);
    ctx.stroke();
    const right = lx + 160 < width;
    ctx.textAlign = right ? "left" : "right";
    const tx = right ? lx + 20 : lx - 6;
    ctx.fillStyle = INK_TEXT;
    ctx.font = `600 13px ${family}`;
    ctx.fillText(`${selected}: ${n ? Number(n).toLocaleString() : "0"} records`, tx, ly - 4);
    if (list.length) {
      ctx.fillStyle = MUTED_TEXT;
      ctx.font = `12px ${family}`;
      ctx.fillText(list.slice(0, 3).map((s) => s.tag).join(" · "), tx, ly + 12);
    }
    ctx.textAlign = "left";
  }

  // Shell key, inner to outer.
  ctx.fillStyle = MUTED_TEXT;
  ctx.font = `11px ${family}`;
  ctx.fillText(SHELLS.map((s, i) => `${i + 1} ${s}`).join("   "), 10, height - 10);
}

/**
 * Props:
 *   label             swarm or member name (center; seeds the particle layout)
 *   byType            {type: count}, with the page's telemetry setting applied
 *   selectedType      the page's selected type, or null
 *   showSelection     draw the selection on this view (false when another swarm is picked)
 *   onPickType(type)  a click on a shell
 *   hours, swarm, includeTelemetry   for the stream breakdown request
 *   animate           false to force a static frame (reduced motion always does)
 */
export default function OrbitalView({
  label, byType, selectedType = null, showSelection = true, onPickType,
  hours, swarm, includeTelemetry = true, animate = true,
}) {
  const countsKey = JSON.stringify(TYPE_ORDER.map((t) => byType[t] || 0));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const counts = useMemo(() => particleCounts(byType), [countsKey]);
  const particles = useMemo(() => seedParticles(label, counts), [label, counts]);
  const selected = showSelection ? selectedType : null;
  const [streams, setStreams] = useState(null); // {key, list}

  const streamKey = selected ? JSON.stringify([selected, hours, swarm, includeTelemetry]) : null;
  useEffect(() => {
    if (!streamKey || !(byType[selected] > 0)) return undefined;
    let live = true;
    api("/admin/activity/breakdown", {
      params: breakdownParams({ type: selected, hours, swarm, includeTelemetry }),
    })
      .then((d) => live && setStreams({ key: streamKey, list: d?.streams || [] }))
      .catch(() => live && setStreams({ key: streamKey, list: [] }));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streamKey]);
  const streamList = streams && streams.key === streamKey ? streams.list : null;

  const { ref } = useCanvasLoop(
    (ctx, frame) => drawOrbital(ctx, frame, { particles, byType, selected, streams: streamList }),
    { animate, deps: [particles, selected, streamList] },
  );

  function onClick(e) {
    if (!onPickType) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const shell = shellAt(e.clientX - rect.left, e.clientY - rect.top, rect.width, rect.height);
    if (shell < 0) return;
    const type = typeForShell(shell, byType, selected);
    if (type) onPickType(type);
  }

  return (
    <div className="relative overflow-hidden rounded-[14px] bg-black">
      <canvas
        ref={ref}
        aria-hidden="true"
        onClick={onClick}
        className="block h-[280px] w-full cursor-crosshair"
      />
      <ul className="sr-only" aria-label={`${label}: records by type`}>
        {summaryLines(byType).map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  );
}
