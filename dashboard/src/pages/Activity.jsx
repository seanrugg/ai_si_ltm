// Activity page (issue #75): swarm activity overview for the research dashboard.
// Data: GET /admin/activity?hours=<1|24|168|720>, grouped by swarm (busiest first),
// the free-agent group reported as key null and titled "Free agents".
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useApi } from "../api/useApi.js";
import { EmptyState, ErrorNote, Loading, PageHeader } from "../components/ui.jsx";
import NeedsAttention from "../components/NeedsAttention.jsx";
import CategoryDetail from "../components/CategoryDetail.jsx";
import OrbitalView from "../components/OrbitalView.jsx";
import PhaseView from "../components/PhaseView.jsx";
import MeshView from "../components/MeshView.jsx";
import SignalTrace from "../components/SignalTrace.jsx";
import SlotDetail from "../components/SlotDetail.jsx";
import { Sparkline, StackedBar, TypeLegend } from "../components/charts.jsx";
import { isSurge, trend, typeColor, TYPE_ORDER } from "../lib/activity.js";
import { localTime, plural } from "../lib/format.js";

const WINDOWS = [
  { label: "1h", hours: 1 },
  { label: "24h", hours: 24 },
  { label: "7d", hours: 168 },
  { label: "30d", hours: 720 },
];
// Card views (#505), kept in ?view= (the hash is the page route).
export const VIEWS = [
  { id: "orbital", label: "Orbital" },
  { id: "phase", label: "Phase space" },
  { id: "mesh", label: "Mesh" },
];
const FREE_AGENTS = "Free agents";
const REFRESH_MS = 30_000;
const PING_MS = 2_000;

function keyOf(group) {
  return group.key === null ? FREE_AGENTS : String(group.key);
}

// When telemetry is hidden, subtract each group's telemetry count from its
// displayed total and from by_type.perception (telemetry records are perceptions).
function withoutTelemetry(group) {
  const tele = group.telemetry || 0;
  const byType = { ...group.by_type };
  byType.perception = Math.max(0, (byType.perception || 0) - tele);
  return {
    ...group,
    total: Math.max(0, group.total - tele),
    by_type: byType,
    // Drop the per-bucket telemetry count so the sparkline matches the bars.
    series: group.series.map((n, i) => Math.max(0, n - (group.telemetry_series?.[i] || 0))),
  };
}

function trendArrow(direction) {
  if (direction === "up") return "▲";
  if (direction === "down") return "▼";
  return "▬"; // flat or new
}

