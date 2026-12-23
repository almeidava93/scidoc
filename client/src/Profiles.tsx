import { useCallback, useEffect, useRef, useState } from "react";
import type { ProfileSet } from "../../server/workspace-files.ts";
import type { DocumentStyle } from "../../shared/document-style.ts";
import { citationStyleSchema } from "../../shared/manuscript.ts";
import { defaultProfile, maxProfiles } from "../../shared/profile.ts";
import { LatexStyleFields } from "./LatexStyleFields.tsx";
import { StyleFields } from "./StyleFields.tsx";

type Profile = ProfileSet["profiles"][number];
type FileField = "wordReference" | "latexTemplate" | "cslFile";
const files: { field: FileField; label: string; accept: string }[] = [
  { field: "wordReference", label: "Word reference", accept: ".docx" },
  { field: "latexTemplate", label: "LaTeX template", accept: ".tex,.latex" },
  { field: "cslFile", label: "CSL style", accept: ".csl" },
];

const sameName = (one: string, other: string) => one.trim().toLowerCase() === other.trim().toLowerCase();

/** The name, or the name with the first free number after it. */
function freeName(name: string, taken: Profile[]) {
  let free = name;
  for (let next = 2; taken.some((profile) => sameName(profile.name, free)); next++) free = `${name} ${next}`;
  return free;
}

