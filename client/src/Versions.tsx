import { useEffect, useRef, useState } from "react";
import type { VersionComparison, VersionEntry } from "../../server/versions.ts";

async function readResponse<T>(response: Response): Promise<T> {
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error ?? "Restart SciDoc to enable version history.");
  return payload;
}

export function Versions({ etag, canSave, onClose }: { etag: string; canSave: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [versions, setVersions] = useState<VersionEntry[]>([]);
  const [comparison, setComparison] = useState<VersionComparison>();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    dialog.current?.show();
    const controller = new AbortController();
    fetch("/api/versions", { signal: controller.signal })
      .then(readResponse<{ versions: VersionEntry[] }>)
      .then(({ versions }) => setVersions(versions))
      .catch((error: Error) => { if (!controller.signal.aborted) setError(error.message); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, []);

  async function createVersion() {
    if (busy || !canSave || !name.trim()) return;
    setBusy(true);
    setError("");
    try {
      const query = new URLSearchParams({ name });
      await readResponse(await fetch(`/api/versions?${query}`, { method: "POST", headers: { "If-Match": etag } }));
      setName("");
      setComparison(undefined);
      const result = await readResponse<{ versions: VersionEntry[] }>(await fetch("/api/versions"));
      setVersions(result.versions);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save the version.");
    } finally {
      setBusy(false);
    }
  }

  async function compare(id: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    setComparison(undefined);
    try {
      const query = new URLSearchParams({ compare: id });
      setComparison(await readResponse(await fetch(`/api/versions?${query}`)));
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not compare the version.");
    } finally {
      setBusy(false);
    }
  }
  async function restore(id: string) {
    if (busy || !canSave) return;
    setBusy(true);
    setError("");
    try {
      const query = new URLSearchParams({ restore: id });
      await readResponse(await fetch(`/api/versions?${query}`, { method: "POST", headers: { "If-Match": etag } }));
      window.location.reload();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not restore the version.");
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialog} className="side-panel version-dialog" aria-labelledby="versions-title" onClose={onClose} onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); event.currentTarget.close(); } }}>
      <header>
        <h2 id="versions-title">Version history</h2>
        <button type="button" onClick={() => dialog.current?.close()}>Close</button>
      </header>
      <form onSubmit={(event) => { event.preventDefault(); void createVersion(); }}>
        <label>Version name<input value={name} maxLength={100} disabled={!canSave || busy}
          onChange={(event) => setName(event.target.value)} /></label>
        <button type="submit" disabled={!canSave || busy || !name.trim()}>Create version</button>
      </form>
      {!canSave && <p>Save the manuscript before creating a version.</p>}
      {error && <p role="alert" className="workspace-error">{error}</p>}
      {!busy && versions.length === 0 && <p>No versions yet.</p>}
      {versions.length > 0 && <ul className="version-list">
        {versions.map((version) => <li key={version.id}>
          <span><strong>{version.name}</strong><br /><time dateTime={version.date}>{new Date(version.date).toLocaleString()}</time></span>
          <button type="button" disabled={busy} onClick={() => void compare(version.id)}
            aria-label={`Compare ${version.name}`}>Compare</button>
          <button type="button" disabled={busy || !canSave} onClick={() => void restore(version.id)}
            aria-label={`Restore ${version.name}`}>Restore</button>
        </li>)}
      </ul>}
      {busy && <p aria-live="polite">Working…</p>}
      {comparison && <section aria-label="Version comparison">
        <h3>{comparison.version.name} compared with the saved manuscript</h3>
        {comparison.metadataChanged && <p>Title, authors, or abstract changed.</p>}
        {comparison.referencesChanged && <p>Reference library changed.</p>}
        {comparison.citationStyleChanged && <p>Citation style changed.</p>}
        {comparison.changes.length === 0 && <p>No section changes.</p>}
        {comparison.changes.map(({ id, change, before, after }) => <article key={id}>
          <h4>{after?.title ?? before?.title} · {change}</h4>
          <div className="version-comparison">
            {([["Version", before], ["Saved manuscript", after]] as const).map(([label, section]) =>
              <div key={label}>
                <h5>{label}</h5>
                {section ? <>
                  <strong>{[section.number, section.title].filter(Boolean).join(" ")}</strong>
                  {section.text && <p>{section.text}</p>}
                </> : <p>Section absent</p>}
              </div>
            )}
          </div>
        </article>)}
      </section>}
    </dialog>
  );
}
