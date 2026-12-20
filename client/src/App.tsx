import { ProofingInstall } from "./shell/ProofingInstall.tsx";
import { storage } from "./storage.ts";
import { createPortal } from "react-dom";
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import { ReactNodeViewRenderer } from "@tiptap/react";
import type { AnyExtension } from "@tiptap/core";
import UniqueID from "@tiptap/extension-unique-id";
import Collaboration, { isChangeOrigin } from "@tiptap/extension-collaboration";
import DOMPurify from "dompurify";
import type { YMapEvent } from "yjs";
import { Citation, citationStyleSchema, currentSchemaVersion, languageTag, manuscriptExtensions, type ManuscriptSnapshot, parseAuthors, type Reference } from "../../shared/manuscript.ts";
import { documentLanguages } from "./shell/languages.ts";
import { editInlineMath, FootnoteNode, InlineMathDialog, InlineMathNode, insertFootnote, SubscriptMark, SuperscriptMark } from "./shell/scientific.tsx";
import { liveBody, liveDraft } from "../../shared/live-draft.ts";
import { CitationEdit, CitationNode, type CitationTarget, removeCitationsOf } from "./CitationNode.tsx";
import { CitationPreview, getBibliography, updateCitationPreview } from "./citation-preview.ts";
import { Outline } from "./Outline.tsx";
import { ReferenceLibrary } from "./ReferenceLibrary.tsx";
import { duplicateReference } from "./references.ts";
import { appendixPosition, bibliographySlot, insertAppendix, ManuscriptStructure } from "./structure.ts";
import { type LiveSession, useLiveSession } from "./live-session.ts";
import { Versions } from "./Versions.tsx";
import { FigureDialog } from "./FigureDialog.tsx";
import { Profiles } from "./Profiles.tsx";
import { projectFile, rememberProjectFile, type ProjectFileHandle } from "./project-file.ts";
import { Placeholder } from "@tiptap/extensions";
import { AuthorsField } from "./shell/AuthorsField.tsx";
import { highlightColors, stepFontSize } from "./shell/TextFormatting.tsx";
import { Icon } from "./shell/Icon.tsx";
import { LinkDialog } from "./shell/LinkDialog.tsx";
import { type Menu, MenuBar, mod } from "./shell/MenuBar.tsx";
import { applyTheme, useViewPreferences } from "./shell/preferences.ts";
import { CommandPalette } from "./shell/CommandPalette.tsx";
import { EditorContextMenu } from "./shell/ContextMenu.tsx";
import { libraryWords, personalWords, Proofing, proofingAvailable } from "./shell/proofing.ts";
import { BlockHandle } from "./shell/BlockHandle.tsx";
import { TableHandles } from "./shell/TableHandles.tsx";
import { CaptionedTable, CaptionedTableKit } from "./shell/tableView.ts";
import { RecentProjects, switchProject } from "./shell/RecentProjects.tsx";
import { ShortcutsDialog } from "./shell/ShortcutsDialog.tsx";
import { WordCountDialog } from "./shell/WordCountDialog.tsx";
import { AIConnectionsDialog } from "./shell/AIConnections.tsx";
import { AIUsageDialog } from "./shell/AIUsage.tsx";
import { type AICheckProgress, type AICheckScope, AICheckError, AISuggestions, clearAISuggestions, describeUsage, runAICheck } from "./shell/aiCheck.ts";
import { AICheckDialog } from "./shell/AICheckDialog.tsx";
import { AIReviewDialog } from "./shell/AIReviewDialog.tsx";
import { LanguageDialog } from "./shell/LanguageDialog.tsx";
import { useAIReplies, useCommentEdits } from "./shell/aiReview.ts";
import { AISuggestionsPanel } from "./shell/AISuggestionsPanel.tsx";
import { useAIChat } from "./shell/aiChat.ts";
import { ChatPanel } from "./shell/ChatPanel.tsx";
import { StatusBar } from "./shell/StatusBar.tsx";
import { blockStyle, citationStyleLabels, setBlockStyle, Toolbar } from "./shell/Toolbar.tsx";
import { LinkCard, SelectionMenu } from "./shell/EditorMenus.tsx";
import { anchorSelection, CommentAnchorMark, liveCommentsSignal, newCommentId, removeAnchor, setAnchorState, useComments } from "./shell/comments.ts";
import { CommentRail, CommentsPanel, NewThreadCard, type PendingThread, railFits } from "./shell/CommentsUI.tsx";
import type { CommentThread } from "../../shared/comments.ts";
import { EquationPreview } from "./shell/equations.ts";
import { FindReplace } from "./shell/find.ts";
import { FindBar } from "./shell/FindBar.tsx";
import { PasteCleanup } from "./shell/paste.ts";
import { SlashCommands, SlashMenu } from "./shell/SlashMenu.tsx";
import { SymbolsDialog } from "./shell/SymbolsDialog.tsx";
import { TableToolbar } from "./shell/TableToolbar.tsx";

// The shared schema has no browser code; the editor swaps in versions with shortcuts and KaTeX views.
const clientVersions = new Map<string, AnyExtension>([
  ["superscript", SuperscriptMark], ["subscript", SubscriptMark], ["inlineMath", InlineMathNode], ["footnote", FootnoteNode],
  ["comment", CommentAnchorMark], ["tableKit", CaptionedTableKit],
]);
const extensions = [
  ...manuscriptExtensions.filter((extension) => extension !== Citation).map((extension) =>
    // Links open from the link card instead of on click, so clicking a link places the cursor like in Docs.
    extension.name === "starterKit" ? extension.configure({ link: { openOnClick: false } }) : clientVersions.get(extension.name) ?? extension),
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
  // Columns resize by dragging the borders between them; the table keeps the page width.
  CaptionedTable.configure({ resizable: true, lastColumnResizable: false }),
  ManuscriptStructure,
  Proofing,
  AISuggestions,
  CitationPreview,
  SlashCommands,
  FindReplace,
  PasteCleanup,
  EquationPreview,
  Placeholder.configure({
    placeholder: ({ node }) => node.type.name === "heading" ? "Heading" : "Start writing, or type # and a space for a heading",
  }),
];

type LoadedManuscript = { snapshot: ManuscriptSnapshot; etag: string; workspaceId: string };
type RecoveryCopy = { baseEtag: string; savedAt: string; snapshot: ManuscriptSnapshot };

