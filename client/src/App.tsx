import { useEffect, useState } from "react";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import { ReactNodeViewRenderer } from "@tiptap/react";
import UniqueID from "@tiptap/extension-unique-id";
import DOMPurify from "dompurify";
import { Citation, citationStyleSchema, manuscriptExtensions, type CitationStyle, type ManuscriptSnapshot, type Reference } from "../../shared/manuscript.ts";
import { CitationEdit, CitationNode, type CitationTarget } from "./CitationNode.tsx";
import { CitationPreview, getBibliography, updateCitationPreview } from "./citation-preview.ts";
import { Outline } from "./Outline.tsx";
import { ReferenceLibrary } from "./ReferenceLibrary.tsx";
import { duplicateReference } from "./references.ts";
import { getTargets, ManuscriptStructure } from "./structure.ts";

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

function Toolbar({ editor, disabled, openReferences }: { editor: Editor; disabled: boolean; openReferences: () => void }) {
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
        <button type="button" aria-pressed={format.bold} onClick={() => editor.chain().focus().toggleBold().run()}>
          Bold
        </button>
        <button type="button" aria-pressed={format.italic} onClick={() => editor.chain().focus().toggleItalic().run()}>
          Italic
        </button>
      </div>
      <div className="control-group">
        <button type="button" aria-pressed={format.bulletList} onClick={() => editor.chain().focus().toggleBulletList().run()}>
          Bullets
        </button>
        <button type="button" aria-pressed={format.orderedList} onClick={() => editor.chain().focus().toggleOrderedList().run()}>
          Numbered list
        </button>
      </div>
      <div className="control-group">
        <button type="button" onClick={() => editor.chain().focus().insertContent({ type: "equation" }).run()}>
          Equation
        </button>
        <button type="button" onClick={() => editor.chain().focus().insertTable({ rows: 2, cols: 2 }).run()}>
          Table
        </button>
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

type LoadedManuscript = { snapshot: ManuscriptSnapshot; etag: string };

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

function ManuscriptEditor({ initial }: { initial: LoadedManuscript }) {
  const [etag, setEtag] = useState(initial.etag);
  const [title, setTitle] = useState(initial.snapshot.metadata.title);
  const [authors, setAuthors] = useState(initial.snapshot.metadata.authors.join("\n"));
  const [abstract, setAbstract] = useState(initial.snapshot.metadata.abstract);
  const [references, setReferences] = useState(initial.snapshot.references);
  const [citationStyle, setCitationStyle] = useState(initial.snapshot.citationStyle ?? "apa");
  const [referenceDialog, setReferenceDialog] = useState<CitationTarget | "insert" | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [exportFormat, setExportFormat] = useState("docx");
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const editor = useEditor({
    extensions,
    content: initial.snapshot.document,
    onUpdate: () => setDirty(true),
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

  function addReferences(added: Reference[]) {
    setReferences((current) => [...current, ...added.filter((reference) => !duplicateReference(current, reference))]);
    setDirty(true);
  }

  async function save() {
    if (!editor || !dirty || saving) return;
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
        headers: { "Content-Type": "application/json", "If-Match": etag },
        body: JSON.stringify(snapshot),
      });
      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.error ?? "Could not save the manuscript.");
      }
      const nextEtag = response.headers.get("ETag");
      if (!nextEtag) throw new Error("Could not confirm the saved manuscript.");
      setEtag(nextEtag);
      setDirty(false);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Could not save the manuscript.");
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
      const link = document.createElement("a");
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

  return (
    <main>
      <div className="manuscript-bar">
        <h1>{title || "Untitled manuscript"}</h1>
        <div className="save-controls">
          <span className="draft-status" aria-live="polite">
            {saving ? "Saving…" : dirty ? "Unsaved changes" : "No unsaved changes"}
          </span>
          <button type="button" className="save-button" disabled={!editor || !dirty || saving} onClick={save}>
            Save
          </button>
          <select aria-label="Export format" value={exportFormat} disabled={exporting}
            onChange={(event) => setExportFormat(event.target.value)}>
            <option value="docx">Word (DOCX)</option>
            <option value="latex">LaTeX (ZIP)</option>
            <option value="pdf">PDF</option>
          </select>
          <button type="button" disabled={!editor || dirty || saving || exporting} onClick={downloadExport}>
            {exporting ? "Exporting…" : "Export"}
          </button>
        </div>
      </div>
      {saveError && <p role="alert" className="workspace-error">{saveError}</p>}
      {exportError && <p role="alert" className="workspace-error">{exportError}</p>}
      <div className="editor-layout">
        {editor && <Outline editor={editor} disabled={saving} />}
        <section className="editor-shell" aria-label="Manuscript editor">
          {editor && <Toolbar editor={editor} disabled={saving} openReferences={() => setReferenceDialog("insert")} />}
          <fieldset className="metadata" aria-label="Manuscript details" disabled={saving}>
            <label>Title<input value={title} onChange={(event) => { setTitle(event.target.value); setDirty(true); }} /></label>
            <label>Authors (one per line)<textarea rows={2} value={authors} onChange={(event) => { setAuthors(event.target.value); setDirty(true); }} /></label>
            <label>Abstract<textarea rows={3} value={abstract} onChange={(event) => { setAbstract(event.target.value); setDirty(true); }} /></label>
            <label>
              <span id="citation-style-label">Citation style</span>
              <select aria-labelledby="citation-style-label" value={citationStyle} onChange={(event) => {
                setCitationStyle(citationStyleSchema.parse(event.target.value));
                setDirty(true);
              }}>
                {citationStyleSchema.options.map((style) => <option key={style} value={style}>{citationStyleLabels[style]}</option>)}
              </select>
            </label>
          </fieldset>
          <CitationEdit.Provider value={setReferenceDialog}>
            <EditorContent className="paper" editor={editor} />
          </CitationEdit.Provider>
          {editor && <Bibliography editor={editor} />}
        </section>
      </div>
      {editor && referenceDialog && <ReferenceLibrary editor={editor} references={references} onImport={addReferences}
        target={referenceDialog === "insert" ? undefined : referenceDialog} onClose={() => setReferenceDialog(null)} />}
    </main>
  );
}

export function App() {
  const [loaded, setLoaded] = useState<LoadedManuscript>();
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/manuscript", { signal: controller.signal });
        const etag = response.headers.get("ETag");
        if (!response.ok || !etag) throw new Error("Manuscript request failed.");
        const snapshot: ManuscriptSnapshot = await response.json();
        if (!controller.signal.aborted) setLoaded({ snapshot, etag });
      } catch {
        if (!controller.signal.aborted) setLoadError(true);
      }
    }
    void load();
    return () => controller.abort();
  }, []);

  const status = loadError ? "Workspace unavailable" : "Opening workspace…";
  return (
    <>
      <header className="app-header">
        <div className="brand">SciDoc</div>
        <div className="workspace-status" role="status">{loaded ? "Local workspace" : status}</div>
      </header>
      {loadError && <main><p role="alert">Could not open the manuscript. Check the workspace and reload this page.</p></main>}
      {loaded && <ManuscriptEditor initial={loaded} />}
    </>
  );
}
