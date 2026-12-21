// What one light on the activity trend stands for: how that time slot compares
// with the rest of the window, its record types, who sent them and the newest
// records. Opened in place by SignalTrace. Counts come from the card's own data;
// members and records come from GET /admin/timeline for the slot.
import { Link } from "react-router-dom";
import { useApi } from "../api/useApi.js";
import { typeColor } from "../lib/activity.js";
import { localTime, plural } from "../lib/format.js";
import { slotMeaning, slotTypes } from "../lib/trace.js";
import { ALL_TYPES } from "../lib/typeFilter.js";
import RecordLink from "./RecordLink.jsx";
import { ErrorNote, Loading } from "./ui.jsx";

const FETCH = 100; // the member list is counted from at most this many
const SHOWN = 6;

function timelineUrl(query) {
  const clean = Object.fromEntries(Object.entries(query).filter(([, v]) => v));
  return `/timeline?${new URLSearchParams(clean)}`;
}

// The Timeline splits perceptions into three filter types; the cards count them as one.
function timelineType(type, telemetry) {
  return type === "perception" && telemetry ? "sensed,perception,self_report" : type;
}

export default function SlotDetail({ group, slot, includeTelemetry }) {
  const swarm = group.key ?? "none";
  const range = { swarm, since: slot.from, until: slot.to };
  const types = slotTypes(group, slot.index, includeTelemetry);
  const count = group.series[slot.index] || 0;
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p>{slotMeaning(group.series, slot.index)}</p>
      {count > 0 && (
        <>
          <ul className="flex flex-wrap gap-2" aria-label="Record types in this slot">
            {types.map((t) => (
              <li key={t.type}>
                <Link className="btn" to={timelineUrl({ ...range, type: timelineType(t.type, includeTelemetry) })}>
                  <span aria-hidden="true" className="inline-block h-3 w-3 rounded-sm" style={{ backgroundColor: typeColor(t.type) }} />
                  {t.type} <span className="font-mono text-paper-muted">{t.count.toLocaleString()}</span>
                </Link>
              </li>
            ))}
          </ul>
          {/* Keyed by slot, so another slot never shows this one's records while it loads. */}
          <SlotRecords key={slot.index} swarm={swarm} slot={slot} includeTelemetry={includeTelemetry} />
          <p>
            <Link className="underline underline-offset-2"
                  to={timelineUrl({ ...range, type: includeTelemetry ? ALL_TYPES.join(",") : "" })}>
              Open this slot in the Timeline
            </Link>
          </p>
        </>
      )}
    </div>
  );
}

function SlotRecords({ swarm, slot, includeTelemetry }) {
  const { data, error, loading, reload } = useApi("/admin/timeline", {
    swarm, from: slot.from, to: slot.to, limit: FETCH, type: ALL_TYPES.join(","),
    ...(includeTelemetry ? {} : { exclude_tag: "telemetry" }),
  });
  if (loading && !data) return <Loading what="Loading this slot's records" />;
  if (error) return <ErrorNote error={error} onRetry={reload} />;
  const records = data?.records || [];
  if (!records.length) return <p className="text-paper-muted">These records are no longer in the log.</p>;
  const byMember = new Map();
  for (const r of records) byMember.set(r.agent, (byMember.get(r.agent) || 0) + 1);
  const members = [...byMember].sort((a, b) => b[1] - a[1]);
  return (
    <>
      <p>
        <span className="text-paper-muted">Sent by </span>
        {members.map(([agent, n], i) => (
          <span key={agent}>{i > 0 && ", "}{agent} <span className="font-mono text-paper-muted">{n}</span></span>
        ))}
        {records.length === FETCH && <span className="text-paper-muted"> (newest {FETCH} records)</span>}
      </p>
      <div>
        <h5 className="mb-1 font-bold text-paper-muted">
          {records.length > SHOWN ? `Newest ${SHOWN} records` : plural(records.length, "record")}
        </h5>
        <ul className="flex flex-col gap-1">
          {records.slice(0, SHOWN).map((r) => (
            <li key={`${r.agent}:${r.seq}`} className="break-words">
              <span aria-hidden="true" className="mr-2 inline-block h-2 w-2 rounded-full" style={{ backgroundColor: typeColor(r.type) }} />
              <RecordLink agent={r.agent} seq={r.seq} className="font-mono underline underline-offset-2">{r.agent}:{r.seq}</RecordLink>{" "}
              <span className="font-mono text-xs text-paper-muted">{localTime(r.ts)} · {r.type}</span>
              {r.summary ? <> · {r.summary}</> : null}
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}
