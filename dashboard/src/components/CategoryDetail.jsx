// What makes up one record type (issue #503): count and share, a 24-bucket
// histogram, streams (record tags), members, sources and the newest records.
// Data: GET /admin/activity/breakdown (#502). DOM only, no canvas: this is also
// the accessible version of the activity views. Every string from the API is
// rendered as text; colors come from TYPE_COLORS only (lib/activity.js).
import { Link } from "react-router-dom";
import { useApi } from "../api/useApi.js";
import { ErrorNote, Loading } from "./ui.jsx";
import RecordLink from "./RecordLink.jsx";
import { typeColor } from "../lib/activity.js";
import { localTime, plural } from "../lib/format.js";

const HIST_HEIGHT = 64;

/** Query params for the breakdown request. `swarm`: a swarm name, "none" (free agents) or undefined (all). */
export function breakdownParams({ type, hours, swarm, member, includeTelemetry }) {
  const params = { type, hours, include_telemetry: includeTelemetry ? "true" : "false" };
  if (swarm !== undefined && swarm !== null) params.swarm = swarm;
  if (member) params.member = member;
  return params;
}

/** "42%" of `total`, or "" when there is nothing to compare against. */
export function shareOf(n, total) {
  if (!total) return "";
  const pct = (n / total) * 100;
  if (n > 0 && pct < 1) return "<1%";
  return `${Math.round(pct)}%`;
}