export default function Activity() {
  const [params, setParams] = useSearchParams();
  const [includeTelemetry, setIncludeTelemetry] = useState(true);
  const [live, setLive] = useState(false);
  // One detail panel (#503): a swarm (card key), a record type, or both.
  const [selection, setSelection] = useState({ swarm: null, type: null });
  const typeFilter = selection.type;
  const [pings, setPings] = useState({}); // card key -> timestamp of the last new-activity ping
  const prevTotals = useRef({});
  const [reducedMotion, setReducedMotion] = useState(false);
  const cardRefs = useRef({}); // card key -> its header button
  const opener = useRef(null); // the control that opened the panel, to return focus to on close

  const requested = Number(params.get("hours"));
  const hours = Number.isFinite(requested) && requested >= 1 && requested <= 720 ? requested : 24;
  const view = VIEWS.some((v) => v.id === params.get("view")) ? params.get("view") : "orbital";

  const { data, error, loading, reload } = useApi("/admin/activity", { hours });
  const groups = (data?.groups || []).map((g) =>
    includeTelemetry ? g : withoutTelemetry(g)
  );
  const openGroup = selection.swarm;
  const openGroupData = openGroup ? groups.find((g) => keyOf(g) === openGroup) : undefined;
  const panelOpen = Boolean(selection.type || openGroupData);

  // Summed counts across every group for the type legend, with the same
  // telemetry setting as the cards.
  const summed = {};
  for (const g of groups) {
    for (const [type, count] of Object.entries(g.by_type || {})) {
      summed[type] = (summed[type] || 0) + count;
    }
  }

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return undefined;
    const mql = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReducedMotion(mql.matches);
    const handler = () => setReducedMotion(mql.matches);
    mql.addEventListener("change", handler);
    return () => mql.removeEventListener("change", handler);
  }, []);

  // New-activity cue: in Live mode, ping any card whose total grew since the
  // previous fetch. The ring is removed after PING_MS by the expiry interval
  // below, and never added under prefers-reduced-motion: reduce.
  useEffect(() => {
    if (!live || !data) return;
    const now = {};
    const justPinged = [];
    for (const g of data.groups) {
      const k = keyOf(g);
      now[k] = g.total;
      const prev = prevTotals.current[k];
      if (prev !== undefined && g.total > prev && !reducedMotion) justPinged.push(k);
    }
    prevTotals.current = now;
    if (justPinged.length) {
      setPings((cur) => {
        const next = { ...cur };
        for (const k of justPinged) next[k] = Date.now();
        return next;
      });
    }
  }, [data, live, reducedMotion]);

  useEffect(() => {
    const id = setInterval(() => {
      const now = Date.now();
      setPings((cur) => {
        const next = {};
        let changed = false;
        for (const [k, t] of Object.entries(cur)) {
          if (now - t < PING_MS) next[k] = t;
          else changed = true;
        }
        return changed ? next : cur;
      });
    }, 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!live) return undefined;
    const id = setInterval(() => reload(), REFRESH_MS);
    return () => clearInterval(id);
  }, [live, reload]);

  const highlighted = new Set(
    Object.keys(pings).filter((k) => Date.now() - pings[k] < PING_MS)
  );

  // Window and view share the query string: changing one keeps the other.
  function setParam(name, value) {
    const next = new URLSearchParams(params);
    next.set(name, value);
    setParams(next);
  }

  function pickWindow(h) {
    setParam("hours", String(h));
  }

  // Remember what opened the panel (only when it was closed), so Close and
  // Escape can hand focus back to it.
  function select(next) {
    if (!panelOpen && typeof document !== "undefined") opener.current = document.activeElement;
    setSelection(next);
  }

  function toggleType(type) {
    // A chip keeps the open swarm: the panel narrows to that type within it.
    select({ swarm: selection.swarm, type: selection.type === type ? null : type });
  }

  function toggleSwarm(groupKey) {
    if (selection.swarm === groupKey && !selection.type) select({ swarm: null, type: null });
    else select({ swarm: groupKey, type: null });
  }

  function onSegment(groupKey, type) {
    // A shell click on a swarm's orbital view opens that type within that swarm.
    select({ swarm: groupKey, type });
  }

  function closePanel() {
    const back = opener.current;
    const fallback = selection.swarm ? cardRefs.current[selection.swarm] : null;
    setSelection({ swarm: null, type: null });
    opener.current = null;
    const target = back && back.isConnected ? back : fallback;
    target?.focus?.();
  }

  // Overview (#380): what needs the admin first, then the activity summary.
  const top = (
    <>
      <PageHeader title="Overview" voice="overview" />
      <NeedsAttention />
      <h2 className="mb-2 text-base font-bold">Activity</h2>
    </>
  );
  if (loading && !data) return <>{top}<Loading what="Loading activity" /></>;
  if (error) return <>{top}<ErrorNote error={error} onRetry={reload} /></>;

  return (
    <>
      {top}
      <div>
        <form
          onSubmit={(e) => e.preventDefault()}
          className="mb-4 flex flex-wrap items-end gap-3"
          aria-label="Activity controls"
        >
          {WINDOWS.map((w) => (
            <button
              key={w.hours}
              type="button"
              aria-pressed={hours === w.hours}
              onClick={() => pickWindow(w.hours)}
              className={`btn min-h-[44px] ${
                hours === w.hours ? "bg-ink-hover font-bold text-paper" : ""
              }`}
            >
              {w.label}
            </button>
          ))}
          <label className="flex items-center gap-2 text-sm text-paper-muted cursor-pointer">
            <input
              type="checkbox"
              checked={includeTelemetry}
              onChange={() => setIncludeTelemetry((x) => !x)}
              className="accent-led"
            />
            Include telemetry (heartbeats, health, sensor readings)
          </label>
          <label className="flex items-center gap-2 text-sm text-paper-muted cursor-pointer">
            <input
              type="checkbox"
              checked={live}
              onChange={() => setLive((x) => !x)}
              className="accent-led"
            />
            Live — refetch every 30 s
          </label>
          <div role="group" aria-label="View" className="flex flex-wrap gap-2">
            {VIEWS.map((v) => (
              <button
                key={v.id}
                type="button"
                aria-pressed={view === v.id}
                onClick={() => setParam("view", v.id)}
                className={`btn min-h-[44px] ${view === v.id ? "bg-ink-hover font-bold text-paper" : ""}`}
              >
                {v.label}
              </button>
            ))}
          </div>
        </form>
      </div>

      <TypeLegend counts={summed} onType={toggleType} active={typeFilter} />

      {groups.length === 0 && (
        <EmptyState title="No activity in this window">
          Try a wider window (1h, 24h, 7d, 30d) or turn Live on.
        </EmptyState>
      )}

      <ul className="mt-6 flex flex-col gap-3" aria-label="Swarm activity">
        {groups.map((g) => {
          const key = keyOf(g);
          const surge = isSurge(g.total, g.previous_total);
          const t = trend(g.total, g.previous_total);
          return (
            <li
              key={key}
              className={`rounded-lg border p-3 ${surge ? "border-warn" : "border-ink-line"} ${
                highlighted.has(key) ? "ring-2 ring-led" : ""
              }`}
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2 px-3 py-2">
                <div>
                  <h3>
                    <button
                      type="button"
                      aria-expanded={openGroup === key}
                      aria-controls="detail-panel"
                      onClick={() => toggleSwarm(key)}
                      ref={(el) => (cardRefs.current[key] = el)}
                      className="text-base font-bold text-paper hover:underline bg-transparent border-none p-0 m-0 flex items-center cursor-pointer"
                    >
                      {key}
                    </button>
                  </h3>
                  <p className="text-sm text-paper-muted">{plural(g.total, "record")}</p>
                </div>
                <p className="font-mono text-sm">
                  <span aria-hidden="true">{trendArrow(t.direction)} </span>
                  {t.label}
                </p>
                {surge && (
                  <span className="rounded border border-warn bg-warn/20 px-2 py-0.5 text-xs font-bold text-warn">
                    Surge
                  </span>
                )}
              </div>
              <div className="mt-2 px-3">
                <SignalTrace
                  key={hours}
                  series={g.series}
                  name={key}
                  label={`${key}: records per bucket`}
                  since={data?.since}
                  bucketSeconds={data?.bucket_seconds}
                  renderSlot={(slot) => <SlotDetail group={g} slot={slot} includeTelemetry={includeTelemetry} />}
                />
              </div>
              <div className="mt-3">
                {view === "orbital" ? (
                  <OrbitalView
                    label={key}
                    byType={g.by_type}
                    selectedType={typeFilter}
                    showSelection={!selection.swarm || selection.swarm === key}
                    onPickType={(type) => onSegment(key, type)}
                    hours={hours}
                    swarm={g.key ?? "none"}
                    includeTelemetry={includeTelemetry}
                  />
                ) : (
                  <MemberViews
                    view={view}
                    group={g}
                    hours={hours}
                    since={data?.since}
                    bucketSeconds={data?.bucket_seconds}
                    includeTelemetry={includeTelemetry}
                    selectedType={!selection.swarm || selection.swarm === key ? typeFilter : null}
                  />
                )}
              </div>
            </li>
          );
        })}
      </ul>

    {panelOpen && (
      <DetailPanel
        group={openGroupData}
        type={selection.type}
        allTotal={groups.reduce((sum, g) => sum + g.total, 0)}
        hours={hours}
        since={data?.since}
        bucketSeconds={data?.bucket_seconds}
        includeTelemetry={includeTelemetry}
        onWiden={() => setSelection({ swarm: null, type: selection.type })}
        onClearType={() => setSelection({ swarm: selection.swarm, type: null })}
        onClose={closePanel}
      />
    )}
    </>
  );
}


