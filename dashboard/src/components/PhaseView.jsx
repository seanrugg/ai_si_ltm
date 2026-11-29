// Phase-space view of one member (issue #505): its 24 buckets as a 3D path,
// axes perception / event / action per bucket on a log scale, slowly rotating.
// Normal operation stays in a tight basin; a surge is an excursion, drawn in
// gold. In the swarm view the busiest member is shown, and the caption says so.
//
// The canvas is decorative (aria-hidden); the visually hidden list gives every
// bucket's counts.
import { isSurge } from "../lib/activity.js";
import { withAlpha } from "../lib/light.js";
import { useCanvasLoop } from "../lib/useCanvasLoop.js";
import { localTime, plural } from "../lib/format.js";

export const AXES = ["perception", "event", "action"];
const GOLD = "#E8A23A"; // warn: a surge
const PATH = "#93A0B8"; // paper-muted
const AXIS = "rgba(147, 160, 184, 0.45)";
const MUTED_TEXT = "#93A0B8";
const INK_TEXT = "#E7EAF0";
const PITCH = 0.35;

/** The member with the most records, or null. */
export function busiestMember(members) {
  return [...(members || [])].sort((a, b) => b.total - a.total || String(a.key).localeCompare(String(b.key)))[0] || null;
}

/** Per-bucket counts on the three axes. Telemetry hidden: telemetry_series comes off perception (the page's rule). */
export function axisSeries(member, includeTelemetry = true) {
  const sbt = member?.series_by_type || {};
  const tele = member?.telemetry_series || [];
  return AXES.map((type) =>
    Array.from({ length: 24 }, (_, i) => {
      const n = (sbt[type] || [])[i] || 0;
      return type === "perception" && !includeTelemetry ? Math.max(0, n - (tele[i] || 0)) : n;
    }),
  );
}

function median(values) {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Surge buckets: isSurge(bucket, typical), where typical is the median of the
 * member's buckets on the three axes (so at least 5, and at least double it).
 */
export function surgeBuckets(series) {
  const totals = Array.from({ length: 24 }, (_, i) => series.reduce((sum, s) => sum + (s[i] || 0), 0));
  const typical = median(totals);
  return totals.map((n) => isSurge(n, typical));
}

/**
 * Points in [-1, 1]³: log10(n+1) on each axis, scaled from that axis's lowest
 * to highest bucket, so the path fills the cube. A flat axis sits at 0.
 */
export function phasePoints(series) {
  const logs = series.map((s) => s.map((n) => Math.log10(n + 1)));
  const range = logs.map((axis) => [Math.min(...axis), Math.max(...axis)]);
  return Array.from({ length: 24 }, (_, i) =>
    logs.map((axis, k) => {
      const [lo, hi] = range[k];
      return hi > lo ? ((axis[i] - lo) / (hi - lo)) * 2 - 1 : 0;
    }),
  );
}

function project([x, y, z], yaw, R, cx, cy) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const x1 = x * c - z * s, z1 = x * s + z * c;
  const cp = Math.cos(PITCH), sp = Math.sin(PITCH);
  const y1 = -y * cp - z1 * sp;
  // Orthographic: a near corner isn't magnified, so the cube's extent is known.
  return [cx + x1 * R, cy + y1 * R];
}

function fontFamily() {
  try {
    return getComputedStyle(document.body).fontFamily || "system-ui, sans-serif";
  } catch {
    return "system-ui, sans-serif";
  }
}