function Bibliography({ editor }: { editor: Editor }) {
  const html = useEditorState({ editor, selector: ({ editor }) => getBibliography(editor) });
  const beforeAppendix = useEditorState({ editor, selector: ({ editor }) => appendixPosition(editor.state.doc) >= 0 });
  if (!html) return null;
  const markup = DOMPurify.sanitize(html, {
    ALLOWED_TAGS: ["div", "i", "b", "em", "strong", "span", "sub", "sup"],
    ALLOWED_ATTR: ["class"],
  });

  const section = <section className="bibliography" aria-label="Bibliography">
    <h2>Bibliography</h2>
    {/* biome-ignore lint/security/noDangerouslySetInnerHtml: DOMPurify restricts citeproc output to formatting tags. */}
    <div dangerouslySetInnerHTML={{ __html: markup }} />
  </section>;
  // With an appendix, the bibliography sits before it, where the exports put the references.
  return beforeAppendix ? createPortal(section, bibliographySlot(editor.view)) : section;
}

type Panel = "versions" | "profiles" | "comments" | "ai" | "chat";

function ManuscriptEditor({ initial, live, workspaceStatus }: { initial: LoadedManuscript; live?: LiveSession; workspaceStatus: string }) {
  const [etag, setEtag] = useState(initial.etag);
  const [title, setTitle] = useState(initial.snapshot.metadata.title);
  // Authors are kept as JSON text, the form a live draft stores them in (see parseAuthors).
  const [authors, setAuthors] = useState(JSON.stringify(initial.snapshot.metadata.authors));
  const [abstract, setAbstract] = useState(initial.snapshot.metadata.abstract);
  const [references, setReferences] = useState(initial.snapshot.references);
  const [citationStyle, setCitationStyle] = useState(initial.snapshot.citationStyle ?? "apa");
  const [language, setLanguage] = useState(initial.snapshot.metadata.language);
  const [referenceDialog, setReferenceDialog] = useState<CitationTarget | "insert" | null>(null);
  const [dirty, setDirty] = useState(Boolean(live));
  const revision = useRef(0);
  const [draftRevision, setDraftRevision] = useState(0);
  const [recovery, setRecovery] = useState<RecoveryCopy | null>(null);
  const [recoveryStatus, setRecoveryStatus] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  // Local workspaces save on their own; live drafts keep an explicit save for everyone in the session.
  const autosave = !live;
  const [conflict, setConflict] = useState(false);
  const [autosaveFailed, setAutosaveFailed] = useState(false);
  const leaving = useRef(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const [panel, setPanel] = useState<Panel | null>(null);
  const [showFigure, setShowFigure] = useState(false);
  const [showLink, setShowLink] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [showWordCount, setShowWordCount] = useState(false);
  const [showAIConnections, setShowAIConnections] = useState(false);
  const [showAIUsage, setShowAIUsage] = useState(false);
  const [showSymbols, setShowSymbols] = useState(false);
  const [findMode, setFindMode] = useState<"find" | "replace" | null>(null);
  const [showPalette, setShowPalette] = useState(false);
  const [showRecent, setShowRecent] = useState(false);
  const [focusMode, setFocusMode] = useState(false);
  const [editorNotice, setEditorNotice] = useState("");
  const noticeTimer = useRef(0);
  /** Shows a short message under the toolbar; without a duration it stays until the next one. */
  const showNotice = useCallback((message: string, duration = 6000) => {
    window.clearTimeout(noticeTimer.current);
    setEditorNotice(message);
    if (duration) noticeTimer.current = window.setTimeout(() => setEditorNotice(""), duration);
  }, []);
  const aiCheck = useRef<AbortController | null>(null);
  const [aiChecking, setAIChecking] = useState(false);
  const [aiProgress, setAIProgress] = useState<AICheckProgress | null>(null);
  const [showAICheck, setShowAICheck] = useState(false);
  const [showAIReview, setShowAIReview] = useState(false);
  const [showProofingInstall, setShowProofingInstall] = useState(false);
  const [showLanguage, setShowLanguage] = useState(false);
  /** Shortcuts the editor handles call the latest actions, not the ones from when it was created. */
  const shortcuts = useRef({ cite: () => {}, checkWithAI: () => {}, reviewWithAI: () => {}, chatWithAI: () => {} });

  // Ctrl+Alt+C cites, +K checks with AI, +V reviews with AI, +J opens the AI chat, wherever the focus is (after using a menu, say),
  // unless a dialog is open. AltGr (Ctrl+Alt on Windows) still types its letter, such as ć.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || !event.altKey || event.shiftKey || event.getModifierState("AltGraph")) return;
      const action = { KeyC: shortcuts.current.cite, KeyK: shortcuts.current.checkWithAI, KeyV: shortcuts.current.reviewWithAI,
        KeyJ: shortcuts.current.chatWithAI }[event.code];
      if (!action || window.document.querySelector("dialog:modal")) return;
      // Caught before the editor, whose code block also claims Ctrl+Alt+C.
      event.preventDefault();
      event.stopPropagation();
      action();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);
  const [canvas, setCanvas] = useState<HTMLElement | null>(null);
  const { view, update: updateView, zoomBy } = useViewPreferences();
  const titleField = useRef<HTMLTextAreaElement>(null);
  const [projectBusy, setProjectBusy] = useState(false);
  const [projectFileReady, setProjectFileReady] = useState(false);
  const [diskOutdated, setDiskOutdated] = useState(false);
  const [unlinkedProject, setUnlinkedProject] = useState(false);
  const [projectError, setProjectError] = useState("");
  const [projectStatus, setProjectStatus] = useState("");
  const projectPicker = useRef<HTMLInputElement>(null);
  const desktopLink = useRef<string | null>(null);
  const projectHandle = useRef<ProjectFileHandle | null>(null);
  const document = live?.document;
  const liveReady = !live || (live.online && !live.pending);
  const comments = useComments(document);
  const needsAIConnection = useCallback(() => setShowAIConnections(true), []);
  const [pendingThread, setPendingThread] = useState<PendingThread | null>(null);
  const [activeThread, setActiveThread] = useState<string | null>(null);
  const [commentNotice, setCommentNotice] = useState("");

  const markDirty = useCallback(() => {
    revision.current += 1;
    setDraftRevision(revision.current);
    setDirty(true);
    if (desktopLink.current || projectHandle.current || unlinkedProject) setDiskOutdated(true);
    setProjectStatus("");
  }, [unlinkedProject]);

  useEffect(() => {
    let active = true;
    if (window.sciDoc) {
      void window.sciDoc.linkedName().then(name => {
        if (active) desktopLink.current = name;
      }).catch(() => setProjectError("Could not load the linked project.")).finally(() => { if (active) setProjectFileReady(true); });
      return () => { active = false; };
    }
    setUnlinkedProject(storage.getItem("scidoc-unlinked-project") === initial.workspaceId);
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
      handleKeyDown: (view, event) => {
        if (!(event.ctrlKey || event.metaKey)) return false;
        // Ctrl+Alt+C, +K and +R are handled for the whole window, below.
        if (event.altKey) return false;
        if (event.key.toLowerCase() === "k") { setShowLink(true); return true; }
        if (event.key === "\\") {
          const { from, to } = view.state.selection;
          view.dispatch(view.state.tr.removeMark(from, to).setStoredMarks([]));
          return true;
        }
        return false;
      },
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

  // Names and terms from the reference library and author details are not spelling mistakes.
  const knownWords = useMemo(() => {
    let people: { name: string; affiliations?: string[] }[] = [];
    try { people = parseAuthors(authors); } catch { /* An unfinished edit; keep the library words. */ }
    return [...personalWords(), ...libraryWords(references, people)];
  }, [references, authors]);
  useEffect(() => {
    editor?.commands.setProofing({ enabled: view.proofing, language, words: knownWords });
  }, [editor, view.proofing, language, knownWords]);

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
      schemaVersion: currentSchemaVersion,
      citationStyle,
      metadata: { title, authors: parseAuthors(authors), abstract, language },
      document: editor.getJSON(), references,
    };
    const body = JSON.stringify({ baseEtag: etag, savedAt: new Date().toISOString(), snapshot });
    const timeout = window.setTimeout(() => {
      void fetch("/api/recovery", { method: "POST", headers: { "Content-Type": "application/json" }, body })
        .then((response) => { if (!response.ok) throw new Error("Recovery copy could not be saved."); if (draftRevision === revision.current) setRecoveryStatus(""); })
        .catch(() => setRecoveryStatus("Recovery copy could not be saved"));
    }, 750);
    const flush = () => { window.clearTimeout(timeout); navigator.sendBeacon("/api/recovery", new Blob([body], { type: "application/json" })); };
    window.addEventListener("pagehide", flush);
    return () => { window.clearTimeout(timeout); window.removeEventListener("pagehide", flush); };
  }, [live, dirty, editor, saving, draftRevision, citationStyle, title, authors, abstract, language, references, etag]);

  useEffect(() => {
    if (!document) return;
    const { settings, references } = liveDraft(document);
    function updateSettings(event?: YMapEvent<string>) {
      // Saving and comment changes are signals, not edits to the manuscript details.
      if (event && [...event.keysChanged].every((key) => key === "savedVersion" || key === liveCommentsSignal)) return;
      const title = settings.get("title");
      const abstract = settings.get("abstract");
      const authors = settings.get("authors");
      const style = citationStyleSchema.safeParse(settings.get("citationStyle"));
      const documentLanguage = languageTag.safeParse(settings.get("language"));
      if (typeof title === "string") setTitle(title);
      if (typeof abstract === "string") setAbstract(abstract);
      if (typeof authors === "string") setAuthors(authors);
      if (style.success) setCitationStyle(style.data);
      if (documentLanguage.success) setLanguage(documentLanguage.data);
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

  function updateField(field: "title" | "authors" | "abstract" | "citationStyle" | "language", value: string) {
    if (document) {
      liveDraft(document).settings.set(field, value);
      return;
    }
    switch (field) {
      case "title": setTitle(value); break;
      case "authors": setAuthors(value); break;
      case "abstract": setAbstract(value); break;
      case "citationStyle": setCitationStyle(citationStyleSchema.parse(value)); break;
      case "language": setLanguage(languageTag.parse(value)); break;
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

  /** Removes a reference from the library and from every citation of it, as one undoable step in the text. */
  function updateReference(reference: Reference) {
    if (document) {
      liveDraft(document).references.set(reference.id, reference);
      return;
    }
    setReferences((current) => current.map((entry) => entry.id === reference.id ? reference : entry));
    markDirty();
  }

  function removeReference(referenceId: string) {
    if (editor) removeCitationsOf(editor, referenceId);
    if (document) {
      liveDraft(document).references.delete(referenceId);
      return;
    }
    setReferences((current) => current.filter((reference) => reference.id !== referenceId));
    markDirty();
  }

  /**
   * Saves the manuscript. An automatic save only writes `manuscript.json` and never locks the editor;
   * a save the user asks for (Ctrl+S, Save) also updates a linked .scidoc project file.
   */
  async function save({ auto = false, baseEtag }: { auto?: boolean; baseEtag?: string } = {}): Promise<boolean> {
    if (!editor || saving || projectBusy || !liveReady || !projectFileReady || (conflict && !baseEtag)) return false;
    if (!dirty) return !auto && (desktopLink.current || diskOutdated) ? writeProjectFile() : true;
    const savedRevision = revision.current;
    const settings = document && liveDraft(document).settings;
    const savedVersion = baseEtag ?? settings?.get("savedVersion") ?? etag;
    const snapshot: ManuscriptSnapshot = {
      schemaVersion: currentSchemaVersion,
      citationStyle,
      metadata: {
        title,
        authors: parseAuthors(authors),
        abstract,
        language,
      },
      document: editor.getJSON(),
      references,
    };

    setSaving(true);
    setSaveError("");
    const lock = !autosave;
    if (lock) editor.setEditable(false, false);
    try {
      const response = await fetch("/api/manuscript", {
        method: "PUT",
        headers: { "Content-Type": "application/json", "If-Match": savedVersion,
          ...(live && { "X-SciDoc-Draft-Generation": String(live.generation) }) },
        body: JSON.stringify(snapshot),
      });
      if (response.status === 412 && autosave) {
        // Another window saved a newer version: never overwrite it without asking.
        setConflict(true);
        return false;
      }
      if (!response.ok) {
        const data = await response.json();
        throw new Error(data.error ?? "Could not save the manuscript.");
      }
      const nextEtag = response.headers.get("ETag");
      if (!nextEtag) throw new Error("Could not confirm the saved manuscript.");
      setEtag(nextEtag);
      setConflict(false);
      setAutosaveFailed(false);
      settings?.set("savedVersion", nextEtag);
      if (revision.current === savedRevision) {
        setDirty(false);
        if (auto) return true;
        if (desktopLink.current || projectHandle.current || unlinkedProject) {
          const written = await writeProjectFile();
          if (!written) setDiskOutdated(true);
          return written;
        } else {
          setProjectStatus("Manuscript saved locally. Use File → Save project to update a .scidoc file.");
        }
      }
      return true;
    } catch (error) {
      if (auto) setAutosaveFailed(true);
      else setSaveError(error instanceof Error ? error.message : "Could not save the manuscript.");
      return false;
    } finally {
      if (lock) editor.setEditable(true, false);
      setSaving(false);
    }
  }

  async function keepMyVersion() {
    const response = await fetch("/api/manuscript", { cache: "no-store" }).catch(() => null);
    const latest = response?.ok ? response.headers.get("ETag") : null;
    if (!latest) { setSaveError("Could not reach the workspace to save your version."); return; }
    setConflict(false);
    await save({ baseEtag: latest });
  }

  function reloadSavedVersion() {
    leaving.current = true;
    window.location.reload();
  }

  async function downloadExport(exportFormat: "docx" | "latex" | "pdf") {
    if (dirty && !await save({ auto: true })) return;
    setExporting(true);
    setExportError("");
    try {
      const response = await fetch(`/api/export?format=${exportFormat}`, { method: "POST" });
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error ?? "Restart SciDoc to enable manuscript exports.");
      }
      if (window.sciDoc) {
        await window.sciDoc.writeFile(exportFormat, initial.workspaceId, new Uint8Array(await response.arrayBuffer()));
        return;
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

  async function writeProjectFile(saveAs = false): Promise<boolean> {
    if (projectBusy) return false;
    setProjectBusy(true);
    setProjectError("");
    try {
      const response = await fetch("/api/project?save=1", { method: "POST" });
      if (!response.ok) throw new Error((await response.json()).error ?? "Could not package the project.");
      if (window.sciDoc) {
        const name = await window.sciDoc.writeFile(saveAs ? "as" : "save", initial.workspaceId, new Uint8Array(await response.arrayBuffer()));
        if (!name) return false;
        desktopLink.current = name;
        setProjectStatus(`Saved to ${name}.`);
        setDiskOutdated(false);
        return true;
      }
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
          storage.removeItem("scidoc-unlinked-project");
          setProjectStatus(`Saved to ${projectHandle.current.name}.`);
        } catch {
          setUnlinkedProject(true);
          storage.setItem("scidoc-unlinked-project", initial.workspaceId);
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
      if (!saved || desktopLink.current || projectHandle.current || unlinkedProject) return;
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
          storage.removeItem("scidoc-unlinked-project");
        } catch { storage.setItem("scidoc-unlinked-project", projectId); }
      } else {
        storage.setItem("scidoc-unlinked-project", projectId);
      }
      window.location.reload();
    } catch (reason) {
      setProjectError(reason instanceof Error ? reason.message : "Could not open the project file.");
      setProjectBusy(false);
    }
  }

  async function desktopOpen(queued: boolean) {
    if (!window.sciDoc || dirty || saving || projectBusy || live || !projectFileReady) return;
    try {
      if (await window.sciDoc.openProject(queued)) {
        leaving.current = true;
        window.location.reload();
      }
    } catch (error) { setProjectError(error instanceof Error ? error.message : "Could not open project."); }
  }

  const openRef = useRef(desktopOpen);
  openRef.current = desktopOpen;
  useEffect(() => {
    if (!window.sciDoc || !projectFileReady || live || dirty || saving || projectBusy) return;
    const check = () => void openRef.current(true);
    check();
    return window.sciDoc.onOpen(check);
  }, [projectFileReady, live, dirty, saving, projectBusy]);

  async function saveAs() {
    if (!dirty || await save({ auto: true })) await writeProjectFile(true);
  }

  async function chooseProject() {
    if (window.sciDoc) return desktopOpen(false);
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
    setAuthors(JSON.stringify(recovery.snapshot.metadata.authors));
    setAbstract(recovery.snapshot.metadata.abstract);
    setCitationStyle(recovery.snapshot.citationStyle ?? "apa");
    setLanguage(recovery.snapshot.metadata.language);
    setReferences(recovery.snapshot.references);
    editor.commands.setContent(recovery.snapshot.document);
    markDirty();
    setRecovery(null);
    setRecoveryStatus(autosave ? "Recovery copy restored" : "Recovery copy restored. Save the manuscript to keep it.");
  }

  function discardRecovery() {
    setRecovery(null);
    void fetch("/api/recovery", { method: "DELETE" });
  }

  // Ctrl+S always means "save now" in a local workspace, so the button stays available.
  const canSave = Boolean(editor) && (autosave || dirty || diskOutdated) && !saving && !projectBusy && projectFileReady && liveReady && !conflict;
  const canExport = Boolean(editor) && (autosave || !dirty) && !saving && !exporting && !conflict;
  const chooseRef = useRef(chooseProject);
  chooseRef.current = chooseProject;
  const asRef = useRef(saveAs);
  asRef.current = saveAs;
  const saveRef = useRef(save);
  saveRef.current = save;

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "s") {
        event.preventDefault();
        if (window.sciDoc && event.shiftKey) void asRef.current();
        else void saveRef.current();
      }
      if (window.sciDoc && key === "o") { event.preventDefault(); void chooseRef.current(); }
      if (key === "/") { event.preventDefault(); setShowShortcuts(true); }
      if (key === "f" && !event.shiftKey) { event.preventDefault(); setFindMode((mode) => mode ?? "find"); }
      if (key === "h" && !event.shiftKey) { event.preventDefault(); setFindMode("replace"); }
      if (key === "p" && event.shiftKey) { event.preventDefault(); setShowPalette(true); }
      if (key === "f" && event.shiftKey) { event.preventDefault(); setFocusMode((value) => !value); }
      if (key === "c" && event.shiftKey) { event.preventDefault(); setShowWordCount(true); }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Autosave: about 1.5 s after the last edit, sooner when the window loses focus, and every 5 s after a failure.
  // biome-ignore lint/correctness/useExhaustiveDependencies: draftRevision restarts the debounce on every edit.
  useEffect(() => {
    if (!autosave || !dirty || saving || projectBusy || conflict || !editor || !projectFileReady) return;
    const timeout = window.setTimeout(() => void saveRef.current({ auto: true }), autosaveFailed ? 5000 : 1500);
    const now = () => { window.clearTimeout(timeout); void saveRef.current({ auto: true }); };
    const hidden = () => { if (window.document.visibilityState === "hidden") now(); };
    window.addEventListener("blur", now);
    window.document.addEventListener("visibilitychange", hidden);
    return () => {
      window.clearTimeout(timeout);
      window.removeEventListener("blur", now);
      window.document.removeEventListener("visibilitychange", hidden);
    };
  }, [autosave, dirty, saving, projectBusy, conflict, editor, projectFileReady, draftRevision, autosaveFailed]);

  useEffect(() => {
    if (window.sciDoc ? !(saving || (live ? live.pending : dirty)) : live || !dirty) return;
    const warn = (event: BeforeUnloadEvent) => { if (!leaving.current) event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [live, dirty, saving]);

  useEffect(() => { applyTheme(view.theme); }, [view.theme]);

  async function newManuscript() {
    setProjectBusy(true);
    setProjectError("");
    try { await switchProject("new=1"); } catch (reason) {
      setProjectError(reason instanceof Error ? reason.message : "Could not create a manuscript.");
      setProjectBusy(false);
    }
  }

  // Highlight anchors of open threads (and the one being written), and keep the clicked thread in view.
  useEffect(() => {
    if (!editor) return;
    const open = new Set(comments.threads.filter((thread) => !thread.resolved).map(({ id }) => id));
    if (pendingThread) open.add(pendingThread.threadId);
    setAnchorState(editor, { open, active: activeThread });
  }, [editor, comments.threads, pendingThread, activeThread]);

  const replies = useAIReplies({ editor, act: comments.act, language, onNotice: showNotice, onNeedsConnection: needsAIConnection });
  const commentEdits = useCommentEdits({ editor, threads: comments.threads, act: comments.act, onNotice: showNotice });
  const chat = useAIChat({ editor, threads: comments.threads, title, abstract, authors, citationStyle, references, language, act: comments.act, onNotice: showNotice,
    onNeedsConnection: needsAIConnection });
  const aiReplies = useMemo(() => ({ ...replies, ...commentEdits }), [replies, commentEdits]);

  /** Clicking a card selects its thread and scrolls its passage into view, unless it is already in view. */
  const activateThread = useCallback((threadId: string) => {
    setActiveThread(threadId);
    const anchor = editor?.view.dom.querySelector(`[data-comment-thread="${threadId}"]`);
    if (!anchor) return;
    const area = canvas?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight };
    const { top, bottom } = anchor.getBoundingClientRect();
    if (top >= Math.max(area.top, 0) && bottom <= Math.min(area.bottom, window.innerHeight)) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    anchor.scrollIntoView({ block: "center", behavior: reduced ? "auto" : "smooth" });
  }, [editor, canvas]);

  const startComment = useCallback(() => {
    if (!editor || pendingThread) return;
    const anchor = anchorSelection(editor);
    if (!anchor) { setCommentNotice("Select the text you want to comment on."); return; }
    setCommentNotice("");
    setPendingThread(anchor);
    setActiveThread(anchor.threadId);
    if (!canvas || !railFits(canvas)) { setReferenceDialog(null); setPanel("comments"); }
  }, [editor, pendingThread, canvas]);

  function cancelComment() {
    if (editor && pendingThread) removeAnchor(editor, pendingThread.threadId);
    setPendingThread(null);
    setActiveThread(null);
  }

  async function createComment(body: string, author: string) {
    if (!pendingThread) return false;
    const created = await comments.act({ action: "create", threadId: pendingThread.threadId, commentId: newCommentId(),
      quote: pendingThread.quote, author, body });
    if (created) setPendingThread(null);
    return created;
  }

  function deleteThread(thread: CommentThread) {
    if (!window.confirm("Delete this comment thread and all of its replies?")) return;
    void comments.act({ action: "deleteThread", threadId: thread.id }).then((deleted) => {
      if (deleted && editor) removeAnchor(editor, thread.id);
    });
  }

  useEffect(() => {
    if (!editor) return;
    const storage = editor.storage.comment;
    storage.onAdd = startComment;
    storage.onActivate = setActiveThread;
    return () => { storage.onAdd = null; storage.onActivate = null; };
  }, [editor, startComment]);

  function openPanel(next: Panel | "references") {
    if (next === "references") { setPanel(null); setReferenceDialog("insert"); return; }
    setReferenceDialog(null);
    setPanel(next);
  }

  /** Sends the selection, the section around the cursor, or the whole manuscript to the default AI connection. */
  async function checkWithAI(level: "grammar" | "clarity", scope: AICheckScope = "selection-or-section") {
    if (!editor) return;
    if (aiCheck.current) {
      aiCheck.current.abort();
      return;
    }
    const controller = new AbortController();
    aiCheck.current = controller;
    setAIChecking(true);
    try {
      // A whole-manuscript check shows its progress, and its suggestions, in the AI suggestions panel.
      if (scope === "manuscript") openPanel("ai");
      const { count, what, source, where, usage } = await runAICheck(editor, { scope, language, level, signal: controller.signal,
        onProgress: (progress) => {
          setAIProgress(progress);
          showNotice(progress.message, 0);
        } });
      showNotice(`${count
        ? `${source} ${where} suggested ${count} change${count === 1 ? "" : "s"} in ${what}. Right-click a purple underline, or open AI → AI suggestions, to accept or ignore them.`
        : `${source} ${where} found nothing to change in ${what}.`} ${describeUsage(usage)}`, 12_000);
    } catch (error) {
      if (controller.signal.aborted) showNotice("AI check stopped.");
      else {
        showNotice(error instanceof Error ? error.message : "The AI check failed.", 12_000);
        if (error instanceof AICheckError && error.needsConnection) setShowAIConnections(true);
      }
    } finally {
      aiCheck.current = null;
      setAIChecking(false);
      setAIProgress(null);
    }
  }

  shortcuts.current = {
    cite: () => { setPanel(null); setReferenceDialog("insert"); },
    checkWithAI: () => void checkWithAI("grammar"),
    reviewWithAI: () => setShowAIReview(true),
    chatWithAI: () => openPanel("chat"),
  };

  const slashActions = useMemo(() => ({
    openFigure: () => setShowFigure(true),
    openReferences: () => { setPanel(null); setReferenceDialog("insert"); },
    openLink: () => setShowLink(true),
    openSymbols: () => setShowSymbols(true),
  }), []);
  const run = () => editor?.chain().focus();
  const block = editor ? blockStyle(editor) : "paragraph";
  const hasAppendix = editor ? appendixPosition(editor.state.doc) >= 0 : false;
  const menus: Menu[] = [
    { label: "File", items: [
      { label: live ? "Save manuscript" : "Save", shortcut: `${mod}S`, disabled: !canSave, onSelect: () => void save() },
      { label: "Save project", disabled: !editor || saving || projectBusy || !projectFileReady || !liveReady, onSelect: () => void saveProject() },
      ...(window.sciDoc ? [{ label: "Save As…", shortcut: `${mod}Shift+S`, disabled: !editor || saving || projectBusy || !projectFileReady || !liveReady, onSelect: () => void saveAs() }] : []),
      { label: "New manuscript", disabled: dirty || saving || projectBusy, onSelect: () => void newManuscript() },
      { label: "Open project…", disabled: dirty || saving || projectBusy, onSelect: () => void chooseProject() },
      { label: "Open recent…", disabled: dirty || saving || projectBusy, onSelect: () => setShowRecent(true) },
      { separator: true },
      { heading: dirty && !autosave ? "Export (save first)" : "Export" },
      { label: "Word (DOCX)", disabled: !canExport, onSelect: () => void downloadExport("docx") },
      { label: "LaTeX (ZIP)", disabled: !canExport, onSelect: () => void downloadExport("latex") },
      { label: "PDF", disabled: !canExport, onSelect: () => void downloadExport("pdf") },
      { separator: true },
      { label: "Version history", onSelect: () => openPanel("versions") },
      { label: "Journal profiles", onSelect: () => openPanel("profiles") },
      { separator: true },
      { label: "Print", shortcut: `${mod}P`, onSelect: () => window.print() },
    ] },
    { label: "Edit", items: [
      { label: "Undo", shortcut: `${mod}Z`, disabled: !editor?.can().undo(), onSelect: () => run()?.undo().run() },
      { label: "Redo", shortcut: `${mod}Y`, disabled: !editor?.can().redo(), onSelect: () => run()?.redo().run() },
      { separator: true },
      { label: "Select all", shortcut: `${mod}A`, onSelect: () => run()?.selectAll().run() },
      { separator: true },
      { label: "Find", shortcut: `${mod}F`, onSelect: () => setFindMode((mode) => mode ?? "find") },
      { label: "Find and replace", shortcut: `${mod}H`, onSelect: () => setFindMode("replace") },
      { separator: true },
      { label: "Clear formatting", shortcut: `${mod}\\`, onSelect: () => run()?.unsetAllMarks().run() },
    ] },
    { label: "View", items: [
      { label: "Outline", checked: view.outline, onSelect: () => updateView({ outline: !view.outline }) },
      { label: "Focus mode", shortcut: `${mod}Shift+F`, checked: focusMode, onSelect: () => setFocusMode((value) => !value) },
      { label: "Comments", checked: panel === "comments", onSelect: () => panel === "comments" ? setPanel(null) : openPanel("comments") },
      { separator: true },
      { label: "Page layout", checked: !view.pageless, onSelect: () => updateView({ pageless: false }) },
      { label: "Pageless", checked: view.pageless, onSelect: () => updateView({ pageless: true }) },
      { separator: true },
      { label: "Zoom in", disabled: view.zoom >= 200, onSelect: () => zoomBy(1) },
      { label: "Zoom out", disabled: view.zoom <= 50, onSelect: () => zoomBy(-1) },
      { label: "Actual size", checked: view.zoom === 100, onSelect: () => updateView({ zoom: 100 }) },
      { separator: true },
      { heading: "Theme" },
      { label: "System theme", checked: view.theme === "system", onSelect: () => updateView({ theme: "system" }) },
      { label: "Light theme", checked: view.theme === "light", onSelect: () => updateView({ theme: "light" }) },
      { label: "Dark theme", checked: view.theme === "dark", onSelect: () => updateView({ theme: "dark" }) },
    ] },
    { label: "Insert", items: [
      { label: "Citation…", shortcut: `${mod}Alt+C`, onSelect: () => openPanel("references") },
      { label: "Comment", shortcut: `${mod}Alt+M`, onSelect: startComment },
      { label: "Link…", shortcut: `${mod}K`, onSelect: () => setShowLink(true) },
      { separator: true },
      { label: "Equation", onSelect: () => run()?.insertContent({ type: "equation" }).run() },
      { label: "Inline math…", onSelect: () => editInlineMath() },
      { label: "Footnote", shortcut: `${mod}Alt+F`, onSelect: () => editor && insertFootnote(editor) },
      { label: "Table", onSelect: () => run()?.insertTable({ rows: 2, cols: 2 }).run() },
      { label: "Figure…", onSelect: () => setShowFigure(true) },
      { label: "Special character…", onSelect: () => setShowSymbols(true) },
      { separator: true },
      { label: "Code block", onSelect: () => run()?.setCodeBlock().run() },
      { label: "Horizontal line", onSelect: () => run()?.setHorizontalRule().run() },
      { separator: true },
      { label: "Appendix", description: hasAppendix ? "Already in this manuscript: go to it" : "Lettered sections after the references",
        onSelect: () => editor && insertAppendix(editor) },
    ] },
    { label: "Format", items: [
      { label: "Body text", shortcut: `${mod}Alt+0`, checked: block === "paragraph", onSelect: () => editor && setBlockStyle(editor, "paragraph") },
      ...([1, 2, 3] as const).map((level) => ({ label: `Heading ${level}`, shortcut: `${mod}Alt+${level}`,
        checked: block === `heading${level}`, onSelect: () => editor && setBlockStyle(editor, `heading${level}`) })),
      { separator: true },
      { label: "Bold", shortcut: `${mod}B`, onSelect: () => run()?.toggleBold().run() },
      { label: "Italic", shortcut: `${mod}I`, onSelect: () => run()?.toggleItalic().run() },
      { label: "Underline", shortcut: `${mod}U`, onSelect: () => run()?.toggleUnderline().run() },
      { label: "Strikethrough", shortcut: `${mod}Shift+S`, onSelect: () => run()?.toggleStrike().run() },
      { label: "Inline code", shortcut: `${mod}E`, onSelect: () => run()?.toggleCode().run() },
      { label: "Superscript", shortcut: `${mod}.`, onSelect: () => run()?.toggleMark("superscript").run() },
      { label: "Subscript", shortcut: `${mod},`, onSelect: () => run()?.toggleMark("subscript").run() },
      { separator: true },
      { label: "Quote", shortcut: `${mod}Shift+B`, onSelect: () => run()?.toggleBlockquote().run() },
      { label: "Bulleted list", shortcut: `${mod}Shift+8`, onSelect: () => run()?.toggleBulletList().run() },
      { label: "Numbered list", shortcut: `${mod}Shift+7`, onSelect: () => run()?.toggleOrderedList().run() },
      { separator: true },
      { label: "Highlight", shortcut: `${mod}Shift+H`, onSelect: () => run()?.toggleMark("highlight", { color: highlightColors[0][1] }).run() },
      { label: "Increase font size", shortcut: `${mod}Shift+>`, onSelect: () => editor && stepFontSize(editor, 1) },
      { label: "Decrease font size", shortcut: `${mod}Shift+<`, onSelect: () => editor && stepFontSize(editor, -1) },
      { label: "Clear formatting", shortcut: `${mod}\\`, onSelect: () => run()?.unsetAllMarks().run() },
    ] },
    { label: "References", items: [
      { label: "Reference library…", onSelect: () => openPanel("references") },
      { separator: true },
      { heading: "Citation style" },
      ...citationStyleSchema.options.map((style) => ({ label: citationStyleLabels[style], checked: citationStyle === style,
        onSelect: () => updateField("citationStyle", style) })),
    ] },
    { label: "Tools", items: [
      { label: "Check spelling and grammar", checked: view.proofing, onSelect: () => updateView({ proofing: !view.proofing }),
        description: proofingAvailable(language) ? "Underlines mistakes as you type, on this computer" : "Not available for this language" },
      ...(window.sciDoc ? [{ label: "Multilingual proofreading…", onSelect: () => setShowProofingInstall(true) }] : []),
      { label: "Document language…", description: documentLanguages(language).find(([tag]) => tag === language)?.[1] ?? language,
        onSelect: () => setShowLanguage(true) },
      { label: "Word count…", shortcut: `${mod}Shift+C`, onSelect: () => setShowWordCount(true) },
      { separator: true },
      ...(live ? [] : [{ label: "Open live draft", onSelect: () => window.open("?live=1", "_blank", "noopener") }]),
      { label: "Journal profiles", onSelect: () => openPanel("profiles") },
      { label: "Version history", onSelect: () => openPanel("versions") },
    ] },
    { label: "AI", items: [
      { heading: "Suggest edits" },
      ...(aiChecking ? [
        { label: "Stop AI check", shortcut: `${mod}Alt+K`, onSelect: () => void checkWithAI("grammar") },
      ] : [
        { label: "Check with AI", shortcut: `${mod}Alt+K`, description: "Spelling, grammar and punctuation in the selection or section",
          onSelect: () => void checkWithAI("grammar") },
        { label: "Check with AI, including clarity", description: "Also rewords awkward or unclear sentences", onSelect: () => void checkWithAI("clarity") },
        { label: "Check manuscript with AI…", description: "The whole text, with the cost shown first", onSelect: () => setShowAICheck(true) },
      ]),
      { label: "AI suggestions", checked: panel === "ai", description: "Accept or ignore them one by one, or all at once",
        onSelect: () => panel === "ai" ? setPanel(null) : openPanel("ai") },
      { label: "Clear AI suggestions", onSelect: () => editor && clearAISuggestions(editor) },
      { heading: "Comment on content" },
      { label: "Review with AI…", shortcut: `${mod}Alt+V`, description: "Comments on methods, argument, or what you ask",
        onSelect: () => setShowAIReview(true) },
      { heading: "Discuss" },
      { label: "Chat with AI", shortcut: `${mod}Alt+J`, checked: panel === "chat", description: "Ask about the manuscript; answers can suggest edits",
        onSelect: () => panel === "chat" ? setPanel(null) : openPanel("chat") },
      { separator: true },
      { label: "AI connections…", description: "Providers, models and keys", onSelect: () => setShowAIConnections(true) },
      { label: "AI usage in this document…", description: "Tokens and cost per model", onSelect: () => setShowAIUsage(true) },
    ] },
    { label: "Help", items: [
      ...(window.sciDoc ? [{ label: "Check for updates…", onSelect: () => void window.sciDoc?.checkUpdates() }] : []),
      { label: "Command palette", shortcut: `${mod}Shift+P`, onSelect: () => setShowPalette(true) },
      { label: "Keyboard shortcuts", shortcut: `${mod}/`, onSelect: () => setShowShortcuts(true) },
    ] },
  ];

  const status = conflict ? "Not saved: changed in another window"
    : saving || projectBusy ? "Saving…"
    : autosaveFailed ? "Not saved. Retrying…"
    : dirty ? live ? "Save manuscript to export" : "Unsaved changes"
    : diskOutdated ? "Project file needs saving" : "All changes saved";

  return (
    <div className={`app-shell${view.pageless ? " pageless" : ""}${view.outline ? "" : " outline-hidden"}${referenceDialog || panel ? " panel-open" : ""}${!referenceDialog && panel === "chat" ? " chat-open" : ""}${focusMode ? " focus-mode" : ""}`}>
      <header className="app-bar">
        <span className="app-logo" aria-hidden="true"><Icon name="logo" size={22} /></span>
        <div className="app-bar-main">
          <div className="app-bar-title">
            <h1><button type="button" className="document-title" title="Edit title" onClick={() => titleField.current?.focus()}>
              {title || "Untitled manuscript"}</button></h1>
            <span className={`draft-status${dirty ? " is-dirty" : ""}${conflict || autosaveFailed ? " is-error" : ""}`} aria-live="polite">{status}</span>
            {recoveryStatus && <span className="recovery-indicator" role="status">{recoveryStatus}</span>}
          </div>
          <MenuBar menus={menus} />
        </div>
        <div className="app-bar-actions">
          {focusMode && <button type="button" className="focus-exit" onClick={() => setFocusMode(false)} title={`Exit focus mode (${mod}Shift+F)`}>
            Exit focus mode</button>}
          <div className={`workspace-status${live ? " is-live" : ""}`} role="status">{workspaceStatus}</div>
          {!live && <a className="live-link" href="?live=1" target="_blank" rel="noopener"><Icon name="live" /><span>Open live draft</span></a>}
          <button type="button" className="save-button" disabled={!canSave} onClick={() => void save()}>
            {live ? "Save manuscript" : "Save"}
          </button>
        </div>
      </header>
      {editor && <Toolbar editor={editor} disabled={saving && !autosave} citationStyle={citationStyle}
        onCitationStyle={(style) => updateField("citationStyle", style)} openReferences={() => openPanel("references")}
        openFigure={() => setShowFigure(true)} openLink={() => setShowLink(true)}
        openComments={() => panel === "comments" ? setPanel(null) : openPanel("comments")} commentCount={comments.threads.filter((thread) => !thread.resolved).length} />}
      {(saveError || exportError || projectError || projectStatus || commentNotice || editorNotice || (comments.error && panel !== "comments") || recovery || exporting || conflict) && <div className="notices">
        {conflict && <div className="notice error conflict-banner" role="alert">
          <span>Another window saved a newer version of this manuscript, so your recent edits here are not saved.</span>
          <button type="button" onClick={reloadSavedVersion}>Discard my edits and reload</button>
          <button type="button" onClick={() => void keepMyVersion()}>Replace it with my version</button>
        </div>}
        {saveError && <p role="alert" className="notice error">{saveError}</p>}
        {exportError && <p role="alert" className="notice error">{exportError}</p>}
        {projectError && <p role="alert" className="notice error">{projectError}</p>}
        {projectStatus && <p role="status" className="notice">{projectStatus}</p>}
        {commentNotice && <p role="status" className="notice">{commentNotice}</p>}
        {editorNotice && <p role="status" className="notice">{editorNotice}</p>}
        {comments.error && panel !== "comments" && <p role="alert" className="notice error">{comments.error}</p>}
        {exporting && <p role="status" className="notice">Exporting…</p>}
        {recovery && <div className="notice recovery-banner" role="status">
          <span>A recovery copy from {new Date(recovery.savedAt).toLocaleString()} is available.</span>
          <button type="button" onClick={restoreRecovery}>Restore draft</button>
          <button type="button" onClick={discardRecovery}>Discard draft</button>
        </div>}
      </div>}
      {/* The table toolbar floats over the page, so clicking into a table doesn't move the text under the pointer. */}
      {editor && <div className="table-toolbar-slot"><TableToolbar editor={editor} /></div>}
      <div className="workspace-body">
        {view.outline && <aside className="outline-panel" aria-label="Workspace navigation">
          <div className="panel-title">
            <span>Outline</span>
            <button type="button" className="icon-button" aria-label="Hide outline" title="Hide outline" onClick={() => updateView({ outline: false })}>
              <Icon name="close" size={14} />
            </button>
          </div>
          {editor && <Outline editor={editor} disabled={saving} />}
        </aside>}
        <main className="canvas" aria-label="Manuscript editor" ref={setCanvas}>
          {editor && findMode && <FindBar editor={editor} replace={findMode === "replace"} onClose={() => setFindMode(null)} />}
          <article className="page" lang={language} style={{ "--zoom": view.zoom / 100 } as CSSProperties}>
            <fieldset className="document-header" aria-label="Manuscript details" disabled={saving}>
              <label className="title-field"><span>Title</span><textarea ref={titleField} rows={1} placeholder="Untitled manuscript" value={title}
                onChange={(event) => updateField("title", event.target.value)}
                onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); editor?.commands.focus("start"); } }} /></label>
              <AuthorsField value={authors} disabled={saving} onChange={(value) => updateField("authors", value)} />
              <label className="abstract-field"><span>Abstract</span><textarea rows={2} placeholder="Summarize the study in one paragraph…" value={abstract}
                onChange={(event) => updateField("abstract", event.target.value)} /></label>
            </fieldset>
            <CitationEdit.Provider value={(target) => { setPanel(null); setReferenceDialog(target); }}>
              <EditorContent className="paper" editor={editor} />
            </CitationEdit.Provider>
            {editor && <Bibliography editor={editor} />}
          </article>
          {editor && canvas && <BlockHandle editor={editor} canvas={canvas} />}
          {editor && canvas && <TableHandles editor={editor} canvas={canvas} />}
          {editor && canvas && panel !== "comments" && <CommentRail editor={editor} canvas={canvas} threads={comments.threads}
            pending={pendingThread} active={activeThread} act={comments.act} onActivate={activateThread} onDelete={deleteThread} ai={aiReplies}
            newThread={pendingThread && <NewThreadCard pending={pendingThread} onCreate={createComment} onCancel={cancelComment} />} />}
        </main>
      </div>
      {editor && <StatusBar editor={editor} view={view} onView={updateView} zoomBy={zoomBy} onWordCount={() => setShowWordCount(true)} />}
      <input ref={projectPicker} type="file" accept=".scidoc" hidden onChange={(event) => {
        void openProject(event.target.files?.[0]);
        event.target.value = "";
      }} />
      {editor && referenceDialog && <ReferenceLibrary editor={editor} references={references} onImport={addReferences} onRemove={removeReference} onUpdate={updateReference}
        target={referenceDialog === "insert" ? undefined : referenceDialog} onClose={() => setReferenceDialog(null)} />}
      {panel === "versions" && <Versions etag={etag} canSave={!dirty && !saving} onClose={() => { setPanel(null); setProjectStatus(""); }} />}
      {panel === "profiles" && <Profiles onClose={() => { setPanel(null); setProjectStatus(""); }} />}
      {editor && panel === "comments" && <CommentsPanel editor={editor} threads={comments.threads} error={comments.error}
        pending={pendingThread} act={comments.act} active={activeThread} onActivate={activateThread} onDelete={deleteThread} ai={aiReplies}
        newThread={pendingThread && <NewThreadCard pending={pendingThread} onCreate={createComment} onCancel={cancelComment} />}
        onClose={() => setPanel(null)} />}
      {editor && panel === "ai" && <AISuggestionsPanel editor={editor} progress={aiProgress}
        onStop={() => aiCheck.current?.abort()} onClose={() => setPanel(null)}
        onOpenComment={(threadId) => {
          activateThread(threadId);
          if (!canvas || !railFits(canvas)) openPanel("comments");
          else setPanel(null);
        }} />}
      {editor && panel === "chat" && <ChatPanel editor={editor} chat={chat}
        onClose={() => setPanel(null)} onConnections={() => setShowAIConnections(true)} />}
      {editor && showAICheck && <AICheckDialog editor={editor} onClose={() => setShowAICheck(false)}
        onStart={(level) => void checkWithAI(level, "manuscript")}
        onNeedsConnection={() => { showNotice("Add an AI connection first."); setShowAIConnections(true); }} />}
      {editor && showAIReview && <AIReviewDialog editor={editor} language={language} abstract={abstract} act={comments.act}
        onClose={() => setShowAIReview(false)}
        onDone={({ count, message, firstThread }) => {
          showNotice(message, 12_000);
          if (!count) return;
          setActiveThread(firstThread);
          // Without room beside the page, the comments open in the panel.
          if (!canvas || !railFits(canvas)) openPanel("comments");
        }}
        onNeedsConnection={() => { showNotice("Add an AI connection first."); setShowAIConnections(true); }} />}
      {showLanguage && <LanguageDialog language={language} onChange={(tag) => updateField("language", tag)} onClose={() => setShowLanguage(false)} />}
      {editor && showFigure && <FigureDialog editor={editor} onClose={() => setShowFigure(false)} />}
      {editor && showLink && <LinkDialog editor={editor} onClose={() => setShowLink(false)} />}
      {showProofingInstall && <ProofingInstall onClose={() => setShowProofingInstall(false)} />}
      {showShortcuts && <ShortcutsDialog onClose={() => setShowShortcuts(false)} />}
      {editor && showWordCount && <WordCountDialog editor={editor} abstract={abstract} onClose={() => setShowWordCount(false)} />}
      {showAIConnections && <AIConnectionsDialog onClose={() => setShowAIConnections(false)} />}
      {showAIUsage && <AIUsageDialog onClose={() => setShowAIUsage(false)} />}
      {editor && <InlineMathDialog editor={editor} />}
      {editor && showSymbols && <SymbolsDialog editor={editor} onClose={() => setShowSymbols(false)} />}
      {editor && canvas && <SelectionMenu editor={editor} scrollTarget={canvas} openLink={() => setShowLink(true)}
        openReferences={() => openPanel("references")} addComment={startComment} />}
      {editor && canvas && <LinkCard editor={editor} scrollTarget={canvas} openLink={() => setShowLink(true)} />}
      {editor && <SlashMenu editor={editor} actions={slashActions} />}
      {editor && <EditorContextMenu editor={editor} openLink={() => setShowLink(true)} addComment={startComment}
        openReferences={() => openPanel("references")} onNotice={(message) => showNotice(message)}
        checkWithAI={aiChecking ? undefined : () => void checkWithAI("grammar")} />}
      {showPalette && <CommandPalette menus={menus} onClose={() => { setShowPalette(false); }} />}
      {showRecent && <RecentProjects onClose={() => setShowRecent(false)} />}
    </div>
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
  const ready = loaded && (!liveRequested || live?.synced);
  return (
    <>
      {!ready && <header className="app-bar loading-bar">
        <span className="app-logo" aria-hidden="true"><Icon name="logo" size={22} /></span>
        <span className="brand">SciDoc</span>
        <div className="workspace-status" role="status">{status}</div>
      </header>}
      {loadError && <main className="load-message"><p role="alert">Could not open the manuscript. Check the workspace and reload this page.</p></main>}
      {live?.error && <main className="load-message"><p role="alert">{live.error}</p></main>}
      {ready && <ManuscriptEditor initial={loaded} live={live} workspaceStatus={status} />}
    </>
  );
}