// The detail panel (#76, #503): one panel below the cards, scoped to a swarm,
// a record type, or a type within a swarm. A breadcrumb shows the scope; each
// crumb widens it. Esc or Close returns focus to whatever opened it.
function DetailPanel({ group, type, allTotal, hours, since, bucketSeconds, includeTelemetry, onWiden, onClearType, onClose }) {
  const key = group ? keyOf(group) : null;

  // One Escape handler for the panel.
  useEffect(() => {
    const handler = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onClose]);

  return (
    <section
      id="detail-panel"
      className="mt-6 rounded-lg border border-ink-line bg-ink-raised p-4"
      aria-label={type ? `${type} records${key ? ` in ${key}` : ""}` : `${key} detail`}
      aria-live="polite"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Scope">
          <ol className="flex flex-wrap items-center gap-x-1.5 text-base">
            <li>
              {key && type ? (
                <button type="button" onClick={onWiden} className="text-paper-muted underline-offset-2 hover:underline">
                  All swarms
                </button>
              ) : (
                <span className="text-paper-muted">All swarms</span>
              )}
            </li>
            {key && (
              <li className="flex items-center gap-x-1.5">
                <span aria-hidden="true" className="text-paper-faint">›</span>
                {type ? (
                  <button type="button" onClick={onClearType} className="font-bold text-paper underline-offset-2 hover:underline">
                    {key}
                  </button>
                ) : (
                  <h2 aria-current="page" className="font-bold text-paper">{key}</h2>
                )}
              </li>
            )}
            {type && (
              <li className="flex items-center gap-x-1.5">
                <span aria-hidden="true" className="text-paper-faint">›</span>
                <span aria-hidden="true" className="inline-block h-3 w-3 rounded-sm" style={{ backgroundColor: typeColor(type) }} />
                <h2 aria-current="page" className="font-mono font-bold text-paper">{type}</h2>
              </li>
            )}
          </ol>
        </nav>
        <div className="flex flex-wrap gap-2">
          {type && (
            <button type="button" onClick={onClearType} className="btn">
              Clear type
            </button>
          )}
          <button type="button" onClick={onClose} className="btn">
            Close
          </button>
        </div>
      </div>

      {type ? (
        <CategoryDetail
          type={type}
          swarm={group ? group.key ?? "none" : undefined}
          scopeLabel={key || "all swarms"}
          scopeTotal={group ? group.total : allTotal}
          hours={hours}
          includeTelemetry={includeTelemetry}
        />
      ) : (
        <SwarmDetail group={group} hours={hours} since={since} bucketSeconds={bucketSeconds} includeTelemetry={includeTelemetry} />
      )}
    </section>
  );
}

