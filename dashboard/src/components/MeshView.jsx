// Mesh view of a swarm (issue #505): members on the left arc, record types on
// the right, one curved chord per record (sampled, at most 600), colored by
// type. Members and types with no records get dashed arcs and no chords, so
// silent members stand out.
//
// The canvas is decorative (aria-hidden); the visually hidden list gives each
// member's counts by type.
import { TYPE_ORDER, typeColor } from "../lib/activity.js";
import { withAlpha } from "../lib/light.js";
import { useCanvasLoop } from "../lib/useCanvasLoop.js";
import { plural } from "../lib/format.js";

export const CHORD_CAP = 600;
const GAP = 0.03;
const SPAN = Math.PI * 0.9;
const MEMBERS_FROM = Math.PI * 0.55; // left side: 0.55π .. 1.45π (canvas angles run clockwise)
const TYPES_FROM = -Math.PI * 0.45; // right side: −0.45π .. 0.45π
const INK_TEXT = "#E7EAF0";
const MUTED_TEXT = "#93A0B8";

/**
 * Arcs for members (left) and types (right): {kind, key, n, a0, a1}. Arc
 * length ∝ 0.4 + √n, so an empty one still shows.
 */
export function meshArcs(members, byType) {
  const arcs = [];
  const place = (items, start, kind) => {
    const weights = items.map((it) => 0.4 + Math.sqrt(it.n));
    const total = weights.reduce((a, b) => a + b, 0) || 1;
    let a = start;
    items.forEach((it, i) => {
      const w = (weights[i] / total) * (SPAN - GAP * items.length);
      arcs.push({ kind, key: it.key, n: it.n, a0: a, a1: a + w });
      a += w + GAP;
    });
  };
  place((members || []).map((m) => ({ key: m.key, n: m.total })), MEMBERS_FROM, "member");
  place(TYPE_ORDER.map((t) => ({ key: t, n: byType[t] || 0 })), TYPES_FROM, "type");
  return arcs;
}

/**
 * Chords per (member, type): proportional to records, scaled so the total is
 * at most `cap`; at least one for any pair with records while that still fits.
 */
export function chordCounts(members, cap = CHORD_CAP) {
  const pairs = [];
  let total = 0;
  for (const m of members || []) {
    for (const type of TYPE_ORDER) {
      const n = m.by_type?.[type] || 0;
      if (n > 0) {
        pairs.push({ member: m.key, type, n });
        total += n;
      }
    }
  }
  if (total <= cap) return pairs.map((p) => ({ ...p, chords: p.n }));
  const scale = cap / total;
  let used = 0;
  const out = pairs.map((p) => {
    const chords = Math.floor(p.n * scale);
    used += chords;
    return { ...p, chords };
  });
  // Pairs that rounded to 0 still get one chord, busiest first, while under the cap.
  for (const p of [...out].sort((a, b) => b.n - a.n)) {
    if (used >= cap) break;
    if (p.chords === 0) {
      p.chords = 1;
      used += 1;
    }
  }
  return out;
}

/**
 * Label y positions for one side: start at each arc's midpoint, then push apart
 * (top to bottom) so no two are closer than `gap` px.
 */
export function spreadLabels(ys, gap = 14) {
  const order = ys.map((y, i) => [y, i]).sort((a, b) => a[0] - b[0]);
  const out = new Array(ys.length);
  let last = -Infinity;
  for (const [y, i] of order) {
    const placed = Math.max(y, last + gap);
    out[i] = placed;
    last = placed;
  }
  return out;
}

/** Summed by_type over members. */
export function totalsByType(members) {
  const out = {};
  for (const m of members || []) for (const [t, n] of Object.entries(m.by_type || {})) out[t] = (out[t] || 0) + n;
  return out;
}

