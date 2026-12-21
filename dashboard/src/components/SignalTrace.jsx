// The activity trend as a trace of light (docs/holo-light.md: every light is
// data). The line is records per bucket, each light is a bucket that holds
// records, and the hand at the right edge is now. Inline SVG and CSS, no canvas.
//
// The SVG stretches to its box (viewBox 0..100, preserveAspectRatio="none") with
// non-scaling strokes, so the line is the same few pixels thick at any width.
// Lights are HTML, positioned in percent, so they stay round.
// Everything is drawn in currentColor: set the color on a parent.
import { useId, useRef, useState } from "react";
import HelpTip from "./HelpTip.jsx";
import { TREND } from "../lib/help.js";
import { bucketAt, peakIndex, traceArea, tracePath, tracePoints, traceTime } from "../lib/trace.js";
import { plural } from "../lib/format.js";

/** The drawing only: the line, the light under it and its lights. */
export function TraceLight({ series, label, active = -1 }) {
  const gradient = `trace-${useId().replace(/:/g, "")}`;
  const points = tracePoints(series);
  const peak = peakIndex(series);
  const path = tracePath(points);
  return (
    <div role="img" aria-label={label} className={`trace-light ${peak < 0 ? "trace-asleep" : ""}`}>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <linearGradient id={gradient} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="currentColor" stopOpacity="0.32" />
            <stop offset="1" stopColor="currentColor" stopOpacity="0" />
          </linearGradient>
        </defs>
        {peak >= 0 && <path d={traceArea(points)} fill={`url(#${gradient})`} />}
        <path className="trace-halo" d={path} />
        <path className="trace-glow" d={path} />
        <path className="trace-line" d={path} />
      </svg>
      {points.filter((p) => p.value > 0).map((p) => (
        <span
          key={p.i}
          aria-hidden="true"
          className={`trace-node ${p.i === peak ? "trace-peak" : ""} ${p.i === active ? "trace-active" : ""}`}
          style={{ left: `${p.x}%`, top: `${p.y}%` }}
        />
      ))}
    </div>
  );
}

/**
 * The full trace: a stage with a time axis and a readout. Point at it, touch it
 * or focus it and use the arrow keys to read any bucket.
 * `since` (ISO) and `bucketSeconds` come from /admin/activity.
 *
 * With `renderSlot`, a click, a tap or Enter opens a bucket in place below the
 * trace: renderSlot({index, from, to}) is its content (from and to are ISO times).
 */
export default function SignalTrace({ series, label, name, since, bucketSeconds, renderSlot }) {
  const [active, setActive] = useState(-1);
  const [picked, setPicked] = useState(-1);
  const keys = useRef(null);
  const panelId = useId();
  const count = series.length;
  const peak = peakIndex(series);
  const start = since ? Date.parse(since) : NaN;
  const timed = Number.isFinite(start) && bucketSeconds > 0;
  const windowSeconds = bucketSeconds * count;
  const at = (bucket) => traceTime(start + bucket * bucketSeconds * 1000, windowSeconds);
  const describe = (i) => {
    const amount = plural(series[i], "record");
    return timed ? `${at(i)} – ${i === count - 1 ? "now" : at(i + 1)} · ${amount}` : amount;
  };
  // A wider window can return a different bucket count: ignore a stale index.
  const shown = active >= 0 && active < count ? active : -1;
  const canOpen = Boolean(renderSlot) && timed && count > 0;
  const open = canOpen && picked >= 0 && picked < count ? picked : -1;
  const lit = shown >= 0 ? shown : open;
  const current = lit >= 0 ? lit : Math.max(peak, 0); // what the keyboard is on
  let readout = "Nothing has arrived in this range.";
  if (lit >= 0) readout = describe(lit);
  else if (peak >= 0) readout = `Peak ${describe(peak)}`;

  function under(e) {
    const box = e.currentTarget.getBoundingClientRect();
    return box.width ? bucketAt((e.clientX - box.left) / box.width, count) : -1;
  }
  const point = (e) => setActive(under(e));
  const toggle = (i) => canOpen && i >= 0 && setPicked(i === open ? -1 : i);

  function step(i) {
    setActive(-1);
    setPicked(i);
  }

  function close() {
    setPicked(-1);
    keys.current?.focus();
  }

  function onKeyDown(e) {
    if (e.key === "Escape" && open >= 0) {
      e.stopPropagation(); // the page's own detail panel also closes on Escape
      close();
    }
  }

  return (
    <div onKeyDown={onKeyDown}>
      <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-4 text-xs text-paper-muted">
        <span>Trend{canOpen && <HelpTip id={panelId} label="About the trend">{TREND}</HelpTip>}</span>
        <span className="font-mono text-paper">{readout}</span>
      </div>
      <div className="trace-stage text-led" onPointerMove={point} onPointerDown={point} onPointerLeave={() => setActive(-1)}
           onClick={(e) => toggle(under(e))}>
        {count > 0 && (
          <input
            ref={keys}
            type="range"
            className="trace-keys"
            min={0}
            max={count - 1}
            value={current}
            aria-label={`${name}: read the trend by time${canOpen ? "; Enter opens a slot" : ""}`}
            aria-valuetext={describe(current)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" && e.key !== " ") return;
              e.preventDefault();
              toggle(current);
            }}
            onChange={(e) => setActive(Number(e.target.value))}
            onFocus={() => setActive((i) => (i >= 0 ? i : current))}
            onBlur={() => setActive(-1)}
          />
        )}
        <TraceLight key={`${since ? windowSeconds : 0}`} series={series} label={label} active={lit} />
        {[...new Set([shown, open])].filter((i) => i >= 0).map((i) => (
          <span key={i} aria-hidden="true" className={`trace-cursor ${i === open ? "trace-picked" : ""}`}
                style={{ left: `${((i + 0.5) / count) * 100}%` }} />
        ))}
        <span aria-hidden="true" className="trace-now" />
      </div>
      {timed && (
        <div aria-hidden="true" className="mt-1 flex justify-between font-mono text-xs text-paper-faint">
          <span>{at(0)}</span>
          <span>{at(count / 2)}</span>
          <span>now</span>
        </div>
      )}
      {open >= 0 && (
        <section id={panelId} aria-label={`${name}: ${describe(open)}`}
                 className="mt-2 rounded-lg border border-ink-line bg-ink-raised p-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-mono text-sm" role="status">{describe(open)}</h4>
            <div className="flex gap-2">
              <button type="button" className="btn" disabled={open === 0} onClick={() => step(open - 1)}>Earlier</button>
              <button type="button" className="btn" disabled={open === count - 1} onClick={() => step(open + 1)}>Later</button>
              <button type="button" className="btn" onClick={close}>Close</button>
            </div>
          </div>
          {renderSlot({
            index: open,
            from: new Date(start + open * bucketSeconds * 1000).toISOString(),
            to: new Date(start + (open + 1) * bucketSeconds * 1000).toISOString(),
          })}
        </section>
      )}
    </div>
  );
}
