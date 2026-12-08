import { useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";

export function FigureDialog({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [file, setFile] = useState<File>();
  const [alt, setAlt] = useState("");
  const [caption, setCaption] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => { dialog.current?.showModal(); }, []);

  async function insert() {
    if (!file || busy) return;
    setError("");
    setBusy(true);
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error("Choose a PNG or JPEG under 10 MiB.");
      const response = await fetch("/api/figures", { method: "POST", headers: { "Content-Type": file.type }, body: file });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not upload the figure.");
      if (!editor.chain().focus().insertContent({
        type: "figure",
        attrs: { id: crypto.randomUUID(), data: { asset: result.asset, alt: alt.trim(), caption: caption.trim() } },
      }).run()) throw new Error("Place the cursor in the manuscript and try again.");
      dialog.current?.close();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not insert the figure.");
    } finally {
      setBusy(false);
    }
  }

  return <dialog ref={dialog} className="figure-dialog" aria-labelledby="figure-dialog-title" onClose={onClose}>
    <h2 id="figure-dialog-title">Insert figure</h2>
    <label>PNG or JPEG<input type="file" accept="image/png,image/jpeg,.png,.jpg,.jpeg" onChange={(event) => setFile(event.target.files?.[0])} /></label>
    <label>Alt text<input value={alt} onChange={(event) => setAlt(event.target.value)} placeholder="Describe the image for readers who cannot see it" /></label>
    <label>Caption<input value={caption} onChange={(event) => setCaption(event.target.value)} /></label>
    {error && <p role="alert" className="workspace-error">{error}</p>}
    <div className="dialog-actions">
      <button type="button" onClick={() => dialog.current?.close()} disabled={busy}>Cancel</button>
      <button type="button" onClick={() => void insert()} disabled={!file || busy}>{busy ? "Uploading…" : "Insert figure"}</button>
    </div>
  </dialog>;
}