function rng(seed) {
  let s = seed % 2147483647 || 1;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

function fontFamily() {
  try {
    return getComputedStyle(document.body).fontFamily || "system-ui, sans-serif";
  } catch {
    return "system-ui, sans-serif";
  }
}

/** Paint one frame. Exported for tests with a fake context. */
export function drawMesh(ctx, { width, height, t, animating }, { arcs, chords, selected }) {
  const cx = width / 2, cy = height / 2;
  const R = Math.min(width * 0.32, height * 0.38);
  const family = fontFamily();
  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = 1;
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, width, height);

  const byKey = (kind, key) => arcs.find((a) => a.kind === kind && a.key === key);
  // Chords appear over 5 s and hold, then the cycle repeats (14 s); static: all of them.
  const reveal = animating ? Math.min(1, (t % 14000) / 5000) : 1;
  const rand = rng(7);
  ctx.globalCompositeOperation = "lighter";
  for (const pair of chords) {
    const from = byKey("member", pair.member);
    const to = byKey("type", pair.type);
    if (!from || !to) continue;
    const on = !selected || selected === pair.type;
    ctx.strokeStyle = typeColor(pair.type);
    ctx.globalAlpha = on ? 0.22 : 0.03;
    ctx.lineWidth = on && selected ? 1.1 : 0.8;
    const shown = Math.ceil(pair.chords * reveal);
    for (let i = 0; i < pair.chords; i++) {
      const p0 = from.a0 + rand() * (from.a1 - from.a0);
      const p1 = to.a0 + rand() * (to.a1 - to.a0);
      if (i >= shown) continue; // keep the random sequence stable while revealing
      const x0 = cx + Math.cos(p0) * R, y0 = cy + Math.sin(p0) * R;
      const x1 = cx + Math.cos(p1) * R, y1 = cy + Math.sin(p1) * R;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.quadraticCurveTo(
        cx + (Math.cos(p0) + Math.cos(p1)) * R * 0.15,
        cy + (Math.sin(p0) + Math.sin(p1)) * R * 0.15,
        x1,
        y1,
      );
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "source-over";

  // Label positions: arc midpoints, spread apart per side so small arcs stay readable.
  const labelY = new Map();
  for (const kind of ["member", "type"]) {
    const side = arcs.filter((a) => a.kind === kind);
    const ys = spreadLabels(side.map((a) => cy + Math.sin((a.a0 + a.a1) / 2) * (R + 18)));
    side.forEach((a, i) => labelY.set(a, ys[i]));
  }

  // Arcs and labels; empty ones dashed.
  for (const arc of arcs) {
    const empty = arc.n === 0;
    const color = arc.kind === "member" ? INK_TEXT : typeColor(arc.key);
    ctx.strokeStyle = empty ? withAlpha(arc.kind === "member" ? MUTED_TEXT : color, 0.7) : color;
    ctx.lineWidth = arc.kind === "type" && selected === arc.key ? 7 : 4;
    ctx.setLineDash(empty ? [2, 4] : []);
    ctx.beginPath();
    ctx.arc(cx, cy, R + 6, arc.a0, arc.a1);
    ctx.stroke();
    ctx.setLineDash([]);
    const mid = (arc.a0 + arc.a1) / 2;
    ctx.fillStyle = empty ? MUTED_TEXT : color;
    ctx.font = `${arc.kind === "member" ? "600 " : ""}12px ${family}`;
    ctx.textAlign = Math.cos(mid) < 0 ? "right" : "left";
    ctx.textBaseline = "middle";
    ctx.fillText(arc.key, cx + Math.cos(mid) * (R + 18), labelY.get(arc));
  }
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = MUTED_TEXT;
  ctx.font = `11px ${family}`;
  ctx.fillText("members left · types right · dashed = no records", 10, height - 10);
}

/** One line per member: "v3-c7r: 2,040 records (perception 1,000, action 1,040)". */
export function meshSummary(members) {
  return (members || []).map((m) => {
    const parts = TYPE_ORDER.filter((t) => m.by_type?.[t] > 0).map((t) => `${t} ${Number(m.by_type[t]).toLocaleString()}`);
    return parts.length ? `${m.key}: ${plural(m.total, "record")} (${parts.join(", ")})` : `${m.key}: no records`;
  });
}

/**
 * Props:
 *   members       member groups from /admin/activity?group=member, telemetry setting applied
 *   scopeLabel    the swarm's name
 *   selectedType  the page's selected type (dims other chords), or null
 *   animate       false to force a static frame (reduced motion always does)
 */
export default function MeshView({ members, scopeLabel, selectedType = null, animate = true }) {
  const list = [...(members || [])].sort((a, b) => b.total - a.total || String(a.key).localeCompare(String(b.key)));
  const byType = totalsByType(list);
  const arcs = meshArcs(list, byType);
  const chords = chordCounts(list);
  const dataKey = JSON.stringify([list.map((m) => [m.key, m.by_type]), selectedType]);

  const { ref } = useCanvasLoop((ctx, frame) => drawMesh(ctx, frame, { arcs, chords, selected: selectedType }), {
    animate,
    deps: [dataKey],
  });

  const silentTypes = TYPE_ORDER.filter((t) => !(byType[t] > 0));
  const sampled = chords.reduce((a, p) => a + p.chords, 0) < chords.reduce((a, p) => a + p.n, 0);
  return (
    <div>
      <p className="mb-2 text-sm text-paper-muted">
        {plural(list.length, "member")} in {scopeLabel}
        {sampled ? ` · chords sampled to ${CHORD_CAP}` : ""}
      </p>
      <div className="relative overflow-hidden rounded-[14px] bg-black">
        <canvas ref={ref} aria-hidden="true" className="block h-[320px] w-full" />
      </div>
      <ul className="sr-only" aria-label={`${scopeLabel}: records by member and type`}>
        {meshSummary(list).map((line) => (
          <li key={line}>{line}</li>
        ))}
        {silentTypes.length > 0 && <li>No records of type: {silentTypes.join(", ")}</li>}
      </ul>
    </div>
  );
}
