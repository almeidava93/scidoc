import { PanelClose } from "./shell/SidePanel.tsx";
import { useEffect, useRef, useState } from "react";
import type { VersionEntry } from "../../server/versions.ts";
import { CompareView, currentManuscript } from "./Compare.tsx";

async function readResponse<T>(response: Response): Promise<T> {
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error ?? "Restart SciDoc to enable version history.");
  return payload;
}

export function Versions({ etag, canSave, onClose }: { etag: string; canSave: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [versions, setVersions] = useState<VersionEntry[]>([]);
  const [comparing, setComparing] = useState<{ base: string; head: string }>();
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
      const result = await readResponse<{ versions: VersionEntry[] }>(await fetch("/api/versions"));
      setVersions(result.versions);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save the version.");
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

  return (<>
    <dialog ref={dialog} className="side-panel version-dialog" aria-labelledby="versions-title" onClose={onClose} onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); event.currentTarget.close(); } }}>
      <header className="dialog-header">
        <h2 id="versions-title" className="visually-hidden">Version history</h2>
        <PanelClose onClose={() => dialog.current?.close()} />
      </header>
      <form onSubmit={(event) => { event.preventDefault(); void createVersion(); }}>
        <label>Version name<input value={name} maxLength={100} disabled={!canSave || busy}
          onChange={(event) => setName(event.target.value)} /></label>
        <button type="submit" className="secondary-button" disabled={!canSave || busy || !name.trim()}>Create version</button>
      </form>
      {!canSave && <p>Save the manuscript before creating a version.</p>}
      {error && <p role="alert" className="workspace-error">{error}</p>}
      {!busy && versions.length === 0 && <p>No versions yet.</p>}
      {versions.length > 0 && <ul className="version-list">
        {versions.map((version) => <li key={version.id}>
          <span><strong>{version.name}</strong><br /><time dateTime={version.date}>{new Date(version.date).toLocaleString()}</time></span>
          <div className="version-actions">
            <button type="button" disabled={busy} onClick={() => setComparing({ base: version.id, head: currentManuscript })}
              aria-label={`Compare ${version.name}`} title="Compare this version with the current manuscript">Compare</button>
            <button type="button" disabled={busy || !canSave} onClick={() => void restore(version.id)}
              aria-label={`Restore ${version.name}`}>Restore</button>
          </div>
        </li>)}
      </ul>}
      {versions.length > 1 && <button type="button" disabled={busy} className="secondary-button compare-two"
        onClick={() => setComparing({ base: versions[1].id, head: versions[0].id })}>Compare two versions…</button>}
      {busy && <p aria-live="polite">Working…</p>}
    </dialog>
    {comparing && <CompareView versions={versions} initialBase={comparing.base} initialHead={comparing.head}
      unsaved={!canSave} onClose={() => setComparing(undefined)} />}
  </>);
}