function hhmm(date) {
  return date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

function bucketRange(since, bucketSeconds, i) {
  const start = new Date(Date.parse(since) + i * bucketSeconds * 1000);
  const end = new Date(start.getTime() + bucketSeconds * 1000);
  return `${localTime(start.toISOString())} – ${hhmm(end)}`;
}

function timelineUrl(query) {
  const clean = Object.fromEntries(Object.entries(query).filter(([, v]) => v !== undefined && v !== ""));
  return `/timeline?${new URLSearchParams(clean).toString()}`;
}

function CountBar({ label, n, max, color, children }) {
  return (
    <li className="grid grid-cols-[minmax(6rem,10rem)_1fr_4.5rem] items-center gap-2 text-sm">
      <span className="truncate">{children ?? <span className="font-mono">{label}</span>}</span>
      <span aria-hidden="true" className="block h-2 rounded bg-ink-line">
        <span className="block h-2 rounded" style={{ width: `${max ? (n / max) * 100 : 0}%`, backgroundColor: color }} />
      </span>
      <span className="text-right font-mono">{Number(n).toLocaleString()}</span>
    </li>
  );
}

function Histogram({ series, since, bucketSeconds, color, type }) {
  const max = Math.max(0, ...series);
  return (
    <div>
      <h3 className="mb-2 text-sm font-bold text-paper-muted">Records over time</h3>
      <div aria-hidden="true" className="flex items-end gap-0.5 border-b border-ink-line" style={{ height: HIST_HEIGHT }}>
        {series.map((n, i) => (
          <span
            key={i}
            title={`${bucketRange(since, bucketSeconds, i)}: ${plural(n, "record")}`}
            className="block flex-1 rounded-t-sm"
            style={{ height: max ? Math.max(n ? 2 : 0, (n / max) * HIST_HEIGHT) : 0, backgroundColor: color }}
          />
        ))}
      </div>
      <div aria-hidden="true" className="mt-1 flex justify-between text-xs text-paper-muted">
        <span>{localTime(since)}</span>
        <span>now</span>
      </div>
      <ol className="sr-only" aria-label={`${type} records per bucket, oldest first`}>
        {series.map((n, i) => (
          <li key={i}>{bucketRange(since, bucketSeconds, i)}: {plural(n, "record")}</li>
        ))}
      </ol>
    </div>
  );
}

/**
 * Props:
 *   type              record type to break down
 *   swarm             swarm name, "none" for free agents, or undefined for all swarms
 *   scopeLabel        "echo-base", "Free agents" or "all swarms" (for sentences)
 *   scopeTotal        records in the scope, with the page's telemetry setting (for the share)
 *   hours             window
 *   includeTelemetry  the page's telemetry checkbox
 */
export default function CategoryDetail({ type, swarm, scopeLabel, scopeTotal, hours, includeTelemetry }) {
  const { data, error, loading, reload } = useApi(
    "/admin/activity/breakdown",
    breakdownParams({ type, hours, swarm, includeTelemetry }),
  );
  if (loading && !data) return <Loading what={`Loading ${type} records`} />;
  if (error) return <ErrorNote error={error} onRetry={reload} />;
  if (!data) return null;

  const color = typeColor(type);
  const inScope = swarm === undefined || swarm === null ? "" : ` of ${scopeLabel}`;

  if (data.total === 0) {
    return (
      <p className="max-w-prose text-paper-muted">
        No member{inScope} emitted <span className="font-mono text-paper">{type}</span> records in this window
        {includeTelemetry ? "" : " (telemetry hidden)"}. Nothing is missing from the log: these records were never sent.
      </p>
    );
  }

  const share = shareOf(data.total, scopeTotal);
  const streamMax = Math.max(0, ...data.streams.map((s) => s.n));
  const memberMax = Math.max(0, ...data.members.map((m) => m.n));
  const extras = [];
  if (data.flags?.telemetry) extras.push(`${plural(data.flags.telemetry, "record")} tagged telemetry`);
  if (data.flags?.internal) extras.push(`${plural(data.flags.internal, "record")} tagged internal`);
  if (data.untagged) extras.push(`${plural(data.untagged, "record")} with no other tag`);

  return (
    <div className="flex flex-col gap-5">
      <p className="flex flex-wrap items-baseline gap-x-3">
        <span className="font-mono text-3xl">{Number(data.total).toLocaleString()}</span>
        <span className="text-sm text-paper-muted">
          {type} records
          {share && <> · {share} of {scopeLabel === "all swarms" ? "all" : `${scopeLabel}'s`} {plural(scopeTotal, "record")} in this window</>}
        </span>
      </p>

      <Histogram series={data.series} since={data.since} bucketSeconds={data.bucket_seconds} color={color} type={type} />

      <div className="grid gap-6 md:grid-cols-2">
        <section aria-label="Streams">
          <h3 className="mb-2 text-sm font-bold text-paper-muted">Streams (record tags)</h3>
          {data.streams.length === 0 ? (
            <p className="text-sm text-paper-muted">No stream tags on these records.</p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {data.streams.map((s) => (
                <CountBar key={s.tag} label={s.tag} n={s.n} max={streamMax} color={color} />
              ))}
            </ul>
          )}
          {extras.length > 0 && <p className="mt-2 text-xs text-paper-muted">Also: {extras.join(" · ")}</p>}
          {data.sampled && (
            <p className="mt-1 text-xs text-paper-muted">Tags counted from the newest 20,000 records only.</p>
          )}
        </section>

        <section aria-label="Members and sources">
          <h3 className="mb-2 text-sm font-bold text-paper-muted">Members</h3>
          <ul className="flex flex-col gap-1.5">
            {data.members.map((m) => (
              <CountBar key={m.agent} n={m.n} max={memberMax} color={color}>
                <Link to={timelineUrl({ agent: m.agent, type, since: data.since })} className="text-paper underline-offset-2 hover:underline">
                  {m.agent}
                </Link>
              </CountBar>
            ))}
          </ul>
          {data.sources.length > 0 && (
            <>
              <h3 className="mb-1 mt-4 text-sm font-bold text-paper-muted">Sources</h3>
              <ul className="flex flex-col gap-0.5 text-sm">
                {data.sources.map((s) => (
                  <li key={s.sw}>
                    <span className="font-mono">{s.sw}</span>{" "}
                    <span className="font-mono text-paper-muted">{Number(s.n).toLocaleString()}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      </div>

      <section aria-label="Latest records">
        <h3 className="mb-2 text-sm font-bold text-paper-muted">Latest</h3>
        <ul className="flex flex-col gap-1 text-sm">
          {data.latest.map((r) => (
            <li key={`${r.agent}:${r.seq}`}>
              <RecordLink agent={r.agent} seq={r.seq} className="font-mono text-paper underline underline-offset-2">
                {r.agent}:{r.seq}
              </RecordLink>{" "}
              <span className="font-mono text-xs text-paper-muted">{localTime(r.ts)}</span>
              {r.summary ? <> · {r.summary}</> : null}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
