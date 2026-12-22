import { PanelClose } from "./shell/SidePanel.tsx";
import { useEffect, useRef, useState } from "react";
import { citationStyleSchema } from "../../shared/manuscript.ts";
import type { ProfileSet } from "../../server/workspace-files.ts";
import type { DocumentStyle } from "../../shared/document-style.ts";
import { StyleFields } from "./StyleFields.tsx";

type FileField = "wordReference" | "latexTemplate" | "cslFile";
const files: { field: FileField; label: string; accept: string }[] = [
  { field: "wordReference", label: "Word reference", accept: ".docx" },
  { field: "latexTemplate", label: "LaTeX template", accept: ".tex,.latex" },
  { field: "cslFile", label: "CSL style", accept: ".csl" },
];

export function Profiles({ onClose, onStyle }: {
  onClose: () => void;
  /** Shows a style in the editor while it is being chosen. */
  onStyle: (style: DocumentStyle | undefined) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [set, setSet] = useState<ProfileSet>();
  const [etag, setEtag] = useState("");
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selected = set?.profiles.find((profile) => profile.id === set.selected);

  useEffect(() => {
    dialog.current?.show();
    fetch("/api/profiles").then(async (response) => {
      if (!response.ok) throw new Error("Could not load journal profiles.");
      setEtag(response.headers.get("ETag") ?? "");
      setSet(await response.json());
    }).catch((reason) => setError(reason.message));
  }, []);

  const loaded = Boolean(set);
  const style = selected?.settings.style;
  useEffect(() => { if (loaded) onStyle(style); }, [loaded, style, onStyle]);

  function create() {
    if (!set || !newName.trim()) return;
    const id = crypto.randomUUID();
    setSet({ selected: id, profiles: [...set.profiles, { id, name: newName.trim(), settings: {} }] });
    setNewName("");
  }

  async function upload(field: FileField, file?: File) {
    if (!file || !selected || busy) return;
    setBusy(true);
    setError("");
    try {
      const query = new URLSearchParams({ field, name: file.name });
      const response = await fetch(`/api/profiles/file?${query}`, { method: "POST", body: file });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not upload the profile file.");
      const id = selected.id;
      setSet((current) => current && ({ ...current, profiles: current.profiles.map((profile) => profile.id === id
        ? { ...profile, settings: { ...profile.settings, [field]: result.path } } : profile) }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not upload the profile file.");
    } finally { setBusy(false); }
  }

  async function save() {
    if (!set || busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/profiles", { method: "PUT", headers: { "Content-Type": "application/json", "If-Match": etag }, body: JSON.stringify(set) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not save journal profiles.");
      setSet(result);
      setEtag(response.headers.get("ETag") ?? "");
      dialog.current?.close();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save journal profiles.");
    } finally { setBusy(false); }
  }

  return <dialog ref={dialog} className="side-panel profiles-panel" aria-labelledby="profiles-title" onClose={onClose} onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); event.currentTarget.close(); } }}>
    <header className="dialog-header">
      <h2 id="profiles-title" className="visually-hidden">Journal profiles</h2>
      <PanelClose onClose={() => dialog.current?.close()} />
    </header>
    {set && selected && <>
      <label>Export profile<select value={set.selected} onChange={(event) => setSet({ ...set, selected: event.target.value })}>
        {set.profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.name}</option>)}
      </select></label>
      <label>Profile name<input value={selected.name} onChange={(event) => setSet({ ...set, profiles: set.profiles.map((profile) =>
        profile.id === selected.id ? { ...profile, name: event.target.value } : profile) })} /></label>
      <StyleFields style={style} onChange={(next) => setSet({ ...set, profiles: set.profiles.map((profile) =>
        profile.id === selected.id ? { ...profile, settings: { ...profile.settings, style: next } } : profile) })}
        wordTemplate={Boolean(selected.settings.wordReference)} latexTemplate={Boolean(selected.settings.latexTemplate)} />
      <label>Export citation style<select value={selected.settings.citationStyle ?? ""} onChange={(event) => setSet({ ...set, profiles: set.profiles.map((profile) =>
        profile.id === selected.id ? { ...profile, settings: { ...profile.settings,
          citationStyle: event.target.value ? citationStyleSchema.parse(event.target.value) : undefined } } : profile) })}>
        <option value="">Use manuscript style</option>
        {citationStyleSchema.options.map((style) => <option key={style} value={style}>{style}</option>)}
      </select></label>
      <label>LaTeX citations<select value={selected.settings.latexCitations ?? "biblatex"} onChange={(event) => setSet({ ...set,
        profiles: set.profiles.map((profile) => profile.id === selected.id ? { ...profile, settings: { ...profile.settings,
          latexCitations: event.target.value === "natbib" ? "natbib" : undefined } } : profile) })}>
        <option value="biblatex">BibLaTeX and Biber</option>
        <option value="natbib">natbib and BibTeX</option>
      </select></label>
      <label>LaTeX bibliography style<input placeholder="Matches the citation style" pattern="[A-Za-z0-9_\-]{1,60}"
        value={selected.settings.latexBibliographyStyle ?? ""} onChange={(event) => setSet({ ...set, profiles: set.profiles.map((profile) =>
          profile.id === selected.id ? { ...profile, settings: { ...profile.settings,
            latexBibliographyStyle: event.target.value.trim() || undefined } } : profile) })} /></label>
      {files.map(({ field, label, accept }) => <label key={field}>{label}
        <input type="file" accept={accept} disabled={busy} onChange={(event) => void upload(field, event.target.files?.[0])} />
        {selected.settings[field] && <small>Selected: {selected.settings[field]} <button type="button" onClick={() => setSet({ ...set,
          profiles: set.profiles.map((profile) => profile.id === selected.id ? { ...profile,
            settings: { ...profile.settings, [field]: undefined } } : profile) })}>Clear {label}</button></small>}
      </label>)}
      <label>New profile name<input value={newName} onChange={(event) => setNewName(event.target.value)} /></label>
      <button type="button" onClick={create} disabled={!newName.trim() || set.profiles.length >= 20}>Create profile</button>
    </>}
    {error && <p role="alert" className="workspace-error">{error}</p>}
    <div className="dialog-actions">
      <button type="button" onClick={() => dialog.current?.close()} disabled={busy}>Cancel</button>
      <button type="button" onClick={() => void save()} disabled={!set || busy}>{busy ? "Saving…" : "Save profiles"}</button>
    </div>
  </dialog>;
}
