import { useEffect, useRef, useState } from "react";
import type { ProjectEntry } from "../../../server/project.ts";

/** Switches the workspace to another manuscript on this computer, then reloads to open it. */
export async function switchProject(query: "new=1" | `switch=${string}`) {
  const response = await fetch(`/api/project?${query}`, { method: "POST" });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error ?? "Could not open the manuscript.");
  window.location.reload();
}

/** File → Open recent: the manuscripts opened or created on this computer, most recently saved first. */
export function RecentProjects({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [projects, setProjects] = useState<ProjectEntry[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    dialog.current?.showModal();
    fetch("/api/project?list=1").then((response) => response.json())
      .then(({ projects }: { projects: ProjectEntry[] }) => setProjects(projects))
      .catch(() => setError("Restart SciDoc to list recent manuscripts."));
  }, []);

  async function open(id: string) {
    setBusy(true);
    setError("");
    try { await switchProject(`switch=${id}`); } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not open the manuscript.");
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialog} className="small-dialog recent-dialog" aria-labelledby="recent-title" onClose={onClose}>
      <header className="dialog-header">
        <h2 id="recent-title">Open recent</h2>
        <button type="button" onClick={() => dialog.current?.close()}>Close</button>
      </header>
      {error && <p role="alert" className="notice error">{error}</p>}
      {projects === null && !error && <p role="status">Loading…</p>}
      {projects && <ul className="recent-list">
        {projects.map((project) => (
          <li key={project.id}>
            <button type="button" disabled={busy || project.active} onClick={() => void open(project.id)}
              aria-label={`${project.title}${project.active ? " (open now)" : ""}`}>
              <span className="recent-title">{project.title}</span>
              <span className="recent-meta">
                {project.active ? "Open now" : `Saved ${new Date(project.modified).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`}
              </span>
            </button>
          </li>
        ))}
      </ul>}
    </dialog>
  );
}
