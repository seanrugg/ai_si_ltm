// Small shared pieces. Keep pages consistent by reusing these.
import { useState } from "react";
import { hashColors, shortHash } from "../lib/format.js";
import { useVoice } from "../lib/voice.js";

export function HashStrip({ hash, label, className = "" }) {
  const colors = hashColors(hash);
  if (!colors.length) return null;
  return (
    <span className={`inline-flex items-center gap-2 ${className}`} title={hash}>
      <span className="inline-flex h-3 overflow-hidden rounded-sm" aria-hidden="true">
        {colors.map((c, i) => (
          <span key={i} style={{ background: c }} className="w-1.5" />
        ))}
      </span>
      {label !== false && <span className="hash">{label ?? shortHash(hash)}</span>}
    </span>
  );
}

const STATUS_STYLES = {
  active: "text-ok border-ok/40",
  ok: "text-ok border-ok/40",
  success: "text-ok border-ok/40",
  pending: "text-led border-led/50",
  approved: "text-ok border-ok/40",
  partial: "text-warn border-warn/40",
  empty: "text-paper-muted border-ink-line",
  revoked: "text-paper-muted border-ink-line",
  rejected: "text-paper-muted border-ink-line",
  abandoned: "text-paper-muted border-ink-line",
  reflex_stop: "text-warn border-warn/40",
  stuck: "text-warn border-warn/40",
  broken: "text-bad border-bad/50",
  failed: "text-bad border-bad/50",
  proposed: "text-led border-led/50",
  in_force: "text-ok border-ok/40",
  retired: "text-paper-muted border-ink-line",
};

const STATUS_TEXT = {
  reflex_stop: "reflex stop",
  proposed: "Proposed",
  in_force: "In force",
  retired: "Retired",
};

export function StatusBadge({ status }) {
  if (!status) return null;
  return (
    <span className={`inline-block rounded border px-1.5 text-xs ${STATUS_STYLES[status] || "border-ink-line text-paper-muted"}`}>
      {STATUS_TEXT[status] || status}
    </span>
  );
}

// A themed voice (#509) adds an aria-hidden flourish; the status text stays plain.
export function Loading({ what = "Loading" }) {
  const voice = useVoice();
  const [seed] = useState(Math.random);
  const flourish = voice.pick("loading", seed);
  return (
    <p className="py-8 text-sm text-paper-muted" role="status">
      {what}…
      {flourish && <span aria-hidden="true" className="voice-line ml-2">{flourish}</span>}
    </p>
  );
}

/**
 * A theme's line for `k` (#511), aria-hidden: decoration beside plain text, so
 * screen readers hear the same page in every theme. Nothing in a theme without
 * a voice. `as` picks the element ("span" or "p").
 */
export function Flavor({ k, as: Tag = "span", className = "" }) {
  const voice = useVoice();
  const [seed] = useState(Math.random);
  const line = voice.pick(k, seed);
  if (!line) return null;
  return <Tag aria-hidden="true" data-voice={k} className={`voice-line ${className}`}>{line}</Tag>;
}

export function ErrorNote({ error, onRetry }) {
  if (!error) return null;
  return (
    <div className="my-4 rounded-md border border-bad/50 bg-bad/10 p-3 text-sm" role="alert">
      <p>{error.message}</p>
      <Flavor k="error" as="p" className="mt-1 text-xs" />
      {onRetry && (
        <button className="btn mt-2" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

export function EmptyState({ title, children }) {
  const voice = useVoice();
  const [seed] = useState(Math.random);
  const flourish = voice.pick("empty", seed);
  return (
    <div className="py-12 text-center">
      <p className="text-lg">{title}</p>
      {flourish && <p aria-hidden="true" className="voice-line mt-1 text-sm">{flourish}</p>}
      {children && <div className="mx-auto mt-2 max-w-md text-sm text-paper-muted">{children}</div>}
    </div>
  );
}

// `help` (issue #377) renders inline right after the title, inside the <h1>,
// so a HelpTip sits beside what it explains. Page actions stay on the right
// as `children`. `voice` (#511) names the page's themed subtitle ("page.<voice>"),
// shown under the title only in a theme that has one.
export function PageHeader({ title, help, voice, children }) {
  return (
    <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <h1 className="text-xl font-bold">{title}{help && <> {help}</>}</h1>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
      {voice && <Flavor k={`page.${voice}`} as="p" className="-mt-2 basis-full text-sm" />}
    </header>
  );
}
