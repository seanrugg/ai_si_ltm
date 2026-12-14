// Datasets (#242): the fleet's reference catalog. Admins add, upload, approve
// and retire; members read approved versions (logged, and sent to the LRS).
import { useState } from "react";
import HelpTip from "../components/HelpTip.jsx";
import { api } from "../api/client.js";
import { useApi } from "../api/useApi.js";
import { EmptyState, ErrorNote, Loading, PageHeader, StatusBadge } from "../components/ui.jsx";
import { DATASET_APPROVE, DATASET_LARGE, DATASET_SCOPE, INTEGRATION_ABOUT, INTEGRATION_CREDENTIAL, INTEGRATION_EMPTY, REFERENCE_REFRESH, REFERENCE_SOURCES, URL_SNAPSHOT } from "../lib/help.js";
import { CHUNKED_ABOVE, FILTERS, filterDatasets, formatBytes, hasPending, isEmptyIntegration, referenceStatus, refreshLabel, sortDatasets, totalSize, uploadFiles } from "../lib/datasets.js";
import { localTime } from "../lib/format.js";

function UploadResults({ results }) {
  if (!results?.length) return null;
  return (
    <ul className="mt-2 text-sm" aria-label="Upload results">
      {results.map((r) => (
        <li key={r.name} className={r.ok ? "text-ok" : "text-bad"}>
          {!r.ok ? `${r.name}: ${r.error}` : r.archive
            ? `Unpacked ${r.name}: ${r.archive.stored.length} stored, ${r.archive.skipped.length} skipped, `
              + `${r.archive.errors.length} errors`
            : `Stored ${r.key}`}
          {r.archive && (r.archive.skipped.length > 0 || r.archive.errors.length > 0) && (
            <ul className="ml-4 list-disc text-paper-muted">
              {r.archive.skipped.map((x) => <li key={`s-${x.key}`}>{x.key}: {x.reason}</li>)}
              {r.archive.errors.map((x) => <li key={`e-${x.key}`}>{x.key}: {x.error}</li>)}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}

function FilePicker({ id, datasetId, version, onDone }) {
  const [files, setFiles] = useState([]);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState(null);
  const [progress, setProgress] = useState(null);

  async function upload() {
    setBusy(true);
    setResults(await uploadFiles(api, datasetId, version, files,
      (name, sent, total) => setProgress({ name, pct: Math.floor((sent / total) * 100) })));
    setProgress(null);
    setBusy(false);
    setFiles([]);
    onDone?.();
  }

  return (
    <div className="mt-3">
      <label htmlFor={id} className="block text-sm text-paper-muted">Files for version {version}</label>
      <input id={id} type="file" multiple className="field"
             onChange={(e) => setFiles(Array.from(e.target.files || []))} />
      <p className="mt-1 text-xs text-warn">{DATASET_LARGE}</p>
      {files.some((f) => f.size > CHUNKED_ABOVE) && (
        <p className="mt-1 text-xs text-paper-muted">
          Files over 25 MB upload in 8 MB chunks and resume if the connection drops. They&apos;re stored whole
          and served as files, without extracted text.
        </p>
      )}
      <button type="button" className="btn btn-primary mt-2" disabled={busy || files.length === 0} onClick={upload}>
        {busy ? "Uploading…" : files.length ? `Upload ${files.length} file${files.length === 1 ? "" : "s"}` : "Upload"}
      </button>
      {progress && (
        <p className="mt-2 text-sm" role="status">
          {progress.name}: <progress max="100" value={progress.pct} aria-label={`Uploading ${progress.name}`} /> {progress.pct}%
        </p>
      )}
      <UploadResults results={results} />
    </div>
  );
}

export const INTEGRATION_KINDS = ["http", "s3", "huggingface", "ollama", "openai", "mcp"];
const MODEL_KINDS = ["ollama", "openai"];

export function ExternalItems({ datasetId, version, integrationKind, onDone }) {
  const empty = { key: "", locator: "", model: "" };
  const [row, setRow] = useState(empty);
  const [error, setError] = useState(null);
  const [added, setAdded] = useState(null);
  const needsModel = MODEL_KINDS.includes(integrationKind);
  const set = (k) => (e) => setRow((r) => ({ ...r, [k]: e.target.value }));
  const fid = `ext-${datasetId}-${version}`;

  async function add() {
    setError(null);
    const item = { key: row.key.trim(), locator: row.locator.trim() };
    if (row.model.trim()) item.model = row.model.trim();
    try {
      await api(`/admin/datasets/${encodeURIComponent(datasetId)}/versions/${version}/external`,
        { method: "POST", body: { items: [item] } });
      setAdded(item.key);
      setRow(empty);
      onDone?.();
    } catch (err) {
      setError(err);
    }
  }

  return (
    <form className="mt-3 flex flex-wrap items-end gap-2" aria-label={`Add an external item to version ${version}`}
          onSubmit={(e) => { e.preventDefault(); add(); }}>
      <div>
        <label htmlFor={`${fid}-key`} className="block text-sm text-paper-muted">Key</label>
        <input id={`${fid}-key`} className="field w-40" value={row.key} onChange={set("key")} required
               placeholder="demos/pick-place" />
      </div>
      <div>
        <label htmlFor={`${fid}-loc`} className="block text-sm text-paper-muted">Locator</label>
        <input id={`${fid}-loc`} className="field w-64" value={row.locator} onChange={set("locator")} required
               placeholder="URL, bucket/key, repo id" />
      </div>
      {needsModel && (
        <div>
          <label htmlFor={`${fid}-model`} className="block text-sm text-paper-muted">Model</label>
          <input id={`${fid}-model`} className="field w-40" value={row.model} onChange={set("model")} required
                 placeholder="qwen3:8b" />
        </div>
      )}
      <button type="submit" className="btn btn-primary"
              disabled={!row.key.trim() || !row.locator.trim() || (needsModel && !row.model.trim())}>Add item</button>
      {added && <span className="text-sm text-ok" role="status">Added {added}</span>}
      <ErrorNote error={error} />
    </form>
  );
}

export function SnapshotUrl({ datasetId, onDone }) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(null);
  const fid = `snap-${datasetId}`;

  async function snap() {
    setBusy(true);
    setError(null);
    try {
      const res = await api(`/admin/datasets/${encodeURIComponent(datasetId)}/snapshot`,
        { method: "POST", body: { url: url.trim() } });
      setDone(res);
      setUrl("");
      onDone?.();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="mt-3 flex flex-wrap items-end gap-2" aria-label="Snapshot URL"
          onSubmit={(e) => { e.preventDefault(); snap(); }}>
      <div>
        <span className="flex items-center gap-1">
          <label htmlFor={fid} className="block text-sm text-paper-muted">URL</label>
          <HelpTip id={`${fid}-help`} label="About URL snapshots">{URL_SNAPSHOT}</HelpTip>
        </span>
        <input id={fid} className="field w-80" type="url" value={url} onChange={(e) => setUrl(e.target.value)}
               placeholder="https://docs.example.org/guide" required />
      </div>
      <button type="submit" className="btn btn-primary" disabled={busy || !url.trim().startsWith("https://")}>
        {busy ? "Fetching…" : "Snapshot URL"}
      </button>
      {done && <span className="text-sm text-ok" role="status">Saved {done.item.key} as version {done.version}</span>}
      <ErrorNote error={error} />
    </form>
  );
}

function ReferenceSource({ source, onChanged }) {
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(null);
  const fid = `ref-file-${source.key}`;

  async function run(kind, file) {
    setBusy(kind);
    setError(null);
    setDone(null);
    try {
      const path = `/admin/reference-sources/${encodeURIComponent(source.key)}/${kind === "file" ? "import-file" : "import"}`;
      let body;
      if (file) {
        body = new FormData();
        body.append("file", file);
      }
      setDone(await api(path, { method: "POST", body }));
      onChanged?.();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(null);
    }
  }

  return (
    <li className="py-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-bold">{source.title}</span>
        <a className="text-sm text-paper-muted underline-offset-2 hover:underline" href={source.url}
           target="_blank" rel="noreferrer">{source.url}</a>
      </div>
      <p className="text-sm text-paper-muted">{source.description}</p>
      <p className="text-sm" role="status">{referenceStatus(source)}</p>
      <p className="flex items-center gap-1 text-xs text-paper-muted">
        Checks for new publications: {source.dataset_id ? refreshLabel(source.refresh_hours) : "after the first import"}
        <HelpTip id={`ref-refresh-${source.key}`} label="About automatic checks">{REFERENCE_REFRESH}</HelpTip>
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" className="btn btn-primary" disabled={!!busy} onClick={() => run("latest")}>
          {busy === "latest" ? "Importing…" : source.dataset_id ? "Check for a new publication" : "Import latest"}
        </button>
        <label htmlFor={fid} className="btn cursor-pointer focus-within:ring-2 focus-within:ring-led">
          {busy === "file" ? "Importing…" : "Import from a saved file"}
          <input id={fid} type="file" accept=".jsonld,.json,application/ld+json,application/json" className="sr-only"
                 disabled={!!busy}
                 onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) run("file", f); }} />
        </label>
      </div>
      {done && (
        <p className="mt-1 text-sm text-ok" role="status">
          {done.status === "unchanged"
            ? `Already have ${done.publicationVersion} (dataset v${done.version}); nothing to import.`
            : `Imported ${done.items} entries from ${done.publicationVersion} as v${done.version}. Approve it below so members can read it.`}
        </p>
      )}
      <ErrorNote error={error} />
    </li>
  );
}

export function ReferenceSources({ data, onChanged }) {
  const sources = data?.sources || [];
  if (!sources.length) return null;
  return (
    <section className="mb-6 rounded-md border border-ink-line bg-ink p-4" aria-labelledby="refsources-h">
      <h2 id="refsources-h" className="mb-1 text-lg font-bold">
        Reference sources <HelpTip id="refsources-about" label="About reference sources">{REFERENCE_SOURCES}</HelpTip>
      </h2>
      <ul aria-label="Reference sources">
        {sources.map((s) => <ReferenceSource key={s.key} source={s} onChanged={onChanged} />)}
      </ul>
    </section>
  );
}

export function Integrations({ data, onChanged }) {
  const integrations = data?.integrations || [];
  const [form, setForm] = useState({ name: "", kind: "huggingface", base_url: "", credential_env: "" });
  const [error, setError] = useState(null);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function create() {
    setError(null);
    try {
      await api("/admin/integrations", { method: "POST", body: {
        name: form.name.trim(), kind: form.kind, base_url: form.base_url.trim(),
        credential_env: form.credential_env.trim() || null,
      } });
      setForm((f) => ({ ...f, name: "", base_url: "", credential_env: "" }));
      onChanged?.();
    } catch (err) {
      setError(err);
    }
  }

  async function remove(name) {
    setError(null);
    try {
      await api(`/admin/integrations/${encodeURIComponent(name)}`, { method: "DELETE" });
      onChanged?.();
    } catch (err) {
      setError(err);
    }
  }

  return (
    <section className="mb-6 rounded-md border border-ink-line bg-ink p-4" aria-labelledby="integrations-h">
      <h2 id="integrations-h" className="mb-1 text-lg font-bold">
        Catalog integrations <HelpTip id="integrations-about" label="About integrations">{INTEGRATION_ABOUT}</HelpTip>
      </h2>
      {integrations.length > 0 && (
        <ul className="mb-3 text-sm" aria-label="Integrations">
          {integrations.map((i) => (
            <li key={i.id} className="flex flex-wrap items-center gap-2 py-1">
              <span className="font-bold">{i.name}</span>
              <span className="text-paper-muted">{i.kind} · {i.base_url}</span>
              {i.credential_env && <span className="font-mono text-xs">${i.credential_env}</span>}
              <button type="button" className="btn" onClick={() => remove(i.name)}>Delete</button>
            </li>
          ))}
        </ul>
      )}
      <form className="flex flex-wrap items-end gap-2" aria-label="Add integration"
            onSubmit={(e) => { e.preventDefault(); create(); }}>
        <div>
          <label htmlFor="int-name" className="block text-sm text-paper-muted">Name</label>
          <input id="int-name" className="field w-36" value={form.name} onChange={set("name")} required />
        </div>
        <div>
          <label htmlFor="int-kind" className="block text-sm text-paper-muted">Kind</label>
          <select id="int-kind" className="field" value={form.kind} onChange={set("kind")}>
            {INTEGRATION_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="int-url" className="block text-sm text-paper-muted">Base URL</label>
          <input id="int-url" className="field w-64" value={form.base_url} onChange={set("base_url")} required
                 placeholder="https://huggingface.co" />
        </div>
        <div>
          <span className="flex items-center gap-1">
            <label htmlFor="int-env" className="block text-sm text-paper-muted">Credential variable</label>
            <HelpTip id="int-env-help" label="About the credential variable">{INTEGRATION_CREDENTIAL}</HelpTip>
          </span>
          <input id="int-env" className="field w-36 font-mono" value={form.credential_env} onChange={set("credential_env")}
                 placeholder="HF_TOKEN" autoComplete="off" />
        </div>
        <button type="submit" className="btn btn-primary" disabled={!form.name.trim() || !form.base_url.trim()}>
          Add integration
        </button>
      </form>
      <ErrorNote error={error} />
    </section>
  );
}

export function AddDataset({ onCreated, integrations = [] }) {
  const [form, setForm] = useState({ name: "", description: "", licence: "", kind: "upload", integration: "" });
  const [created, setCreated] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const ds = await api("/admin/datasets", { method: "POST", body: {
        name: form.name.trim(), description: form.description.trim() || null,
        licence: form.licence.trim(), kind: form.kind,
        ...(form.kind === "integration" ? { integration: form.integration } : {}),
      } });
      setCreated(ds);
      onCreated?.();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  if (created) {
    return (
      <section className="mb-6 rounded-md border border-ink-line bg-ink p-4" aria-label="Upload files">
        <h2 className="text-lg font-bold">
          {created.kind === "url" ? "Snapshot into" : created.kind === "integration" ? "Add items to" : "Upload into"} {created.name}
        </h2>
        {created.kind === "url" ? (
          <SnapshotUrl datasetId={created.id} onDone={onCreated} />
        ) : created.kind === "integration" ? (
          <ExternalItems datasetId={created.id} version={1} onDone={onCreated}
                         integrationKind={integrations.find((i) => i.id === created.integration_id)?.kind} />
        ) : (
          <FilePicker id="new-dataset-files" datasetId={created.id} version={1} onDone={onCreated} />
        )}
        <button type="button" className="btn mt-3" onClick={() => setCreated(null)}>Done</button>
      </section>
    );
  }

  return (
    <section className="mb-6 rounded-md border border-ink-line bg-ink p-4" aria-labelledby="add-dataset-h">
      <h2 id="add-dataset-h" className="mb-3 text-lg font-bold">Add dataset</h2>
      <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); create(); }}
            aria-label="Add dataset">
        <div>
          <label htmlFor="ds-name" className="block text-sm text-paper-muted">Name</label>
          <input id="ds-name" className="field w-48" value={form.name} onChange={set("name")} required />
        </div>
        <div>
          <label htmlFor="ds-desc" className="block text-sm text-paper-muted">Description</label>
          <input id="ds-desc" className="field w-64" value={form.description} onChange={set("description")} />
        </div>
        <div>
          <label htmlFor="ds-licence" className="block text-sm text-paper-muted">Licence</label>
          <input id="ds-licence" className="field w-48" value={form.licence} onChange={set("licence")} required
                 placeholder="e.g. CC BY 4.0, Internal" />
        </div>
        <div>
          <label htmlFor="ds-kind" className="block text-sm text-paper-muted">Kind</label>
          <select id="ds-kind" className="field" value={form.kind} onChange={set("kind")}>
            <option value="upload">Upload</option>
            <option value="url">URL snapshot</option>
            <option value="integration" disabled={integrations.length === 0}>Integration</option>
          </select>
        </div>
        {form.kind === "integration" && (
          <div>
            <label htmlFor="ds-integration" className="block text-sm text-paper-muted">Integration</label>
            <select id="ds-integration" className="field" value={form.integration} onChange={set("integration")} required>
              <option value="">Choose…</option>
              {integrations.map((i) => <option key={i.id} value={i.name}>{i.name} ({i.kind})</option>)}
            </select>
          </div>
        )}
        <p className="w-full text-xs text-paper-muted">
          Scope: fleet <HelpTip id="ds-scope" label="About dataset scope">{DATASET_SCOPE}</HelpTip>
        </p>
        <button type="submit" className="btn btn-primary"
                disabled={busy || !form.name.trim() || !form.licence.trim()
                  || (form.kind === "integration" && !form.integration)}>Add dataset</button>
      </form>
      <ErrorNote error={error} />
    </section>
  );
}

function VersionItems({ datasetId, version }) {
  const { data, error, loading } = useApi(
    `/admin/datasets/${encodeURIComponent(datasetId)}/versions/${version}/items`);
  if (loading && !data) return <Loading what="Loading items" />;
  if (error) return <ErrorNote error={error} />;
  const items = data?.items || [];
  if (!items.length) return <p className="text-sm text-paper-muted">No items yet.</p>;
  return (
    <table className="mt-2 w-full text-sm">
      <thead><tr className="text-left text-paper-muted"><th>Key</th><th>Type</th><th>Size</th></tr></thead>
      <tbody>
        {items.map((it) => (
          <tr key={it.key}><td className="font-mono">{it.key}</td>
            <td>{it.tier === "external" ? `external: ${it.meta?.model ? `${it.meta.model} @ ` : ""}${it.meta?.locator}` : it.media_type}</td>
            <td>{formatBytes(it.size_bytes)}</td></tr>
        ))}
      </tbody>
    </table>
  );
}

export function DatasetDetail({ dataset, onChanged, integrations = [] }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [retiring, setRetiring] = useState(false);
  const [confirm, setConfirm] = useState("");
  const [shown, setShown] = useState(null);
  const id = encodeURIComponent(dataset.id);
  const retired = dataset.status === "retired";

  async function act(path) {
    setBusy(true);
    setError(null);
    try {
      await api(path, { method: "POST" });
      onChanged?.();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  const versions = [...(dataset.versions || [])].reverse();
  const pending = versions.find((v) => v.status === "pending");

  return (
    <div className="mt-3 border-t border-ink-line pt-3">
      {dataset.description && <p className="mb-2 text-sm">{dataset.description}</p>}
      <ul className="flex flex-col gap-3" aria-label={`Versions of ${dataset.name}`}>
        {versions.map((v) => (
          <li key={v.version}>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-bold">v{v.version}</span>
              <StatusBadge status={v.status} />
              <span>{v.item_count} items · {formatBytes(v.size_bytes)}</span>
              {v.approved_at && <span className="text-paper-muted">approved {localTime(v.approved_at)}</span>}
              <button type="button" className="btn" onClick={() => setShown(shown === v.version ? null : v.version)}>
                {shown === v.version ? "Hide items" : "Items"}
              </button>
              {v.status === "pending" && !retired && (
                <>
                  <button type="button" className="btn btn-primary" disabled={busy || v.item_count === 0}
                          onClick={() => act(`/admin/datasets/${id}/versions/${v.version}/approve`)}>
                    Approve version {v.version}
                  </button>
                  <HelpTip id={`ds-approve-${dataset.id}-${v.version}`} label="About approving">{DATASET_APPROVE}</HelpTip>
                </>
              )}
            </div>
            {shown === v.version && <VersionItems datasetId={dataset.id} version={v.version} />}
            {v.status === "pending" && !retired && dataset.kind !== "url" && (dataset.kind === "integration" ? (
              <ExternalItems datasetId={dataset.id} version={v.version} onDone={onChanged}
                             integrationKind={integrations.find((i) => i.id === dataset.integration_id)?.kind} />
            ) : (
              <FilePicker id={`ds-files-${dataset.id}-${v.version}`} datasetId={dataset.id} version={v.version}
                          onDone={onChanged} />
            ))}
          </li>
        ))}
      </ul>
      {!retired && dataset.kind === "url" && !(pending && pending.item_count > 0) && (
        <SnapshotUrl datasetId={dataset.id} onDone={onChanged} />
      )}
      {!retired && (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          {!pending && dataset.kind !== "url" && (
            <button type="button" className="btn" disabled={busy}
                    onClick={() => act(`/admin/datasets/${id}/versions`)}>New version</button>
          )}
          {!retiring ? (
            <button type="button" className="btn" disabled={busy} onClick={() => setRetiring(true)}>Retire</button>
          ) : (
            <div className="flex flex-wrap items-end gap-2" role="group" aria-label="Confirm retire">
              <p className="w-full text-sm text-warn">
                Members can no longer read a retired dataset. Its read log and the lessons that cite it are kept.
              </p>
              <div>
                <label htmlFor={`retire-${dataset.id}`} className="block text-sm text-paper-muted">
                  Confirm by typing {dataset.name}
                </label>
                <input id={`retire-${dataset.id}`} className="field" value={confirm}
                       onChange={(e) => setConfirm(e.target.value)} />
              </div>
              <button type="button" className="btn btn-danger" disabled={busy || confirm !== dataset.name}
                      onClick={() => act(`/admin/datasets/${id}/retire`)}>Retire {dataset.name}</button>
              <button type="button" className="btn" onClick={() => { setRetiring(false); setConfirm(""); }}>Cancel</button>
            </div>
          )}
        </div>
      )}
      <ErrorNote error={error} />
    </div>
  );
}

export default function Datasets() {
  const { data, error, loading, reload } = useApi("/admin/datasets");
  const ints = useApi("/admin/integrations");
  const refs = useApi("/admin/reference-sources");
  const integrations = ints.data?.integrations || [];
  const [filter, setFilter] = useState("all");
  const [open, setOpen] = useState(null);

  if (loading && !data) return <Loading what="Loading datasets" />;
  if (error) return <ErrorNote error={error} onRetry={reload} />;
  const all = sortDatasets(data?.datasets || []);
  const list = filterDatasets(all, filter);

  return (
    <>
      <PageHeader title="Datasets" voice="datasets">
        <div role="group" aria-label="Filter datasets" className="flex gap-1">
          {FILTERS.map((f) => (
            <button key={f} type="button" className={`btn ${filter === f ? "btn-primary" : ""}`}
                    aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {f[0].toUpperCase() + f.slice(1)}
            </button>
          ))}
        </div>
      </PageHeader>
      <p className="mb-4 text-sm text-paper-muted">
        Reference material for the whole fleet. Members read approved versions; every read is logged and sent
        to the LRS. FLTMS doesn&apos;t train on it.
      </p>
      <ReferenceSources data={refs.data} onChanged={() => { refs.reload(); reload(); }} />
      <Integrations data={ints.data} onChanged={() => { ints.reload(); reload(); }} />
      <AddDataset onCreated={reload} integrations={integrations} />
      {list.length === 0 ? (
        <EmptyState title={all.length ? "No datasets match this filter" : "No datasets yet"}>
          Add a dataset, upload its files, then approve the version so members can read it.
        </EmptyState>
      ) : (
        <ul className="panel" aria-label="Datasets">
          {list.map((ds) => (
            <li key={ds.id} className="border-b border-ink-line p-3 last:border-b-0">
              <div className="flex flex-wrap items-center gap-3">
                <button type="button" className="font-bold underline-offset-2 hover:underline"
                        aria-expanded={open === ds.id} onClick={() => setOpen(open === ds.id ? null : ds.id)}>
                  {ds.name}
                </button>
                <StatusBadge status={ds.status === "retired" ? "retired" : hasPending(ds) ? "pending" : "approved"} />
                <span className="text-sm">
                  {ds.current_version != null ? `v${ds.current_version}` : "no approved version"}
                </span>
                <span className="text-sm text-paper-muted">
                  {(ds.versions || []).find((v) => v.version === ds.current_version)?.item_count ?? 0} items ·{" "}
                  {formatBytes(totalSize(ds))} · {ds.licence}
                </span>
                {isEmptyIntegration(ds) && (
                  <span className="flex items-center gap-1 text-sm text-warn">
                    No items yet
                    <HelpTip id={`empty-int-${ds.id}`} label="Why this dataset is empty">{INTEGRATION_EMPTY}</HelpTip>
                  </span>
                )}
              </div>
              {open === ds.id && <DatasetDetail dataset={ds} onChanged={reload} integrations={integrations} />}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
