import { useCallback, useEffect, useRef, useState } from "react";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import { ReactNodeViewRenderer } from "@tiptap/react";
import UniqueID from "@tiptap/extension-unique-id";
import Collaboration, { isChangeOrigin } from "@tiptap/extension-collaboration";
import DOMPurify from "dompurify";
import type { YMapEvent } from "yjs";
import { Citation, citationStyleSchema, manuscriptExtensions, type CitationStyle, type ManuscriptSnapshot, type Reference } from "../../shared/manuscript.ts";
import { liveBody, liveDraft } from "../../shared/live-draft.ts";
import { CitationEdit, CitationNode, type CitationTarget } from "./CitationNode.tsx";
import { CitationPreview, getBibliography, updateCitationPreview } from "./citation-preview.ts";
import { Outline } from "./Outline.tsx";
import { ReferenceLibrary } from "./ReferenceLibrary.tsx";
import { duplicateReference } from "./references.ts";
import { getTargets, ManuscriptStructure } from "./structure.ts";
import { type LiveSession, useLiveSession } from "./live-session.ts";
import { Versions } from "./Versions.tsx";
import { FigureDialog } from "./FigureDialog.tsx";
import { Profiles } from "./Profiles.tsx";
import { projectFile, rememberProjectFile, type ProjectFileHandle } from "./project-file.ts";

const extensions = [
  ...manuscriptExtensions.filter((extension) => extension !== Citation),
  Citation.extend({
    addNodeView: () => ReactNodeViewRenderer(CitationNode, {
      // Citation numbering can change even when the citation node itself is unchanged.
      update: ({ updateProps }) => {
        updateProps();
        return true;
      },
    }),
  }),
  // The shared schema already defines and validates the ID attribute.
  UniqueID.extend({ addGlobalAttributes: () => [] }).configure({ types: ["heading", "equation", "figure", "table"] }),
  ManuscriptStructure,
  CitationPreview,
];