/** The manuscript's styles: a list to choose from, create, and delete, and a form that edits one of them. */
export function Profiles({ onClose, onStyle, onSaved }: {
  onClose: () => void;
  /** Shows a style in the editor while it is being chosen. */
  onStyle: (style: DocumentStyle | undefined) => void;
  /** Takes the styles once they are stored. */
  onSaved: (saved: { set: ProfileSet; etag: string }) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const importInput = useRef<HTMLInputElement>(null);
  const [set, setSet] = useState<ProfileSet>();
  const [etag, setEtag] = useState("");
  /** The style in the form. Nothing in it is stored until it is saved. */
  const [draft, setDraft] = useState<{ profile: Profile; isNew: boolean; imported?: File[] }>();
  const [deleting, setDeleting] = useState("");
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");

  useEffect(() => {
    dialog.current?.show();
    fetch("/api/profiles").then(async (response) => {
      if (!response.ok) throw new Error("Could not load the styles.");
      setEtag(response.headers.get("ETag") ?? "");
      setSet(await response.json());
    }).catch((reason) => setError(reason.message));
  }, []);

  const shown = draft?.profile ?? set?.profiles.find((profile) => profile.id === set.selected);
  const style = shown?.settings.style;
  const loaded = Boolean(set);
  useEffect(() => { if (loaded) onStyle(style); }, [loaded, style, onStyle]);

  // Each screen starts at its top, with its heading read out.
  const screen = draft?.profile.id ?? "";
  const previous = useRef(screen);
  useEffect(() => {
    if (previous.current === screen) return;
    previous.current = screen;
    dialog.current?.scrollTo(0, 0);
    title.current?.focus();
  }, [screen]);

  /** Stores the styles, and says what was done. */
  async function store(next: ProfileSet, done: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    setStatus("");
    try {
      const response = await fetch("/api/profiles", { method: "PUT", headers: { "Content-Type": "application/json", "If-Match": etag }, body: JSON.stringify(next) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not save the style.");
      const saved = { set: result as ProfileSet, etag: response.headers.get("ETag") ?? "" };
      setSet(saved.set);
      setEtag(saved.etag);
      onSaved(saved);
      setDraft(undefined);
      setDeleting("");
      setStatus(done);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save the style.");
    } finally { setBusy(false); }
  }

  function edit(next: typeof draft) {
    setError("");
    setStatus("");
    setDeleting("");
    setChecking(false);
    setDraft(next);
  }

  /** A new style starts as a copy of the default one, which has no settings of its own. */
  function create(imported?: File[]) {
    if (!set) return;
    edit({ isNew: true, imported, profile: { id: crypto.randomUUID(), name: freeName(imported ? "Journal style" : "New style", set.profiles), settings: {} } });
  }

  /** Changes the style in the form. An answer that comes late, for one no longer there, is dropped. */
  const change = useCallback((id: string, part: Partial<Profile["settings"]>, name?: string) => setDraft((now) => now?.profile.id === id
    ? { ...now, profile: { ...now.profile, name: name ?? now.profile.name, settings: { ...now.profile.settings, ...part } } } : now), []);

  async function upload(field: FileField, file?: File) {
    if (!file || !draft || busy) return;
    setBusy(true);
    setError("");
    try {
      const query = new URLSearchParams({ field, name: file.name });
      const response = await fetch(`/api/profiles/file?${query}`, { method: "POST", body: file });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Could not upload the file.");
      change(draft.profile.id, { [field]: result.path });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not upload the file.");
    } finally { setBusy(false); }
  }

  function list({ selected, profiles }: ProfileSet) {
    const full = profiles.length >= maxProfiles;
    return <>
      <h2 id="profiles-title" ref={title} tabIndex={-1}>Styles</h2>
      <p className="style-intro">A style sets how this manuscript looks in the editor and in exports.</p>
      <fieldset className="style-list">
        <legend>Style in use</legend>
        {profiles.map((profile) => {
          const { id, name, settings } = profile;
          const builtIn = id === defaultProfile.id;
          return <div key={id} className="style-row">
            <label><input type="radio" name="style-in-use" checked={id === selected} disabled={busy} onChange={() => void store({ profiles, selected: id }, `Now using “${name}”.`)} />
              <span>{name}{(builtIn || settings.latexStyle) && <small>{builtIn ? "Built in, can’t be changed" : "Uses a journal’s own files"}</small>}</span></label>
            {!builtIn && deleting !== id && <span className="style-row-actions">
              <button type="button" aria-label={`Edit ${name}`} disabled={busy} onClick={() => edit({ profile, isNew: false })}>Edit</button>
              <button type="button" aria-label={`Delete ${name}`} disabled={busy} onClick={() => { setError(""); setStatus(""); setDeleting(id); }}>Delete</button>
            </span>}
            {deleting === id && <div className="style-delete" role="alert">
              <p>Delete “{name}”? This can’t be undone.{id === selected && ` The manuscript will use ${defaultProfile.name}.`}</p>
              <button type="button" className="danger-button" disabled={busy} onClick={() => void store({ selected: id === selected ? defaultProfile.id : selected,
                profiles: profiles.filter((each) => each.id !== id) }, `Deleted “${name}”.`)}>Delete style</button>
              <button type="button" disabled={busy} onClick={() => setDeleting("")}>Keep it</button>
            </div>}
          </div>;
        })}
      </fieldset>
      <div className="style-create">
        <button type="button" disabled={busy || full} onClick={() => create()}>New style</button>
        <button type="button" disabled={busy || full} onClick={() => importInput.current?.click()}>Import journal style…</button>
        <input ref={importInput} type="file" hidden multiple aria-label="Journal style files" accept=".zip,.sty,.cls,.bst" onChange={(event) => {
          const chosen = [...event.target.files ?? []];
          event.target.value = "";
          if (chosen.length) create(chosen);
        }} />
      </div>
      <p className="style-intro">{full ? `A manuscript can have ${maxProfiles} styles. Delete one to add another.`
        : "A new style starts as a copy of the default. To import, choose the ZIP or the .sty, .cls, and .bst files a journal or conference gives authors."}</p>
      <p role="status" className="style-status">{status}</p>
      {error && <p role="alert" className="workspace-error">{error}</p>}
      <div className="dialog-actions"><button type="button" onClick={() => dialog.current?.close()}>Close</button></div>
    </>;
  }

  function form({ profiles, selected }: ProfileSet, { profile, isNew, imported }: NonNullable<typeof draft>) {
    const { id, name, settings } = profile;
    const others = profiles.filter((each) => each.id !== id);
    const stored = profiles.find((each) => each.id === id)?.name;
    const nameError = !name.trim() ? "Give the style a name." : others.some((each) => sameName(each.name, name)) ? "Another style has this name." : "";
    const save = () => {
      if (nameError || checking) return;
      const saved = { ...profile, name: name.trim() };
      void store(isNew ? { selected: id, profiles: [...profiles, saved] } : { selected, profiles: profiles.map((each) => each.id === id ? saved : each) },
        isNew ? `Created “${saved.name}”. The manuscript now uses it.` : `Saved “${saved.name}”.${id === selected ? "" : " It is not the style in use."}`);
    };
    return <form onSubmit={(event) => { event.preventDefault(); save(); }}>
      <h2 id="profiles-title" ref={title} tabIndex={-1}>{isNew ? "New style" : `Edit “${stored}”`}</h2>
      <p className="style-intro">{isNew ? "This starts as a copy of the default style. " : ""}The manuscript shows your changes as you make them. They are kept only when you {isNew ? "create" : "save"} the style.</p>
      <label>Name<input value={name} maxLength={80} aria-invalid={Boolean(nameError)} aria-describedby={nameError ? "style-name-error" : undefined}
        onChange={(event) => change(id, {}, event.target.value)} /></label>
      {nameError && <p id="style-name-error" className="field-error">{nameError}</p>}
      <LatexStyleFields settings={settings} imported={imported} onBusy={setChecking} onChange={(part) => change(id, part)} onImport={(part, suggested) =>
        // A new style that still has its first name takes the imported one's.
        change(id, { ...part, latexTemplate: undefined }, isNew && /^(?:New|Journal) style(?: \d+)?$/u.test(name) ? freeName(suggested, others) : undefined)} />
      <StyleFields style={settings.style} onChange={(next) => change(id, { style: next })}
        wordTemplate={Boolean(settings.wordReference)} latexTemplate={Boolean(settings.latexTemplate)} latexStyle={Boolean(settings.latexStyle)} />
      <fieldset className="style-fields">
        <legend>Citations and templates</legend>
        <label>Export citation style<select value={settings.citationStyle ?? ""} onChange={(event) =>
          change(id, { citationStyle: event.target.value ? citationStyleSchema.parse(event.target.value) : undefined })}>
          <option value="">Same as the manuscript</option>
          {citationStyleSchema.options.map((each) => <option key={each} value={each}>{each}</option>)}
        </select></label>
        {!settings.latexStyle && <label>LaTeX citations<select value={settings.latexCitations ?? "biblatex"} onChange={(event) =>
          change(id, { latexCitations: event.target.value === "natbib" ? "natbib" : undefined })}>
          <option value="biblatex">BibLaTeX and Biber</option>
          <option value="natbib">natbib and BibTeX</option>
        </select></label>}
        <label>LaTeX bibliography style<input placeholder={settings.latexStyle ? "Matches the style files" : "Matches the citation style"} pattern="[A-Za-z0-9_\-]{1,60}"
          value={settings.latexBibliographyStyle ?? ""} onChange={(event) => change(id, { latexBibliographyStyle: event.target.value.trim() || undefined })} /></label>
        {files.filter(({ field }) => field !== "latexTemplate" || !settings.latexStyle).map(({ field, label, accept }) => <label key={field}>{label}
          <input type="file" accept={accept} disabled={busy} onChange={(event) => void upload(field, event.target.files?.[0])} />
          {settings[field] && <small>Selected: {settings[field]} <button type="button" onClick={() => change(id, { [field]: undefined })}>Clear {label}</button></small>}
        </label>)}
      </fieldset>
      <div className="dialog-actions style-save">
        {error && <p role="alert" className="workspace-error">{error}</p>}
        <button type="button" onClick={() => edit(undefined)} disabled={busy}>Cancel</button>
        <button type="submit" className="primary-button" disabled={busy || checking || Boolean(nameError)}>{busy ? "Saving…" : isNew ? "Create style" : "Save changes"}</button>
      </div>
    </form>;
  }

  return <dialog ref={dialog} className="side-panel profiles-panel" aria-labelledby="profiles-title" onClose={onClose} onKeyDown={(event) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    // Escape goes back one step: out of a question, then the form, then the panel.
    if (deleting) setDeleting("");
    else if (draft) { event.preventDefault(); if (!busy) edit(undefined); }
    else event.currentTarget.close();
  }}>
    {!set && <><h2 id="profiles-title">Styles</h2>{error && <p role="alert" className="workspace-error">{error}</p>}
      <div className="dialog-actions"><button type="button" onClick={() => dialog.current?.close()}>Close</button></div></>}
    {set && (draft ? form(set, draft) : list(set))}
  </dialog>;
}
