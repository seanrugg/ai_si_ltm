// Geometry and labels for the signal trace (components/SignalTrace.jsx).
// Pure and unit-tested. Coordinates are percent of the stage (0..100), so the
// trace fills any width while strokes and lights keep their size in pixels.

const TOP = 14; // headroom, so the peak's glow isn't clipped
const FLOOR = 90;

/** One point per bucket, at the bucket's centre: {i, value, x, y}. */
export function tracePoints(series) {
  const values = (series || []).map((v) => Math.max(0, Number(v) || 0));
  const max = Math.max(0, ...values);
  return values.map((value, i) => ({
    i,
    value,
    x: ((i + 0.5) / values.length) * 100,
    y: max ? FLOOR - (value / max) * (FLOOR - TOP) : FLOOR,
  }));
}

const r = (n) => Math.round(n * 100) / 100;

/**
 * A smooth SVG path through every point (monotone cubic, Fritsch-Carlson).
 * It never rises above or dips below the neighbouring values, so the curve
 * can't suggest a peak or a dip that isn't in the data.
 */
export function tracePath(points) {
  const n = points.length;
  if (!n) return `M0,${FLOOR} L100,${FLOOR}`;
  if (n === 1) return `M0,${r(points[0].y)} L100,${r(points[0].y)}`;
  const slope = [];
  for (let i = 0; i < n - 1; i++) {
    slope.push((points[i + 1].y - points[i].y) / (points[i + 1].x - points[i].x));
  }
  const tangent = points.map((_, i) => {
    if (i === 0) return slope[0];
    if (i === n - 1) return slope[n - 2];
    const [a, b] = [slope[i - 1], slope[i]];
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b); // harmonic mean: flat at every turn
  });
  let d = `M${r(points[0].x)},${r(points[0].y)}`;
  for (let i = 0; i < n - 1; i++) {
    const [p, q] = [points[i], points[i + 1]];
    const h = (q.x - p.x) / 3;
    d += ` C${r(p.x + h)},${r(p.y + tangent[i] * h)} ${r(q.x - h)},${r(q.y - tangent[i + 1] * h)} ${r(q.x)},${r(q.y)}`;
  }
  return d;
}

/** The path closed down to the floor, for the light under the trace. */
export function traceArea(points) {
  if (points.length < 2) return "";
  return `${tracePath(points)} L${r(points.at(-1).x)},${FLOOR} L${r(points[0].x)},${FLOOR} Z`;
}

/** Index of the busiest bucket (the latest one on a tie), or -1 when all are zero. */
export function peakIndex(series) {
  let best = -1;
  (series || []).forEach((v, i) => {
    if (v > 0 && (best < 0 || v >= series[best])) best = i;
  });
  return best;
}

/** Which bucket a position 0..1 across the stage falls in. */
export function bucketAt(fraction, count) {
  return Math.min(count - 1, Math.max(0, Math.floor(fraction * count)));
}

/** A clock time inside a day-long window; a date as well for longer ones. */
export function traceTime(ms, windowSeconds) {
  const options = windowSeconds > 86400
    ? { month: "short", day: "numeric", ...(windowSeconds <= 7 * 86400 ? { hour: "numeric" } : {}) }
    : { hour: "numeric", minute: "2-digit" };
  return new Date(ms).toLocaleString(undefined, options);
}

/** Records per type in bucket `i`, most first: [{type, count}]. `telemetry` false leaves telemetry out. */
export function slotTypes(group, i, telemetry = true) {
  return Object.entries(group.series_by_type || {})
    .map(([type, series]) => {
      const hidden = !telemetry && type === "perception" ? group.telemetry_series?.[i] || 0 : 0;
      return { type, count: Math.max(0, (series[i] || 0) - hidden) };
    })
    .filter((t) => t.count > 0)
    .sort((a, b) => b.count - a.count || a.type.localeCompare(b.type));
}

/** How bucket `i` compares with the rest of its window, in one plain sentence. */
export function slotMeaning(series, i) {
  const value = series[i] || 0;
  const mean = series.reduce((a, b) => a + b, 0) / series.length;
  if (!value) return "Nothing arrived in this slot.";
  const average = `${mean < 10 ? Math.round(mean * 10) / 10 : Math.round(mean)} per slot`;
  const ratio = value / mean;
  const times = `${Math.round(ratio * 10) / 10}×`;
  if (Math.max(...series) === value && ratio >= 1.25) return `The peak of this window: ${times} the average of ${average}.`;
  if (ratio >= 1.25) return `Busier than usual: ${times} the average of ${average}.`;
  if (ratio <= 0.75) return `Quieter than usual: the average is ${average}.`;
  return `About usual: the average is ${average}.`;
}