function ToolIcon({ name }: { name: "bold" | "italic" | "bullets" | "numbered" | "equation" | "table" | "figure" }) {
  const common = { width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8,
    strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  switch (name) {
    case "bold": return <svg {...common} role="img" aria-label={name}><path d="M7 4h6a4 4 0 0 1 0 8H7zm0 8h7a4 4 0 0 1 0 8H7z" /></svg>;
    case "italic": return <svg {...common} role="img" aria-label={name}><path d="M10 4h9M5 20h9M14 4 10 20" /></svg>;
    case "bullets": return <svg {...common} role="img" aria-label={name}><path d="M9 6h12M9 12h12M9 18h12" /><path d="M4 6h.01M4 12h.01M4 18h.01" strokeWidth="3" /></svg>;
    case "numbered": return <svg {...common} role="img" aria-label={name}><path d="M10 6h11M10 12h11M10 18h11M3 5l2-1v5M3 14c0-2 4-2 4 0 0 1-4 3-4 4h4" /></svg>;
    case "equation": return <svg {...common} role="img" aria-label={name}><path d="M5 5h9M9 3 5 21M3 17h10M16 10h6M19 7v6M16 18h6" /></svg>;
    case "table": return <svg {...common} role="img" aria-label={name}><rect x="3" y="4" width="18" height="16" rx="1" /><path d="M3 10h18M9 4v16M15 10v10" /></svg>;
    case "figure": return <svg {...common} role="img" aria-label={name}><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="8" cy="9" r="1.5" /><path d="m4 18 5-5 3 3 3-4 5 6" /></svg>;
  }
}

function Toolbar({ editor, disabled, openReferences, openFigure }: {
  editor: Editor; disabled: boolean; openReferences: () => void; openFigure: () => void;
}) {
  const format = useEditorState({
    editor,
    selector: ({ editor }) => ({
      block: editor.isActive("heading", { level: 1 }) ? "heading1"
        : editor.isActive("heading", { level: 2 }) ? "heading2"
        : editor.isActive("heading", { level: 3 }) ? "heading3"
        : "paragraph",
      bold: editor.isActive("bold"),
      italic: editor.isActive("italic"),
      bulletList: editor.isActive("bulletList"),
      orderedList: editor.isActive("orderedList"),
      targets: getTargets(editor),
      canReference: editor.state.selection.$from.parent.type.contentMatch.matchType(editor.schema.nodes.crossReference) !== null,
      figureSelected: editor.isActive("figure"),
    }),
  });

  return (
    <fieldset className="editor-controls" aria-label="Manuscript formatting" disabled={disabled}>
      <select
        aria-label="Text style"
        value={format.block}
        onChange={(event) => {
          const style = event.currentTarget.value;
          const command = editor.chain().focus();
          if (style === "paragraph") {
            command.setParagraph().run();
          } else {
            const level = style === "heading1" ? 1 : style === "heading2" ? 2 : 3;
            command.setHeading({ level }).run();
          }
        }}
      >
        <option value="paragraph">Body text</option>
        <option value="heading1">Heading 1</option>
        <option value="heading2">Heading 2</option>
        <option value="heading3">Heading 3</option>
      </select>
      <div className="control-group">
        <button type="button" className="icon-button" aria-label="Bold" title="Bold" aria-pressed={format.bold} onClick={() => editor.chain().focus().toggleBold().run()}>
          <ToolIcon name="bold" />
        </button>
        <button type="button" className="icon-button" aria-label="Italic" title="Italic" aria-pressed={format.italic} onClick={() => editor.chain().focus().toggleItalic().run()}>
          <ToolIcon name="italic" />
        </button>
      </div>
      <div className="control-group">
        <button type="button" className="icon-button" aria-label="Bullets" title="Bullets" aria-pressed={format.bulletList} onClick={() => editor.chain().focus().toggleBulletList().run()}>
          <ToolIcon name="bullets" />
        </button>
        <button type="button" className="icon-button" aria-label="Numbered list" title="Numbered list" aria-pressed={format.orderedList} onClick={() => editor.chain().focus().toggleOrderedList().run()}>
          <ToolIcon name="numbered" />
        </button>
      </div>
      <div className="control-group">
        <button type="button" className="icon-button" aria-label="Equation" title="Equation" onClick={() => editor.chain().focus().insertContent({ type: "equation" }).run()}>
          <ToolIcon name="equation" />
        </button>
        <button type="button" className="icon-button" aria-label="Table" title="Table" onClick={() => editor.chain().focus().insertTable({ rows: 2, cols: 2 }).run()}>
          <ToolIcon name="table" />
        </button>
        <button type="button" className="icon-button" aria-label={format.figureSelected ? "Edit figure" : "Figure"} title={format.figureSelected ? "Edit figure" : "Figure"} onClick={openFigure}><ToolIcon name="figure" /></button>
      </div>
      <select
        aria-label="Insert cross-reference"
        value=""
        disabled={!format.canReference || format.targets.length === 0}
        onChange={(event) => {
          const targetId = event.currentTarget.value;
          if (targetId) editor.chain().focus().insertContent({ type: "crossReference", attrs: { targetId } }).run();
        }}
      >
        <option value="">Cross-reference</option>
        {format.targets.map(({ id, label, title }) => (
          <option key={id} value={id}>{title ? `${label} · ${title}` : label}</option>
        ))}
      </select>
      <button type="button" aria-haspopup="dialog" onClick={openReferences}>References</button>
    </fieldset>
  );
}

type LoadedManuscript = { snapshot: ManuscriptSnapshot; etag: string; workspaceId: string };
type RecoveryCopy = { baseEtag: string; savedAt: string; snapshot: ManuscriptSnapshot };

const citationStyleLabels: Record<CitationStyle, string> = {
  apa: "APA (author–date)",
  vancouver: "Vancouver (numeric)",
  "american-medical-association": "AMA (11th edition)",
  ieee: "IEEE",
  nature: "Nature",
  "american-chemical-society": "ACS",
  "elsevier-harvard": "Harvard (Elsevier, with titles)",
  "chicago-author-date": "Chicago (18th edition, author–date)",
  "modern-language-association": "MLA (9th edition)",
};

function Bibliography({ editor }: { editor: Editor }) {
  const html = useEditorState({ editor, selector: ({ editor }) => getBibliography(editor) });
  if (!html) return null;
  const markup = DOMPurify.sanitize(html, {
    ALLOWED_TAGS: ["div", "i", "b", "em", "strong", "span", "sub", "sup"],
    ALLOWED_ATTR: ["class"],
  });

  return <section className="bibliography" aria-label="Bibliography">
    <h2>Bibliography</h2>
    {/* biome-ignore lint/security/noDangerouslySetInnerHtml: DOMPurify restricts citeproc output to formatting tags. */}
    <div dangerouslySetInnerHTML={{ __html: markup }} />
  </section>;
}

function ManuscriptEditor({ initial, live }: { initial: LoadedManuscript; live?: LiveSession }) {
  const [etag, setEtag] = useState(initial.etag);
  const [title, setTitle] = useState(initial.snapshot.metadata.title);
  const [authors, setAuthors] = useState(initial.snapshot.metadata.authors.join("\n"));
  const [abstract, setAbstract] = useState(initial.snapshot.metadata.abstract);
  const [references, setReferences] = useState(initial.snapshot.references);
  const [citationStyle, setCitationStyle] = useState(initial.snapshot.citationStyle ?? "apa");
  const [referenceDialog, setReferenceDialog] = useState<CitationTarget | "insert" | null>(null);
  const [dirty, setDirty] = useState(Boolean(live));
  const revision = useRef(0);
  const [draftRevision, setDraftRevision] = useState(0);
  const [recovery, setRecovery] = useState<RecoveryCopy | null>(null);
  const [recoveryStatus, setRecoveryStatus] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [exportFormat, setExportFormat] = useState("docx");
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const [showVersions, setShowVersions] = useState(false);
  const [showFigure, setShowFigure] = useState(false);
  const [showProfiles, setShowProfiles] = useState(false);
  const [projectBusy, setProjectBusy] = useState(false);
  const [projectFileReady, setProjectFileReady] = useState(false);
  const [diskOutdated, setDiskOutdated] = useState(false);
  const [unlinkedProject, setUnlinkedProject] = useState(false);
  const [projectError, setProjectError] = useState("");
  const [projectStatus, setProjectStatus] = useState("");
  const projectPicker = useRef<HTMLInputElement>(null);
  const fileMenu = useRef<HTMLDetailsElement>(null);
  const projectHandle = useRef<ProjectFileHandle | null>(null);
  const document = live?.document;
  const liveReady = !live || (live.online && !live.pending);

  const markDirty = useCallback(() => {
    revision.current += 1;
    setDraftRevision(revision.current);
    setDirty(true);
    if (projectHandle.current || unlinkedProject) setDiskOutdated(true);
    setProjectStatus("");
  }, [unlinkedProject]);

  useEffect(() => {
    let active = true;
    setUnlinkedProject(localStorage.getItem("scidoc-unlinked-project") === initial.workspaceId);
    void projectFile(initial.workspaceId).then((handle) => {
      if (active) projectHandle.current = handle;
    }).catch(() => {}).finally(() => { if (active) setProjectFileReady(true); });
    return () => { active = false; };
  }, [initial.workspaceId]);

  const editor = useEditor({
    extensions: document ? [
      ...extensions.map((extension) => {
        if (extension.name === "starterKit") return extension.configure({ undoRedo: false });
        if (extension.name === "uniqueID") return extension.configure({ filterTransaction: (transaction) => !isChangeOrigin(transaction) });
        return extension;
      }),
      Collaboration.configure({ document, field: liveBody }),
    ] : extensions,
    content: document ? undefined : initial.snapshot.document,
    onUpdate: markDirty,
    editorProps: {
      attributes: {
        "aria-label": "Manuscript",
        "aria-multiline": "true",
        role: "textbox",
      },
    },
  });

  useEffect(() => {
    if (editor) updateCitationPreview(editor, { references, style: citationStyle });
  }, [editor, references, citationStyle]);

  useEffect(() => {
    if (live) return;
    let active = true;
    void fetch("/api/recovery").then((response) => response.ok ? response.json() : null).then((copy: RecoveryCopy | null) => {
      if (active && revision.current === 0 && copy?.baseEtag === initial.etag) setRecovery(copy);
    }).catch(() => {});
    return () => { active = false; };
  }, [initial.etag, live]);

  useEffect(() => {
    if (live || !dirty || !editor || saving) return;
    const snapshot: ManuscriptSnapshot = {
      schemaVersion: initial.snapshot.schemaVersion,
      citationStyle,
      metadata: { title, authors: authors.split("\n").map((author) => author.trim()).filter(Boolean), abstract },
      document: editor.getJSON(), references,
    };
    const body = JSON.stringify({ baseEtag: etag, savedAt: new Date().toISOString(), snapshot });
    const timeout = window.setTimeout(() => {
      void fetch("/api/recovery", { method: "POST", headers: { "Content-Type": "application/json" }, body })
        .then((response) => { if (!response.ok) throw new Error("Recovery copy could not be saved."); if (draftRevision === revision.current) setRecoveryStatus("Recovery copy saved"); })
        .catch(() => setRecoveryStatus("Recovery copy could not be saved"));
    }, 750);
    const flush = () => { window.clearTimeout(timeout); navigator.sendBeacon("/api/recovery", new Blob([body], { type: "application/json" })); };
    window.addEventListener("pagehide", flush);
    return () => { window.clearTimeout(timeout); window.removeEventListener("pagehide", flush); };
  }, [live, dirty, editor, saving, draftRevision, initial.snapshot.schemaVersion, citationStyle, title, authors, abstract, references, etag]);

  useEffect(() => {
    if (!document) return;
    const { settings, references } = liveDraft(document);
    function updateSettings(event?: YMapEvent<string>) {
      if (event?.keysChanged.size === 1 && event.keysChanged.has("savedVersion")) return;
      const title = settings.get("title");
      const abstract = settings.get("abstract");
      const authors = settings.get("authors");
      const style = citationStyleSchema.safeParse(settings.get("citationStyle"));
      if (typeof title === "string") setTitle(title);
      if (typeof abstract === "string") setAbstract(abstract);
      if (typeof authors === "string") setAuthors(authors);
      if (style.success) setCitationStyle(style.data);
      markDirty();
    }
    function updateReferences() {
      setReferences([...references.values()]);
      markDirty();
    }
    updateSettings();
    updateReferences();
    settings.observe(updateSettings);
    references.observe(updateReferences);
    return () => {
      settings.unobserve(updateSettings);
      references.unobserve(updateReferences);
    };
  }, [document, markDirty]);

  function updateField(field: "title" | "authors" | "abstract" | "citationStyle", value: string) {
    if (document) {
      liveDraft(document).settings.set(field, value);
      return;
    }
    switch (field) {
      case "title": setTitle(value); break;
      case "authors": setAuthors(value); break;
      case "abstract": setAbstract(value); break;
      case "citationStyle": setCitationStyle(citationStyleSchema.parse(value)); break;
    }
    markDirty();
  }

  function addReferences(added: Reference[]) {
    if (document) {
      const library = liveDraft(document).references;
      document.transact(() => {
        for (const reference of added) {
          if (!duplicateReference([...library.values()], reference)) library.set(reference.id, reference);
        }
      });
      return;
    }
    setReferences((current) => [...current, ...added.filter((reference) => !duplicateReference(current, reference))]);
    markDirty();
  }

  async function save(): Promise<boolean> {
    if (!editor || saving || projectBusy || !liveReady || !projectFileReady) return false;
    if (!dirty) return diskOutdated ? writeProjectFile() : true;
    const savedRevision = revision.current;
    const settings = document && liveDraft(document).settings;
    const savedVersion = settings?.get("savedVersion") ?? etag;
    const snapshot: ManuscriptSnapshot = {
      schemaVersion: initial.snapshot.schemaVersion,
      citationStyle,
      metadata: {
        title,
        authors: authors.split("\n").map((author) => author.trim()).filter(Boolean),
        abstract,
      },
      document: editor.getJSON(),
      references,
    };

    setSaving(true);
    setSaveError("");
    editor.setEditable(false, false);
    try {
      const response = await fetch("/api/manuscript", {
        method: "PUT",
        headers: { "Content-Type": "application/json", "If-Match": savedVersion,
          ...(live && { "X-SciDoc-Draft-Generation": String(live.generation) }) },
        body: JSON.stringify(snapshot),
      });
      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.error ?? "Could not save the manuscript.");
      }
      const nextEtag = response.headers.get("ETag");
      if (!nextEtag) throw new Error("Could not confirm the saved manuscript.");
      setEtag(nextEtag);
      settings?.set("savedVersion", nextEtag);
      if (revision.current === savedRevision) {
        setDirty(false);
        if (projectHandle.current || unlinkedProject) {
          const written = await writeProjectFile();
          if (!written) setDiskOutdated(true);
          return written;
        } else {
          setProjectStatus("Manuscript saved locally. Use File → Save project to update a .scidoc file.");
        }
      }
      return true;
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Could not save the manuscript.");
      return false;
    } finally {
      editor.setEditable(true, false);
      setSaving(false);
    }
  }

  async function downloadExport() {
    setExporting(true);
    setExportError("");
    try {
      const response = await fetch(`/api/export?format=${exportFormat}`, { method: "POST" });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error ?? "Restart SciDoc to enable manuscript exports.");
      }
      const url = URL.createObjectURL(await response.blob());
      const link = window.document.createElement("a");
      link.href = url;
      link.download = exportFormat === "latex" ? "manuscript-latex.zip" : `manuscript.${exportFormat}`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (error) {
      setExportError(error instanceof Error ? error.message : "Could not download the export.");
    } finally {
      setExporting(false);
    }
  }

  async function writeProjectFile(): Promise<boolean> {
    if (projectBusy) return false;
    setProjectBusy(true);
    setProjectError("");
    try {
      const response = await fetch("/api/project?save=1", { method: "POST" });
      if (!response.ok) throw new Error((await response.json()).error ?? "Could not package the project.");
      const file = await response.blob();
      const picker = window as Window & { showSaveFilePicker?: (options: object) => Promise<ProjectFileHandle> };
      if (projectHandle.current || picker.showSaveFilePicker) {
        if (!projectHandle.current && picker.showSaveFilePicker) {
          projectHandle.current = await picker.showSaveFilePicker({ suggestedName: "manuscript.scidoc",
            types: [{ description: "SciDoc project", accept: { "application/vnd.scidoc+zip": [".scidoc"] } }] });
        }
        if (!projectHandle.current) throw new Error("Choose a project file to save.");
        const writer = await projectHandle.current.createWritable();
        try {
          await writer.write(file);
          await writer.close();
        } catch (error) {
          await writer.abort?.().catch(() => {});
          throw error;
        }
        try {
          await rememberProjectFile(initial.workspaceId, projectHandle.current);
          setUnlinkedProject(false);
          localStorage.removeItem("scidoc-unlinked-project");
          setProjectStatus(`Saved to ${projectHandle.current.name}.`);
        } catch {
          setUnlinkedProject(true);
          localStorage.setItem("scidoc-unlinked-project", initial.workspaceId);
          setProjectStatus(`Saved to ${projectHandle.current.name}. This browser may ask you to choose the file again after reopening SciDoc.`);
        }
      } else {
        const link = window.document.createElement("a");
        const url = URL.createObjectURL(file);
        link.href = url;
        link.download = "manuscript.scidoc";
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 30_000);
        setProjectStatus("Updated .scidoc file downloaded. Replace the previous file with this download.");
      }
      setDiskOutdated(false);
      return true;
    } catch (reason) {
      setProjectError(reason instanceof Error ? reason.message : "Could not save the project file.");
      setDiskOutdated(true);
      return false;
    } finally { setProjectBusy(false); }
  }

  async function saveProject() {
    if (projectBusy || saving || !projectFileReady) return;
    if (dirty) {
      const saved = await save();
      if (!saved || projectHandle.current || unlinkedProject) return;
    }
    await writeProjectFile();
  }

  async function openProject(file?: File, handle?: ProjectFileHandle) {
    if (!file || dirty || projectBusy) return;
    setProjectBusy(true);
    setProjectError("");
    try {
      const response = await fetch("/api/project?open=1", { method: "POST", body: file });
      if (!response.ok) throw new Error((await response.json()).error ?? "Could not open the project.");
      const { projectId } = await response.json() as { projectId: string };
      if (handle) {
        try {
          await rememberProjectFile(projectId, handle);
          localStorage.removeItem("scidoc-unlinked-project");
        } catch { localStorage.setItem("scidoc-unlinked-project", projectId); }
      } else {
        localStorage.setItem("scidoc-unlinked-project", projectId);
      }
      window.location.reload();
    } catch (reason) {
      setProjectError(reason instanceof Error ? reason.message : "Could not open the project file.");
      setProjectBusy(false);
    }
  }

  async function chooseProject() {
    const picker = window as Window & { showOpenFilePicker?: (options: object) => Promise<ProjectFileHandle[]> };
    if (!picker.showOpenFilePicker) { projectPicker.current?.click(); return; }
    try {
      const [handle] = await picker.showOpenFilePicker({ multiple: false,
        types: [{ description: "SciDoc project", accept: { "application/vnd.scidoc+zip": [".scidoc"] } }] });
      if (handle) await openProject(await handle.getFile(), handle);
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      setProjectError(error instanceof Error ? error.message : "Could not open the project file.");
    }
  }

  function restoreRecovery() {
    if (!recovery || !editor) return;
    setTitle(recovery.snapshot.metadata.title);
    setAuthors(recovery.snapshot.metadata.authors.join("\n"));
    setAbstract(recovery.snapshot.metadata.abstract);
    setCitationStyle(recovery.snapshot.citationStyle ?? "apa");
    setReferences(recovery.snapshot.references);
    editor.commands.setContent(recovery.snapshot.document);
    markDirty();
    setRecovery(null);
    setRecoveryStatus("Recovery copy restored. Save the manuscript to keep it.");
  }

  function discardRecovery() {
    setRecovery(null);
    void fetch("/api/recovery", { method: "DELETE" });
  }

  return (
    <main className="workspace-main">
      <div className="manuscript-bar">
        <details className="file-menu" ref={fileMenu} onKeyDown={(event) => { if (event.key === "Escape") fileMenu.current?.removeAttribute("open"); }}>
          <summary>File</summary>
          <div className="file-menu-content">
            <button type="button" disabled={!editor || (!dirty && !diskOutdated) || saving || projectBusy || !projectFileReady || !liveReady} onClick={() => { fileMenu.current?.removeAttribute("open"); void save(); }}>Save manuscript</button>
            <button type="button" disabled={!editor || saving || projectBusy || !projectFileReady || !liveReady} onClick={() => { fileMenu.current?.removeAttribute("open"); void saveProject(); }}>Save project</button>
            <button type="button" disabled={dirty || saving || projectBusy} onClick={() => { fileMenu.current?.removeAttribute("open"); void chooseProject(); }}>Open project</button>
            <div className="file-menu-divider" />
            <label htmlFor="export-format">Export format</label>
            <select id="export-format" aria-label="Export format" value={exportFormat} disabled={exporting}
              onChange={(event) => setExportFormat(event.target.value)}>
              <option value="docx">Word (DOCX)</option>
              <option value="latex">LaTeX (ZIP)</option>
              <option value="pdf">PDF</option>
            </select>
            <button type="button" disabled={!editor || dirty || saving || exporting} onClick={() => { fileMenu.current?.removeAttribute("open"); void downloadExport(); }}>
              {exporting ? "Exporting…" : "Export"}
            </button>
          </div>
        </details>
        <div className="document-identity">
          <span className="document-kicker">Manuscript</span>
          <h1>{title || "Untitled manuscript"}</h1>
        </div>
        <div className="save-controls">
          <span className="draft-status" aria-live="polite">
            {saving || projectBusy ? "Saving…" : dirty ? live ? "Save manuscript to export" : "Unsaved changes" : diskOutdated ? "Project file needs saving" : "No unsaved changes"}
          </span>
          {recoveryStatus && <span className="recovery-indicator" role="status">{recoveryStatus}</span>}
          <button type="button" className="save-button" disabled={!editor || (!dirty && !diskOutdated) || saving || projectBusy || !projectFileReady || !liveReady} onClick={() => void save()}>
            {live ? "Save manuscript" : "Save"}
          </button>
        </div>
      </div>
      {saveError && <p role="alert" className="workspace-error">{saveError}</p>}
      {exportError && <p role="alert" className="workspace-error">{exportError}</p>}
      {projectError && <p role="alert" className="workspace-error">{projectError}</p>}
      {projectStatus && <p role="status">{projectStatus}</p>}
      {recovery && <div className="recovery-banner" role="status">
        <span>A recovery copy from {new Date(recovery.savedAt).toLocaleString()} is available.</span>
        <button type="button" onClick={restoreRecovery}>Restore draft</button>
        <button type="button" onClick={discardRecovery}>Discard draft</button>
      </div>}
      <div className="editor-layout">
        <aside className="workspace-sidebar" aria-label="Workspace navigation">
          <details className="outline-disclosure" open>
            <summary>Outline</summary>
            {editor && <Outline editor={editor} disabled={saving} />}
          </details>
          <div className="sidebar-section-label">Workspace</div>
          <div className="sidebar-actions">
            <button type="button" onClick={() => setShowVersions(true)}>Version history</button>
            <button type="button" onClick={() => setShowProfiles(true)}>Journal profiles</button>
            {!live && <a href="?live=1" target="_blank" rel="noopener">Open live draft</a>}
          </div>
          <input ref={projectPicker} type="file" accept=".scidoc" hidden onChange={(event) => {
            void openProject(event.target.files?.[0]);
            event.target.value = "";
          }} />
        </aside>
        <section className="editor-shell" aria-label="Manuscript editor">
          {editor && <Toolbar editor={editor} disabled={saving} openReferences={() => setReferenceDialog("insert")}
            openFigure={() => setShowFigure(true)} />}
          <div className="document-page">
          <fieldset className="metadata" aria-label="Manuscript details" disabled={saving}>
            <label className="title-field"><span>Title</span><textarea rows={2} placeholder="Untitled manuscript" value={title} onChange={(event) => updateField("title", event.target.value)} /></label>
            <label className="authors-field"><span>Authors (one per line)</span><textarea rows={1} placeholder="Add authors" value={authors} onChange={(event) => updateField("authors", event.target.value)} /></label>
            <label className="abstract-field"><span>Abstract</span><textarea rows={2} placeholder="Write an abstract…" value={abstract} onChange={(event) => updateField("abstract", event.target.value)} /></label>
            <label className="citation-style-field">
              <span id="citation-style-label">Citation style</span>
              <select aria-labelledby="citation-style-label" value={citationStyle} onChange={(event) => updateField("citationStyle", event.target.value)}>
                {citationStyleSchema.options.map((style) => <option key={style} value={style}>{citationStyleLabels[style]}</option>)}
              </select>
            </label>
          </fieldset>
          <CitationEdit.Provider value={setReferenceDialog}>
            <EditorContent className="paper" editor={editor} />
          </CitationEdit.Provider>
          {editor && <Bibliography editor={editor} />}
          </div>
        </section>
      </div>
      {editor && referenceDialog && <ReferenceLibrary editor={editor} references={references} onImport={addReferences}
        target={referenceDialog === "insert" ? undefined : referenceDialog} onClose={() => setReferenceDialog(null)} />}
      {showVersions && <Versions etag={etag} canSave={!dirty && !saving} onClose={() => { setShowVersions(false); setProjectStatus(""); }} />}
      {editor && showFigure && <FigureDialog editor={editor} onClose={() => setShowFigure(false)} />}
      {showProfiles && <Profiles onClose={() => { setShowProfiles(false); setProjectStatus(""); }} />}
    </main>
  );
}

