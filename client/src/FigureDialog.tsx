import { useEffect, useRef, useState } from "react";
import type { Editor } from "@tiptap/react";

export function FigureDialog({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const selected = editor.isActive("figure") ? editor.getAttributes("figure") : null;
  const original = selected?.data as { asset: string; alt: string; caption: string; width?: number } | undefined;
  const [file, setFile] = useState<File>();
  const [alt, setAlt] = useState(original?.alt ?? "");
  const [caption, setCaption] = useState(original?.caption ?? "");
  const [width, setWidth] = useState(original?.width ?? 100);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [inventory, setInventory] = useState<{ missing: string[]; unused: string[] }>();

  useEffect(() => {
    dialog.current?.showModal();
    fetch("/api/figures?inventory=1").then((response) => response.json()).then(setInventory).catch(() => {});
  }, []);

  async function insert() {
    if ((!file && !original) || busy) return;
    setError("");
    setBusy(true);
    try {
      let asset = original?.asset;
      if (file) {
        if (file.size > 10 * 1024 * 1024) throw new Error("Choose a PNG or JPEG under 10 MiB.");
        const response = await fetch("/api/figures", { method: "POST", headers: { "Content-Type": file.type }, body: file });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error ?? "Could not upload the figure.");
        asset = result.asset;
      }
      const data = { asset, alt: alt.trim(), caption: caption.trim(), ...(width < 100 && { width }) };
      const applied = original ? editor.chain().focus().updateAttributes("figure", { data }).run()
        : editor.chain().focus().insertContent({ type: "figure", attrs: { id: crypto.randomUUID(), data } }).run();
      if (!applied) throw new Error("Place the cursor in the manuscript and try again.");
      dialog.current?.close();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not insert the figure.");
    } finally {
      setBusy(false);
    }
  }

  return <dialog ref={dialog} className="figure-dialog" aria-labelledby="figure-dialog-title" onClose={onClose}>
    <h2 id="figure-dialog-title">{original ? "Edit figure" : "Insert figure"}</h2>
    <label>PNG or JPEG<input type="file" accept="image/png,image/jpeg,.png,.jpg,.jpeg" onChange={(event) => setFile(event.target.files?.[0])} /></label>
    <label>Alt text<input value={alt} onChange={(event) => setAlt(event.target.value)} placeholder="Describe the image for readers who cannot see it" /></label>
    <label>Caption<input value={caption} onChange={(event) => setCaption(event.target.value)} /></label>
    <label>Width<select value={width} onChange={(event) => setWidth(Number(event.target.value))}>
      {[100, 75, 50, 25].map((value) => <option key={value} value={value}>{value === 100 ? "Full width" : `${value}% of the text width`}</option>)}
      {![100, 75, 50, 25].includes(width) && <option value={width}>{width}% of the text width</option>}
    </select></label>
    {inventory && (inventory.missing.length > 0 || inventory.unused.length > 0) && <aside className="figure-inventory">
      <h3>Saved manuscript assets</h3>
      {inventory.missing.length > 0 && <p role="alert">Missing: {inventory.missing.join(", ")}</p>}
      {inventory.unused.length > 0 && <p>Unused files: {inventory.unused.join(", ")}</p>}
      <small>Files are checked against the last saved manuscript. SciDoc does not remove unused files automatically.</small>
    </aside>}
    {error && <p role="alert" className="workspace-error">{error}</p>}
    <div className="dialog-actions">
      <button type="button" onClick={() => dialog.current?.close()} disabled={busy}>Cancel</button>
      <button type="button" onClick={() => void insert()} disabled={(!file && !original) || busy}>
        {busy ? "Saving…" : original ? "Save figure" : "Insert figure"}
      </button>
    </div>
  </dialog>;
}
