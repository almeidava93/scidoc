import type { Editor } from "@tiptap/react";
import { type FormEvent, useEffect, useRef, useState } from "react";

export function safeHref(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const candidate = /^[a-z][a-z0-9+.-]*:/iu.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const url = new URL(candidate);
    return ["http:", "https:", "mailto:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

export function LinkDialog({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const existing = editor.getAttributes("link").href as string | undefined;
  const [href, setHref] = useState(existing ?? "");
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const empty = editor.state.selection.empty && !existing;

  useEffect(() => { dialog.current?.showModal(); }, []);

  function submit(event: FormEvent) {
    event.preventDefault();
    const url = safeHref(href);
    if (!url) {
      setError("Enter a web address that starts with http://, https://, or mailto:.");
      return;
    }
    const chain = editor.chain().focus();
    if (empty) chain.insertContent({ type: "text", text: text.trim() || url, marks: [{ type: "link", attrs: { href: url } }] }).run();
    else chain.extendMarkRange("link").setLink({ href: url }).run();
    dialog.current?.close();
  }

  return (
    <dialog ref={dialog} className="small-dialog" aria-labelledby="link-dialog-title" onClose={() => { onClose(); editor.commands.focus(); }}>
      <form onSubmit={submit}>
        <h2 id="link-dialog-title">{existing ? "Edit link" : "Insert link"}</h2>
        {empty && <label>Text to display<input value={text} onChange={(event) => setText(event.target.value)} /></label>}
        <label>Web address<input type="text" inputMode="url" autoComplete="url" value={href} required
          placeholder="https://example.org" onChange={(event) => { setHref(event.target.value); setError(""); }} /></label>
        {error && <p role="alert" className="field-error">{error}</p>}
        <div className="dialog-actions">
          {existing && <button type="button" onClick={() => {
            editor.chain().focus().extendMarkRange("link").unsetLink().run();
            dialog.current?.close();
          }}>Remove link</button>}
          <button type="button" onClick={() => dialog.current?.close()}>Cancel</button>
          <button type="submit" className="primary-button">Apply</button>
        </div>
      </form>
    </dialog>
  );
}