export function App() {
  const [loaded, setLoaded] = useState<LoadedManuscript>();
  const [loadError, setLoadError] = useState(false);
  const liveRequested = new URLSearchParams(window.location.search).get("live") === "1";
  const live = useLiveSession(liveRequested);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/manuscript", { signal: controller.signal });
        const etag = response.headers.get("ETag");
        const workspaceId = response.headers.get("X-SciDoc-Workspace-Id");
        if (!response.ok || !etag || !workspaceId) throw new Error("Manuscript request failed.");
        const snapshot: ManuscriptSnapshot = await response.json();
        if (!controller.signal.aborted) setLoaded({ snapshot, etag, workspaceId });
      } catch {
        if (!controller.signal.aborted) setLoadError(true);
      }
    }
    void load();
    return () => controller.abort();
  }, []);

  let status = loadError ? "Workspace unavailable" : loaded ? "Local workspace" : "Opening workspace…";
  if (liveRequested && !loadError) {
    status = live?.online && live.synced
      ? `Live draft · ${live.participants} ${live.participants === 1 ? "editor" : "editors"}${live.pending ? " · Syncing…" : ""}`
      : live?.synced ? "Live draft · Reconnecting…" : "Opening live draft…";
  }
  return (
    <>
      <header className="app-header">
        <div className="brand">SciDoc</div>
        <div className="workspace-status" role="status">{status}</div>
      </header>
      {loadError && <main><p role="alert">Could not open the manuscript. Check the workspace and reload this page.</p></main>}
      {live?.error && <main><p role="alert">{live.error}</p></main>}
      {loaded && (!liveRequested || live?.synced) && <ManuscriptEditor initial={loaded} live={live} />}
    </>
  );
}