// Phase space and mesh (#505) need the swarm's members: one request per card.
function MemberViews({ view, group, hours, since, bucketSeconds, includeTelemetry, selectedType }) {
  const key = keyOf(group);
  const { data, error, loading, reload } = useApi("/admin/activity", {
    hours, group: "member", swarm: group.key ?? "none",
  });
  if (loading && !data) return <Loading what={`Loading ${key} members`} />;
  if (error) return <ErrorNote error={error} onRetry={reload} />;
  // Telemetry hidden: totals and by_type lose it here; PhaseView takes it off the perception series.
  const members = (data?.groups || []).map((m) => (includeTelemetry ? m : withoutTelemetry(m)));
  if (view === "phase") {
    return (
      <PhaseView members={members} scopeLabel={key} since={since} bucketSeconds={bucketSeconds} includeTelemetry={includeTelemetry} />
    );
  }
  return <MeshView members={members} scopeLabel={key} selectedType={selectedType} />;
}

// A swarm with no type picked: its members and records over time (the former
// drill-down, issue #76).
function SwarmDetail({ group, hours, since, bucketSeconds, includeTelemetry }) {
  const key = keyOf(group);
  const navigate = useNavigate();
  const [tableView, setTableView] = useState(false);
  const { data, error, loading, reload } = useApi("/admin/activity", {
    hours, group: "member", swarm: group.key ?? "none",
  });
  const members = (data?.groups || [])
    .map((m) => (includeTelemetry ? m : withoutTelemetry(m)))
    .sort((a, b) => b.total - a.total);
  const total = members.reduce((sum, m) => sum + m.total, 0);

  // Types that actually appear, in the legend's group order.
  const typesPresent = new Set();
  for (const m of members) for (const t of Object.keys(m.by_type || {})) typesPresent.add(t);
  const showTypes = TYPE_ORDER.filter((t) => typesPresent.has(t));

  if (loading && !data) return <Loading what="Loading members" />;
  if (error) return <ErrorNote error={error} onRetry={reload} />;

  return (
    <>
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-3">
        <p className="text-sm text-paper-muted">{plural(members.length, "member")} · {plural(total, "record")}</p>
        <button type="button" onClick={() => setTableView((v) => !v)} className="btn">
          {tableView ? "Show as chart" : "Show as table"}
        </button>
      </div>

      {members.length === 0 ? (
        <EmptyState title="No members with activity in this window" />
      ) : tableView ? (
        <DrillTable members={members} showTypes={showTypes} />
      ) : (
        <>
          {/* Over time: stacked columns from the parent card's series_by_type. */}
          <div className="mb-4">
            <h3 className="text-sm font-bold text-paper-muted">Records over time</h3>
            <DrillOverTime
              seriesByType={group.series_by_type}
              since={since}
              bucketSeconds={bucketSeconds}
              types={showTypes}
            />
          </div>

          <ul className="mt-4 flex flex-col gap-2" aria-label={`Members in ${key}`}>
            {members.map((m) => {
              const t = trend(m.total, m.previous_total);
              return (
                <li key={m.key} className="flex flex-col md:flex-row md:items-center gap-3 p-2 rounded-lg border border-ink-line">
                  <div className="flex-1 min-w-0">
                    <Link to={timelineUrl({ agent: m.key, since })} className="font-bold text-paper underline-offset-2 hover:underline">
                      {m.key}
                    </Link>
                    <p className="text-sm text-paper-muted">
                      {plural(m.total, "record")} · {t.label}
                    </p>
                  </div>
                  <div className="flex-1 text-led">
                    <Sparkline series={m.series} label={`${m.key}: records per bucket`} />
                  </div>
                  <div className="flex-1">
                    <StackedBar
                      byType={m.by_type}
                      onSegment={(type) => navigate(timelineUrl({ agent: m.key, type, since }))}
                      label={`${m.key} by record type`}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </>
  );
}

// Per-member rows as an HTML table (per-member x type counts), for screen-reader
// users and for copying.
function DrillTable({ members, showTypes }) {
  return (
    <table className="mt-4 w-full border border-ink-line border-collapse text-sm">
      <thead>
        <tr>
          <th scope="col" className="text-left border-b border-r border-ink-line bg-ink-raised p-2">
            Member
          </th>
          {showTypes.map((type) => (
            <th scope="col" key={type} className="text-left border-b border-r border-ink-line bg-ink-raised p-2 font-mono">
              {type}
            </th>
          ))}
          <th scope="col" className="text-left border-b border-ink-line bg-ink-raised p-2 font-mono">
            Total
          </th>
        </tr>
      </thead>
      <tbody>
        {members.map((m) => (
          <tr key={m.key} className="border-b border-ink-line">
            <th scope="row" className="border-r border-ink-line p-2 text-paper">
              {m.key}
            </th>
            {showTypes.map((type) => (
              <td key={type} className="border-r border-ink-line p-2 font-mono">
                {m.by_type[type] || 0}
              </td>
            ))}
            <td className="p-2 font-mono">{m.total.toLocaleString()}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// 24 stacked columns from the parent card's series_by_type; x labels at the
// first, middle and last bucket.
function DrillOverTime({ seriesByType, since, bucketSeconds, types }) {
  const width = 720;
  const height = 110;
  const colWidth = width / 24;
  const start = since ? Date.parse(since) : Date.now();
  const totals = [];
  let maxTotal = 0;
  for (let i = 0; i < 24; i++) {
    let total = 0;
    for (const type of types) total += (seriesByType[type] || [])[i] || 0;
    totals.push(total);
    maxTotal = Math.max(maxTotal, total);
  }
  const columns = [];
  for (let i = 0; i < 24; i++) {
    let y = height;
    const segs = [];
    for (const type of types) {
      const count = (seriesByType[type] || [])[i] || 0;
      if (!count) continue;
      const h = maxTotal ? (count / maxTotal) * height : 0;
      y -= h;
      segs.push(<rect key={type} x={1} y={y} width={colWidth - 2} height={h} fill={typeColor(type)} />);
    }
    const bucketStart = new Date(start + i * bucketSeconds * 1000);
    const bucketEnd = new Date(bucketStart.getTime() + bucketSeconds * 1000);
    columns.push(
      <g key={i} transform={`translate(${i * colWidth},0)`}>
        <title>{hhmm(bucketStart)}–{hhmm(bucketEnd)}: {plural(totals[i], "record")}</title>
        {segs}
      </g>
    );
  }
  // Labels are HTML, not SVG text: the SVG scales to the card width, which
  // inflated SVG font sizes on wide screens and clipped the last label.
  const labels = [0, 11, 23].map((i) => (
    <span key={i}>{localTime(new Date(start + i * bucketSeconds * 1000).toISOString())}</span>
  ));
  return (
    <div>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Records over time" className="block w-full">
        {columns}
      </svg>
      <div className="mt-1 flex justify-between text-xs text-paper-muted" aria-hidden="true">
        {labels}
      </div>
    </div>
  );
}

function hhmm(date) {
  return date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

function timelineUrl(query) {
  const clean = Object.fromEntries(Object.entries(query).filter(([, v]) => v !== undefined && v !== ""));
  return `/timeline?${new URLSearchParams(clean).toString()}`;
}