/** Paint one frame. Exported for tests with a fake context. */
export function drawPhase(ctx, { width, height, t, animating }, { points, surges }) {
  const cx = width / 2, cy = height / 2;
  // The rotated cube reaches √2 across and cos(PITCH) + √2·sin(PITCH) up or down.
  const reach = Math.cos(PITCH) + Math.SQRT2 * Math.sin(PITCH);
  const R = Math.min((width / 2 - 70) / Math.SQRT2, (height / 2 - 22) / reach);
  const yaw = animating ? 0.7 + t * 0.00018 : 0.7;
  const family = fontFamily();

  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = 1;
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, width, height);

  // Axes from the low corner, labelled.
  const origin = [-1, -1, -1];
  const ends = [[1, -1, -1], [-1, 1, -1], [-1, -1, 1]];
  ctx.strokeStyle = AXIS;
  ctx.lineWidth = 1;
  ctx.fillStyle = MUTED_TEXT;
  ctx.font = `12px ${family}`;
  const o = project(origin, yaw, R, cx, cy);
  ends.forEach((end, i) => {
    const e = project(end, yaw, R, cx, cy);
    ctx.beginPath();
    ctx.moveTo(o[0], o[1]);
    ctx.lineTo(e[0], e[1]);
    ctx.stroke();
    ctx.fillText(AXES[i], e[0] + 4, e[1]);
  });

  // The path, oldest to newest, brighter with time; surge buckets in gold.
  ctx.globalCompositeOperation = "lighter";
  for (let i = 1; i < points.length; i++) {
    const a = project(points[i - 1], yaw, R, cx, cy);
    const b = project(points[i], yaw, R, cx, cy);
    const surge = surges[i] || surges[i - 1];
    ctx.strokeStyle = surge ? GOLD : withAlpha(PATH, 0.3 + 0.6 * (i / (points.length - 1)));
    ctx.lineWidth = surge ? 2.2 : 1.4;
    ctx.beginPath();
    ctx.moveTo(a[0], a[1]);
    ctx.lineTo(b[0], b[1]);
    ctx.stroke();
  }
  points.forEach((p, i) => {
    const [x, y] = project(p, yaw, R, cx, cy);
    ctx.fillStyle = surges[i] ? GOLD : withAlpha(PATH, 0.7);
    ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
  });
  ctx.globalCompositeOperation = "source-over";

  // Now: the newest bucket.
  if (points.length) {
    const [x, y] = project(points[points.length - 1], yaw, R, cx, cy);
    ctx.fillStyle = INK_TEXT;
    ctx.beginPath();
    ctx.arc(x, y, 3.5, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.fillStyle = MUTED_TEXT;
  ctx.font = `11px ${family}`;
  ctx.fillText("log scale · gold = surge bucket · dot = now", 10, height - 10);
}

function bucketLabel(since, bucketSeconds, i) {
  if (!since || !bucketSeconds) return `Bucket ${i + 1}`;
  return localTime(new Date(Date.parse(since) + i * bucketSeconds * 1000).toISOString());
}

/**
 * Props:
 *   members           member groups from /admin/activity?group=member (series_by_type, telemetry_series)
 *   scopeLabel        the swarm's name, for the caption
 *   since, bucketSeconds   the window, for bucket times
 *   includeTelemetry  the page's telemetry checkbox
 *   animate           false to force a static frame (reduced motion always does)
 */
export default function PhaseView({ members, scopeLabel, since, bucketSeconds, includeTelemetry = true, animate = true }) {
  const member = busiestMember(members);
  const series = member ? axisSeries(member, includeTelemetry) : [[], [], []];
  const points = member ? phasePoints(series) : [];
  const surges = member ? surgeBuckets(series) : [];
  const dataKey = JSON.stringify([member?.key, series]);

  const { ref } = useCanvasLoop((ctx, frame) => drawPhase(ctx, frame, { points, surges }), {
    animate,
    deps: [dataKey],
  });

  if (!member) {
    return <p className="rounded-[14px] bg-black p-4 text-sm text-paper-muted">No member records in this window.</p>;
  }
  const surgeCount = surges.filter(Boolean).length;
  return (
    <div>
      <p className="mb-2 text-sm text-paper-muted">
        Busiest member in {scopeLabel}: <span className="font-mono text-paper">{member.key}</span> ({plural(member.total, "record")})
        {surgeCount ? ` · ${plural(surgeCount, "surge bucket")} in gold` : ""}
      </p>
      <div className="relative overflow-hidden rounded-[14px] bg-black">
        <canvas ref={ref} aria-hidden="true" className="block h-[280px] w-full" />
      </div>
      <ol className="sr-only" aria-label={`${member.key}: perception, event and action per bucket, oldest first`}>
        {series[0].map((_, i) => (
          <li key={i}>
            {bucketLabel(since, bucketSeconds, i)}: perception {series[0][i]}, event {series[1][i]}, action {series[2][i]}
            {surges[i] ? " (surge)" : ""}
          </li>
        ))}
      </ol>
    </div>
  );
}
