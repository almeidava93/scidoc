import { ProofingInstall } from "./shell/ProofingInstall.tsx";
import { storage } from "./storage.ts";
import { createPortal } from "react-dom";
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EditorContent, useEditor, useEditorState, type Editor } from "@tiptap/react";
import type { Transaction } from "@tiptap/pm/state";
import Collaboration, { isChangeOrigin } from "@tiptap/extension-collaboration";
import DOMPurify from "dompurify";
import type { YMapEvent } from "yjs";
import { citationStyleSchema, currentSchemaVersion, languageTag, type ManuscriptSnapshot, parseAuthors, type Reference } from "../../shared/manuscript.ts";
import { documentLanguages } from "./shell/languages.ts";
import { editInlineMath, InlineMathDialog, insertFootnote } from "./shell/scientific.tsx";
import { liveBody, liveDraft } from "../../shared/live-draft.ts";
import type { Target } from "../../shared/structure.ts";
import { CitationEdit, citationCounts, type CitationTarget, OpenNote, removeCitationsOf } from "./CitationNode.tsx";
import { getBibliography, updateCitationPreview } from "./citation-preview.ts";
import { Outline } from "./Outline.tsx";
import { ReferenceLibrary } from "./ReferenceLibrary.tsx";
import { duplicateReference } from "./references.ts";
import { appendixPosition, bibliographySlot, getTargets, insertAppendix } from "./structure.ts";
import { editorKeys, manuscriptEditorExtensions as extensions } from "./editor-extensions.ts";
import { liveNotesSignal, useReferenceNotes } from "./reference-notes.ts";
import { newNote, type ReferenceNote } from "../../shared/reference-notes.ts";
import { changeNote } from "./note-suggestions.ts";
import { newerProject } from "../../shared/project.ts";
import { type ActiveNote, NoteList, type NoteRequest, ReferenceNotesView, ViewSwitch } from "./ReferenceNotesView.tsx";
import { type LiveSession, useLiveSession } from "./live-session.ts";
import { Versions } from "./Versions.tsx";
import { FigureDialog } from "./FigureDialog.tsx";
import { Profiles } from "./Profiles.tsx";
import type { ProfileSet } from "../../server/workspace-files.ts";
import { type DocumentStyle, styleVariables } from "../../shared/document-style.ts";
import { projectFile, rememberProjectFile, type ProjectFileHandle } from "./project-file.ts";
import { AuthorsField } from "./shell/AuthorsField.tsx";
import { highlightColors, stepFontSize } from "./shell/TextFormatting.tsx";
import { Icon, Logo } from "./shell/Icon.tsx";
import { LinkDialog } from "./shell/LinkDialog.tsx";
import { MarginFilters, MarginRail, pageBesideMargin, useMarginFits } from "./shell/MarginRail.tsx";
import { MainMenu, type Menu, MenuButton, type MenuItem, mod } from "./shell/MenuBar.tsx";
import { applyTheme, useViewPreferences } from "./shell/preferences.ts";
import { CommandPalette } from "./shell/CommandPalette.tsx";
import { EditorContextMenu } from "./shell/ContextMenu.tsx";
import { libraryWords, personalWords, proofingAvailable } from "./shell/proofing.ts";
import { BlockHandle } from "./shell/BlockHandle.tsx";
import { TableHandles } from "./shell/TableHandles.tsx";
import { RecentProjects, switchProject } from "./shell/RecentProjects.tsx";
import { ShortcutsDialog } from "./shell/ShortcutsDialog.tsx";
import { WordCountDialog } from "./shell/WordCountDialog.tsx";
import { AIConnectionsDialog } from "./shell/AIConnections.tsx";
import { AIUsageDialog } from "./shell/AIUsage.tsx";
import { DictationDialog } from "./shell/DictationDialog.tsx";
import { LanguageDialog } from "./shell/LanguageDialog.tsx";
import { useAIReplies, useCommentEdits } from "./shell/aiReview.ts";
import { type ChatNote, useAIChat } from "./shell/aiChat.ts";
import { ChatPanel, type ChatRequest } from "./shell/ChatPanel.tsx";
import { StatusBar } from "./shell/StatusBar.tsx";
import { blockStyle, citationStyleLabels, setBlockStyle, Toolbar } from "./shell/Toolbar.tsx";
import { LinkCard, SelectionMenu } from "./shell/EditorMenus.tsx";
import { anchorSelection, liveCommentsSignal, newCommentId, removeAnchor, setAnchorState, useComments } from "./shell/comments.ts";
import { CommentsPanel, NewThreadCard, type PendingThread } from "./shell/CommentsUI.tsx";
import { type CommentThread, mentionsAI } from "../../shared/comments.ts";
import { FindBar } from "./shell/FindBar.tsx";
import { SlashMenu } from "./shell/SlashMenu.tsx";
import { SymbolsDialog } from "./shell/SymbolsDialog.tsx";
import { TableToolbar } from "./shell/TableToolbar.tsx";
import { FieldSuggestions } from "./shell/FieldSuggestionCards.tsx";
import { connectFields, fieldChanged } from "./shell/fieldSuggestions.ts";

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

const noTargets: Target[] = [];

const noteAbout = (notes: ReferenceNote[], reference: Reference) => notes.find(({ referenceId }) => referenceId === reference.id)
  ?? notes.find((note) => duplicateReference([reference], note.reference));

type Panel = "versions" | "profiles" | "comments" | "chat";

function ManuscriptEditor({ initial, live, workspaceStatus }: { initial: LoadedManuscript; live?: LiveSession; workspaceStatus: string }) {
  const [etag, setEtag] = useState(initial.etag);
  const [title, setTitle] = useState(initial.snapshot.metadata.title);
  // Authors are kept as JSON text, the form a live draft stores them in (see parseAuthors).
  const [authors, setAuthors] = useState(JSON.stringify(initial.snapshot.metadata.authors));
  const [abstract, setAbstract] = useState(initial.snapshot.metadata.abstract);
  const [references, setReferences] = useState(initial.snapshot.references);
  const [citationStyle, setCitationStyle] = useState(initial.snapshot.citationStyle ?? "apa");
  const [language, setLanguage] = useState(initial.snapshot.metadata.language);
  const [referenceDialog, setReferenceDialog] = useState<CitationTarget | "insert" | "note" | null>(null);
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
  /** What a shortcut asked of the chat, until the panel has done it. */
  const [chatRequest, setChatRequest] = useState<ChatRequest | null>(null);
  const [showFigure, setShowFigure] = useState(false);
  const [showLink, setShowLink] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [showWordCount, setShowWordCount] = useState(false);
  const [showAIConnections, setShowAIConnections] = useState(false);
  const [showAIUsage, setShowAIUsage] = useState(false);
  const [showDictation, setShowDictation] = useState(false);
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
  const [showProofingInstall, setShowProofingInstall] = useState(false);
  const [showLanguage, setShowLanguage] = useState(false);
  /** Shortcuts the editor handles call the latest actions, not the ones from when it was created. */
  const shortcuts = useRef({ cite: () => {}, chatWithAI: () => {}, dictate: () => {}, notes: () => {} });

  // Ctrl+Alt+C cites, Ctrl+Alt+R switches to the reference notes and back, Ctrl+Alt+J opens the AI chat and Ctrl+Alt+V starts or ends dictating to it, wherever the focus
  // is (after using a menu, say), unless a dialog is open. AltGr (Ctrl+Alt on Windows) still types its letter, such as ć.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || !event.altKey || event.shiftKey || event.getModifierState("AltGraph")) return;
      const action = { KeyC: shortcuts.current.cite, KeyJ: shortcuts.current.chatWithAI, KeyV: shortcuts.current.dictate, KeyR: shortcuts.current.notes }[event.code];
      if (!action || window.document.querySelector("dialog:modal")) return;
      // Caught before the editor, whose code block also claims Ctrl+Alt+C.
      event.preventDefault();
      event.stopPropagation();
      // Holding the keys down does it once.
      if (!event.repeat) action();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);
  const [canvas, setCanvas] = useState<HTMLElement | null>(null);
  /** The selected profile's document style, or the one being tried in the profiles panel. */
  const [documentStyle, setDocumentStyle] = useState<DocumentStyle>();
  const [profiles, setProfiles] = useState<{ set: ProfileSet; etag: string }>();
  const editingProfiles = panel === "profiles";
  // Read the saved style at the start and whenever the profiles panel closes, saved or not.
  useEffect(() => {
    if (editingProfiles) return;
    const controller = new AbortController();
    fetch("/api/profiles", { signal: controller.signal }).then(async (response) => {
      if (!response.ok) return;
      const set = await response.json() as ProfileSet;
      setProfiles({ set, etag: response.headers.get("ETag") ?? "" });
      setDocumentStyle(set.profiles.find((profile) => profile.id === set.selected)?.settings.style);
    }).catch(() => {});
    return () => controller.abort();
  }, [editingProfiles]);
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
  const notes = useReferenceNotes(document, references);
  /** Whether the reference notes show instead of the manuscript. Once opened they stay, with their undo history. */
  const [showingNotes, setShowingNotes] = useState(false);
  const [notesOpened, setNotesOpened] = useState(false);
  const [activeNote, setActiveNote] = useState<ActiveNote | null>(null);
  const [noteRequest, setNoteRequest] = useState<NoteRequest | null>(null);
  const [notesCanvas, setNotesCanvas] = useState<HTMLElement | null>(null);
  const noteSearch = useRef<HTMLInputElement>(null);
  const [foundNotes, setFoundNotes] = useState<string[] | null>(null);
  /** Counts edits to notes, to tell whether one came while the project file was being written. */
  const noteEdits = useRef(0);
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
        if (extension.name === "uniqueID") return extension.configure({ filterTransaction: (transaction: Transaction) => !isChangeOrigin(transaction) });
        return extension;
      }),
      Collaboration.configure({ document, field: liveBody }),
    ] : extensions,
    content: document ? undefined : initial.snapshot.document,
    onUpdate: markDirty,
    editorProps: {
      handleKeyDown: editorKeys(() => setShowLink(true)),
      // The line being written stays clear of the dock.
      scrollThreshold: { top: 0, right: 0, bottom: 90, left: 0 },
      scrollMargin: { top: 5, right: 5, bottom: 110, left: 5 },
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
      if (event && [...event.keysChanged].every((key) => key === "savedVersion" || key === liveCommentsSignal || key === liveNotesSignal)) return;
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

  // The AI's suggestions for the title and abstract read and change them here, and follow every change to them.
  const fieldValues = useRef({ title, abstract });
  fieldValues.current = { title, abstract };
  const latestUpdate = useRef(updateField);
  latestUpdate.current = updateField;
  useEffect(() => {
    connectFields({
      read: (field) => fieldValues.current[field as "title" | "abstract"] ?? "",
      write: (field, value) => {
        if (field !== "title" && field !== "abstract") return;
        fieldValues.current = { ...fieldValues.current, [field]: value };
        latestUpdate.current(field, value);
      },
      changed: () => { if (editor && !editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta("fieldSuggestions", true).setMeta("addToHistory", false)); },
    });
    return () => connectFields(null);
  }, [editor]);
  useEffect(() => fieldChanged("title", title), [title]);
  useEffect(() => fieldChanged("abstract", abstract), [abstract]);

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

  /** The manuscript or a note has edits that are not saved yet. */
  const unsaved = dirty || notes.pending;

  /**
   * Saves the manuscript. An automatic save only writes `manuscript.json` and never locks the editor;
   * a save the user asks for (Ctrl+S, Save) also updates a linked .scidoc project file.
   */
  async function save({ auto = false, baseEtag }: { auto?: boolean; baseEtag?: string } = {}): Promise<boolean> {
    // Notes save on their own; saving by hand saves them now too.
    if (!auto) void notes.flush();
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

  /** Switches the style that exports and the editor follow. */
  async function chooseProfile(id: string) {
    if (!profiles || profiles.set.selected === id) return;
    setExportError("");
    try {
      const response = await fetch("/api/profiles", { method: "PUT", headers: { "Content-Type": "application/json", "If-Match": profiles.etag },
        body: JSON.stringify({ ...profiles.set, selected: id }) });
      const set = await response.json();
      if (!response.ok) throw new Error(set.error ?? "Could not switch the style.");
      setProfiles({ set, etag: response.headers.get("ETag") ?? "" });
      setDocumentStyle((set as ProfileSet).profiles.find((profile) => profile.id === id)?.settings.style);
    } catch (error) {
      setExportError(error instanceof Error ? error.message : "Could not switch the style.");
    }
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
      const warnings = response.headers.get("X-SciDoc-Warnings");
      if (warnings) setExportError(`The PDF was exported, but check it. ${decodeURIComponent(warnings)}`);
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
      if (!await notes.flush()) throw new Error("A reference note could not be saved, so the project file was not updated.");
      const edits = noteEdits.current;
      const response = await fetch("/api/project?save=1", { method: "POST" });
      if (!response.ok) throw new Error((await response.json()).error ?? "Could not package the project.");
      if (window.sciDoc) {
        const name = await window.sciDoc.writeFile(saveAs ? "as" : "save", initial.workspaceId, new Uint8Array(await response.arrayBuffer()));
        if (!name) return false;
        desktopLink.current = name;
        setProjectStatus(`Saved to ${name}.`);
        setDiskOutdated(noteEdits.current !== edits);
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
      setDiskOutdated(noteEdits.current !== edits);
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
    if (!file || unsaved || projectBusy) return;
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
    if (!window.sciDoc || unsaved || saving || projectBusy || live || !projectFileReady) return;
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
    if (!window.sciDoc || !projectFileReady || live || unsaved || saving || projectBusy) return;
    const check = () => void openRef.current(true);
    check();
    return window.sciDoc.onOpen(check);
  }, [projectFileReady, live, unsaved, saving, projectBusy]);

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
  /** Among the notes, finding filters them all, while replacing works in the note with the cursor. */
  function find(mode: "find" | "replace") {
    if (showingNotes && (mode === "find" || !activeNote)) noteSearch.current?.focus();
    else setFindMode((current) => mode === "find" ? current ?? "find" : "replace");
  }
  const findRef = useRef(find);
  findRef.current = find;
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
      if (key === "f" && !event.shiftKey) { event.preventDefault(); findRef.current("find"); }
      if (key === "h" && !event.shiftKey) { event.preventDefault(); findRef.current("replace"); }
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
    if (!notes.pending && (window.sciDoc ? !(saving || (live ? live.pending : dirty)) : live || !dirty)) return;
    const warn = (event: BeforeUnloadEvent) => { if (!leaving.current) event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [live, dirty, saving, notes.pending]);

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
  // Notes are private until the author says otherwise, for this document and on this computer.
  const sharingKey = `scidoc-ai-notes:${initial.workspaceId}`;
  const [notesShared, setNotesShared] = useState(() => storage.getItem(sharingKey) === "yes");
  function shareNotes(shared: boolean) {
    if (shared) storage.setItem(sharingKey, "yes");
    else storage.removeItem(sharingKey);
    setNotesShared(shared);
  }
  const chat = useAIChat({ editor, threads: comments.threads, title, abstract, authors, citationStyle, references, language, act: comments.act, onNotice: showNotice,
    onNeedsConnection: needsAIConnection, notes: { shared: notesShared, read: async () => {
      // What was typed a moment ago is saved first, so the model reads the notes as they are now.
      await notes.flush();
      return (await notes.load() ?? notes.notes).map((note) => {
        const entry = notes.entries.get(note.id);
        return { note, reference: entry ?? note.reference, inLibrary: Boolean(entry) };
      });
    }, on: async (reference) => {
      await notes.flush();
      return noteAbout(await notes.load() ?? notes.notes, reference)?.document ?? null;
    } } });

  /** Puts a note the chat suggested in the reference notes. Answers whether it did. */
  async function acceptNote(suggested: ChatNote) {
    const saved = await notes.flush();
    const all = saved ? await notes.load() : null;
    if (!all) { showNotice("Could not add the note. Try again."); return false; }
    const reference = duplicateReference(references, suggested.reference) ?? suggested.reference;
    const current = noteAbout(all, reference);
    const text = changeNote(current?.document ?? null, suggested);
    if (!text) { showNotice("The passage this changes is no longer in the note."); return false; }
    if (current) {
      const result = await notes.save(current.id, current.revision, text);
      if (!("note" in result)) { showNotice("Could not change the note. Try again."); return false; }
      notes.saved(result.note);
    } else if (!await notes.act({ action: "restore", note: { ...newNote(newCommentId(), reference), document: text } })) {
      showNotice("Could not add the note. Try again.");
      return false;
    }
    noteChanged();
    return true;
  }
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

  const besideMargin = pageBesideMargin(view.pageless, documentStyle);
  const marginFits = useMarginFits(canvas, besideMargin * view.zoom / 100) && !focusMode;
  const commentsBeside = marginFits && view.margin.comments;
  const editCitation = useCallback((target: CitationTarget) => { setPanel(null); setReferenceDialog(target); }, []);
  const startComment = useCallback(() => {
    if (!editor || pendingThread) return;
    const anchor = anchorSelection(editor);
    if (!anchor) { setCommentNotice("Select the text you want to comment on."); return; }
    setCommentNotice("");
    setPendingThread(anchor);
    setActiveThread(anchor.threadId);
    if (!commentsBeside) { setReferenceDialog(null); setPanel("comments"); }
  }, [editor, pendingThread, commentsBeside]);

  function cancelComment() {
    if (editor && pendingThread) removeAnchor(editor, pendingThread.threadId);
    setPendingThread(null);
    setActiveThread(null);
  }

  async function createComment(body: string, author: string) {
    if (!pendingThread) return false;
    const { threadId, quote } = pendingThread;
    const created = await comments.act({ action: "create", threadId, commentId: newCommentId(), quote, author, body });
    if (created) {
      setPendingThread(null);
      // "@ai" asks the AI to answer in the new thread: it reads the comment as the latest message.
      if (mentionsAI(body)) {
        setActiveThread(threadId);
        aiReplies.ask({ id: threadId, quote, createdAt: new Date().toISOString(), resolved: false, comments: [] }, { author, body });
      }
    }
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

  const activeNoteChanged = useCallback((note: ActiveNote | null, id: string) => {
    // A note that goes away gives up its place, unless another has taken it.
    setActiveNote((current) => note ? current?.editor === note.editor ? current : note : current?.id === id ? null : current);
  }, []);
  const noteChanged = useCallback(() => {
    noteEdits.current += 1;
    if (desktopLink.current || projectHandle.current || unlinkedProject) setDiskOutdated(true);
    setProjectStatus("");
  }, [unlinkedProject]);

  /** Shows the reference notes or the manuscript. Comments and the chat are about the manuscript's text. */
  function showNotes(show: boolean) {
    if (show === showingNotes) return;
    setShowingNotes(show);
    if (show) setNotesOpened(true);
    setFindMode(null);
    setReferenceDialog(null);
    if (show && (panel === "comments" || panel === "chat")) setPanel(null);
  }

  function toggleNotes() {
    showNotes(!showingNotes);
    // The shortcut leaves the keyboard ready to write, where the cursor was.
    const next = showingNotes ? editor : activeNote?.editor;
    window.requestAnimationFrame(() => {
      if (next && !next.isDestroyed) next.commands.focus(undefined, { scrollIntoView: false });
      else if (!showingNotes) window.document.querySelector<HTMLElement>(".notes-canvas")?.focus();
    });
  }

  function goToNote(id: string) {
    showNotes(true);
    setNoteRequest((current) => ({ id, count: (current?.count ?? 0) + 1 }));
  }

  /** Opens the note on a reference, starting it if there is none. */
  async function openNote(reference: Reference) {
    let id = notes.noted.get(reference.id);
    if (!id) {
      const all = await notes.act({ action: "create", id: newCommentId(), reference });
      id = all?.find(({ referenceId }) => referenceId === reference.id)?.id;
      if (!id) { showNotice("Could not start the note. Try again."); return; }
      noteChanged();
    }
    setReferenceDialog(null);
    goToNote(id);
  }
  const openNoteRef = useRef(openNote);
  openNoteRef.current = openNote;
  const noteLinks = useMemo(() => ({ noted: notes.noted, open: (reference: Reference) => void openNoteRef.current(reference) }), [notes.noted]);

  /** Follows a cross-reference in a note to its place in the manuscript. */
  function openTarget(href: string) {
    showNotes(false);
    window.requestAnimationFrame(() => window.document.getElementById(decodeURIComponent(href.slice(1)))?.scrollIntoView({ block: "start" }));
  }

  function addReferenceNote() { setPanel(null); setReferenceDialog("note"); }

  // Without their positions, which move with every key typed in the manuscript and mean nothing in a note.
  const noteTargets = useEditorState({ editor, selector: ({ editor }) => editor ? getTargets(editor).map((target) => ({ ...target, pos: 0 })) : noTargets }) ?? noTargets;
  const citations = useEditorState({ editor, selector: ({ editor }) => editor ? citationCounts(editor.state.doc) : {} }) ?? {};
  const noteSettings = useMemo(() => ({ references, citationStyle, targets: noteTargets,
    proofing: { enabled: view.proofing, language, words: knownWords } }), [references, citationStyle, noteTargets, view.proofing, language, knownWords]);
  /** The text being written: the manuscript, or the note with the cursor while the notes show. */
  const noteEditor = activeNote && !activeNote.editor.isDestroyed ? activeNote.editor : null;
  const writing = showingNotes ? noteEditor : editor;
  const writingIn = showingNotes ? activeNote?.id : "manuscript";
  const writingCanvas = showingNotes ? notesCanvas : canvas;

  function openPanel(next: Panel | "references") {
    if (next === "comments" || next === "chat") showNotes(false);
    if (next === "references") { setPanel(null); setReferenceDialog("insert"); return; }
    setReferenceDialog(null);
    // The chat opens on a new conversation; earlier ones are in its history.
    if (next === "chat" && panel !== "chat") chat.startFresh();
    setPanel(next);
  }

  shortcuts.current = {
    cite: () => { setPanel(null); setReferenceDialog("insert"); },
    chatWithAI: () => { openPanel("chat"); setChatRequest("focus"); },
    dictate: () => { openPanel("chat"); setChatRequest("dictate"); },
    notes: toggleNotes,
  };

  const slashActions = useMemo(() => ({
    openFigure: () => setShowFigure(true),
    openReferences: () => { setPanel(null); setReferenceDialog("insert"); },
    openLink: () => setShowLink(true),
    openSymbols: () => setShowSymbols(true),
  }), []);
  const run = () => writing?.chain().focus();
  const block = writing ? blockStyle(writing) : "paragraph";
  const hasAppendix = editor ? appendixPosition(editor.state.doc) >= 0 : false;
  const exports: MenuItem[] = [
    ...(dirty && !autosave ? [{ heading: "Save the manuscript first" }] : []),
    { label: "Word (DOCX)", disabled: !canExport, onSelect: () => void downloadExport("docx") },
    { label: "LaTeX (ZIP)", disabled: !canExport, onSelect: () => void downloadExport("latex") },
    { label: "PDF", disabled: !canExport, onSelect: () => void downloadExport("pdf") },
  ];

  const menus: Menu[] = [
    { label: "File", items: [
      { label: live ? "Save manuscript" : "Save", shortcut: `${mod}S`, disabled: !canSave, onSelect: () => void save() },
      { label: "Save project", disabled: !editor || saving || projectBusy || !projectFileReady || !liveReady, onSelect: () => void saveProject() },
      ...(window.sciDoc ? [{ label: "Save As…", shortcut: `${mod}Shift+S`, disabled: !editor || saving || projectBusy || !projectFileReady || !liveReady, onSelect: () => void saveAs() }] : []),
      { label: "New manuscript", disabled: unsaved || saving || projectBusy, onSelect: () => void newManuscript() },
      { label: "Open project…", disabled: unsaved || saving || projectBusy, onSelect: () => void chooseProject() },
      { label: "Open recent…", disabled: unsaved || saving || projectBusy, onSelect: () => setShowRecent(true) },
      { separator: true },
      { heading: "Export" },
      ...exports,
      { separator: true },
      { label: "Version history", onSelect: () => openPanel("versions") },
      { label: "Styles", onSelect: () => openPanel("profiles") },
      { separator: true },
      { label: "Print", shortcut: `${mod}P`, onSelect: () => window.print() },
    ] },
    { label: "Edit", items: [
      { label: "Undo", shortcut: `${mod}Z`, disabled: !writing?.can().undo(), onSelect: () => run()?.undo().run() },
      { label: "Redo", shortcut: `${mod}Y`, disabled: !writing?.can().redo(), onSelect: () => run()?.redo().run() },
      { separator: true },
      { label: "Select all", shortcut: `${mod}A`, onSelect: () => run()?.selectAll().run() },
      { separator: true },
      { label: "Find", shortcut: `${mod}F`, onSelect: () => find("find") },
      { label: "Find and replace", shortcut: `${mod}H`, onSelect: () => find("replace") },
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
      { label: "Comment", shortcut: `${mod}Alt+M`, disabled: showingNotes, onSelect: startComment },
      { label: "Link…", shortcut: `${mod}K`, onSelect: () => setShowLink(true) },
      { separator: true },
      { label: "Equation", onSelect: () => run()?.insertContent({ type: "equation" }).run() },
      { label: "Inline math…", onSelect: () => editInlineMath() },
      { label: "Footnote", shortcut: `${mod}Alt+F`, onSelect: () => writing && insertFootnote(writing) },
      { label: "Table", onSelect: () => run()?.insertTable({ rows: 2, cols: 2 }).run() },
      { label: "Figure…", onSelect: () => setShowFigure(true) },
      { label: "Special character…", onSelect: () => setShowSymbols(true) },
      { separator: true },
      { label: "Code block", onSelect: () => run()?.setCodeBlock().run() },
      { label: "Horizontal line", onSelect: () => run()?.setHorizontalRule().run() },
      { separator: true },
      { label: "Appendix", description: hasAppendix ? "Already in this manuscript: go to it" : "Lettered sections after the references", disabled: showingNotes,
        onSelect: () => editor && insertAppendix(editor) },
    ] },
    { label: "Format", items: [
      { label: "Body text", shortcut: `${mod}Alt+0`, checked: block === "paragraph", onSelect: () => writing && setBlockStyle(writing, "paragraph") },
      ...([1, 2, 3] as const).map((level) => ({ label: `Heading ${level}`, shortcut: `${mod}Alt+${level}`,
        checked: block === `heading${level}`, onSelect: () => writing && setBlockStyle(writing, `heading${level}`) })),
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
      { label: "Increase font size", shortcut: `${mod}Shift+>`, onSelect: () => writing && stepFontSize(writing, 1) },
      { label: "Decrease font size", shortcut: `${mod}Shift+<`, onSelect: () => writing && stepFontSize(writing, -1) },
      { label: "Clear formatting", shortcut: `${mod}\\`, onSelect: () => run()?.unsetAllMarks().run() },
    ] },
    { label: "References", items: [
      { label: "Reference library…", onSelect: () => openPanel("references") },
      { separator: true },
      { label: "Reference notes", shortcut: `${mod}Alt+R`, checked: showingNotes, description: "What you think of each reference, apart from the manuscript",
        onSelect: () => showNotes(!showingNotes) },
      { label: "New reference note…", onSelect: addReferenceNote },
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
      ...(live ? [] : [{ label: "Edit together", description: "A live draft several people can write in at once", onSelect: () => window.open("?live=1", "_blank", "noopener") }]),
      { label: "Styles", onSelect: () => openPanel("profiles") },
      { label: "Version history", onSelect: () => openPanel("versions") },
    ] },
    { label: "AI", items: [
      { label: "Chat with AI", shortcut: `${mod}Alt+J`, checked: panel === "chat", description: "Review, edit, write and discuss the manuscript with AI",
        onSelect: () => panel === "chat" ? setPanel(null) : openPanel("chat") },
      { separator: true },
      { label: "AI connections…", description: "Providers, models and keys", onSelect: () => setShowAIConnections(true) },
      { label: "Dictation…", description: "Speak to the chat, with a model on this computer or a provider", onSelect: () => setShowDictation(true) },
      { label: "AI usage in this document…", description: "Tokens and cost per model", onSelect: () => setShowAIUsage(true) },
    ] },
    { label: "Help", items: [
      ...(window.sciDoc ? [{ label: "Check for updates…", onSelect: () => void window.sciDoc?.checkUpdates() }] : []),
      { label: "Command palette", shortcut: `${mod}Shift+P`, onSelect: () => setShowPalette(true) },
      { label: "Keyboard shortcuts", shortcut: `${mod}/`, onSelect: () => setShowShortcuts(true) },
    ] },
  ];

  // Among the notes, inserting and formatting need a note to act on; the reference library opens anyway.
  if (!writing) {
    for (const menu of menus.filter(({ label }) => label === "Insert" || label === "Format")) {
      menu.items = menu.items.map((item) => "label" in item && item.label !== "Citation…" ? { ...item, disabled: true } : item);
    }
  }

  // The comments panel lists every thread, so they leave the margin while it is open.
  const margin = useMemo(() => ({ ...view.margin, comments: view.margin.comments && panel !== "comments" }), [view.margin, panel]);
  // A local manuscript saves itself; Save shows where someone has to choose it.
  const needsSave = Boolean(live) || (diskOutdated && !dirty && !saving);
  const status = conflict ? "Not saved: changed in another window"
    : saving || projectBusy ? "Saving…"
    : autosaveFailed ? "Not saved. Retrying…"
    : notes.failed ? "Note not saved"
    : notes.pending && !dirty ? "Saving…"
    : dirty ? live ? "Save manuscript to export" : "Unsaved changes"
    : diskOutdated ? "Project file needs saving" : "All changes saved";

  return (
    <div className={`app-shell${view.pageless ? " pageless" : ""}${view.outline ? "" : " outline-hidden"}${referenceDialog || panel ? " panel-open" : ""}${!referenceDialog && panel === "chat" ? " chat-open" : ""}${focusMode ? " focus-mode" : ""}${marginFits ? " margin-open" : ""}`}>
      <header className="app-bar">
        <MainMenu menus={menus} />
        <Logo />
          <div className="app-bar-title">
            <h1><button type="button" className="document-title" title="Edit title" onClick={() => { showNotes(false); window.requestAnimationFrame(() => titleField.current?.focus()); }}>
              {title || "Untitled manuscript"}</button></h1>
            <span className={`draft-status${dirty ? " is-dirty" : ""}${conflict || autosaveFailed ? " is-error" : ""}`} aria-live="polite">{status}</span>
            {recoveryStatus && <span className="recovery-indicator" role="status">{recoveryStatus}</span>}
          </div>
        <button type="button" className="command-search" aria-label="Search commands" aria-haspopup="dialog" title={`Search commands (${mod}Shift+P)`} onClick={() => setShowPalette(true)}>
          <Icon name="search" size={16} /><span>Search commands</span>
        </button>
        <div className="app-bar-actions">
          {focusMode && <button type="button" className="focus-exit" onClick={() => setFocusMode(false)} title={`Exit focus mode (${mod}Shift+F)`}>
            Exit focus mode</button>}
          <div className={`workspace-status${live ? " is-live" : ""}`} role="status">{workspaceStatus}</div>
          {!live && <a className="live-link" aria-label="Edit together" title="Edit together in a live draft" href="?live=1" target="_blank" rel="noopener"><Icon name="live" /><span>Edit together</span></a>}
          {needsSave && <button type="button" className="secondary-button" disabled={!canSave} onClick={() => void save()}>
            {live ? "Save manuscript" : "Save"}
          </button>}
          <MenuButton label="Export" className="save-button" items={[...exports, ...(profiles && profiles.set.profiles.length > 1 ? [{ separator: true as const }, { heading: "Style" },
            ...profiles.set.profiles.map(({ id, name }) => ({ label: name, checked: id === profiles.set.selected, disabled: editingProfiles || exporting, onSelect: () => void chooseProfile(id) }))] : [])]} />
        </div>
      </header>
      {(saveError || exportError || projectError || projectStatus || commentNotice || editorNotice || (comments.error && panel !== "comments") || recovery || exporting || conflict) && <div className="notices">
        {conflict && <div className="notice error conflict-banner" role="alert">
          <span>Another window saved a newer version of this manuscript, so your recent edits here are not saved.</span>
          <button type="button" onClick={reloadSavedVersion}>Discard my edits and reload</button>
          <button type="button" onClick={() => void keepMyVersion()}>Replace it with my version</button>
        </div>}
        {saveError && <p role="alert" className="notice error">{saveError}</p>}
        {exportError && <p role="alert" className="notice error">{exportError}</p>}
        {/* The desktop app wraps the server's message in its own. */}
        {projectError && (projectError.includes(newerProject) ? <div role="alert" className="notice error update-notice">
          <span>{newerProject}</span>
          {window.sciDoc && <button type="button" onClick={() => void window.sciDoc?.checkUpdates()}>Check for updates</button>}
          <a href="https://github.com/almeidava93/scidoc/releases" target="_blank" rel="noreferrer">See all releases</a>
          <button type="button" className="icon-button" aria-label="Dismiss" onClick={() => setProjectError("")}><Icon name="close" size={14} /></button>
        </div> : <p role="alert" className="notice error">{projectError}</p>)}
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
      {writing && <div className="table-toolbar-slot"><TableToolbar key={writingIn} editor={writing} /></div>}
      <div className="workspace-body">
        {view.outline && <aside className="outline-panel" aria-label="Workspace navigation">
          <div className="panel-title">
            <ViewSwitch notes={showingNotes} count={notes.notes.length} onChange={showNotes} />
            <button type="button" className="icon-button" aria-label="Hide outline" title="Hide outline" onClick={() => updateView({ outline: false })}>
              <Icon name="close" size={14} />
            </button>
          </div>
          {showingNotes ? <NoteList notes={notes} found={foundNotes} active={activeNote?.id ?? null} onOpen={goToNote} />
            : editor && <Outline editor={editor} canvas={canvas} disabled={saving} />}
          {editor && <StatusBar editor={editor} notes={showingNotes ? notes.notes.length : null} view={view} onView={updateView} zoomBy={zoomBy} onWordCount={() => setShowWordCount(true)} />}
        </aside>}
        <div className="canvas-area">
        {/* Shown where the left panel isn't: hidden, or in a narrow window. */}
        <div className="view-switch-corner"><ViewSwitch notes={showingNotes} count={notes.notes.length} onChange={showNotes} /></div>
        <OpenNote.Provider value={noteLinks}>
        <main className={`canvas${showingNotes ? " view-hidden" : ""}`} aria-label="Manuscript editor" ref={setCanvas} style={{ "--zoom": view.zoom / 100, "--page-beside": `${besideMargin}px` } as CSSProperties}>
          {editor && findMode && !showingNotes && <FindBar editor={editor} replace={findMode === "replace"} onClose={() => setFindMode(null)} />}
          <article className={`page${documentStyle ? " styled" : ""}`} lang={language} style={documentStyle && styleVariables(documentStyle) as CSSProperties}>
            <fieldset className="document-header" aria-label="Manuscript details" disabled={saving && !autosave}>
              <label className="title-field"><span>Title</span><textarea ref={titleField} rows={1} placeholder="Untitled manuscript" value={title} data-document-field="title"
                onChange={(event) => updateField("title", event.target.value)}
                onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); editor?.commands.focus("start"); } }} /></label>
              <FieldSuggestions editor={editor} field="title" name="Title" />
              <AuthorsField value={authors} disabled={saving && !autosave} onChange={(value) => updateField("authors", value)} />
              <label className="abstract-field"><span>Abstract</span><textarea rows={2} placeholder="Summarize the study in one paragraph…" value={abstract}
                data-document-field="abstract" onChange={(event) => updateField("abstract", event.target.value)} /></label>
              <FieldSuggestions editor={editor} field="abstract" name="Abstract" />
            </fieldset>
            <CitationEdit.Provider value={editCitation}>
              <EditorContent className="paper" editor={editor} />
            </CitationEdit.Provider>
            {editor && <Bibliography editor={editor} />}
          </article>
          {editor && canvas && <BlockHandle editor={editor} canvas={canvas} />}
          {editor && canvas && <TableHandles editor={editor} canvas={canvas} />}
          {editor && canvas && <MarginRail editor={editor} canvas={canvas} fits={marginFits} shown={margin} threads={comments.threads}
            pending={pendingThread} active={activeThread} act={comments.act} onActivate={activateThread} onDelete={deleteThread} ai={aiReplies}
            references={references} citationStyle={citationStyle} onEditCitation={editCitation}
            filters={<MarginFilters editor={editor} threads={comments.threads} shown={view.margin} onChange={(margin) => updateView({ margin })} />}
            newThread={pendingThread && <NewThreadCard pending={pendingThread} onCreate={createComment} onCancel={cancelComment} mentions />} />}
        </main>
        {notesOpened && <ReferenceNotesView visible={showingNotes} notes={notes} settings={noteSettings} citations={citations} active={activeNote?.id ?? null}
          request={noteRequest} zoom={view.zoom} searchBox={noteSearch} onFound={setFoundNotes} canAdd={liveReady} setCanvas={setNotesCanvas} onActive={activeNoteChanged} onChanged={noteChanged}
          onNew={addReferenceNote} onUpdateReference={updateReference} onAddReference={(reference) => addReferences([reference])}
          onOpenTarget={openTarget} openLink={() => setShowLink(true)}
          onEditCitation={editCitation} />}
        {activeNote && noteEditor && notesCanvas && showingNotes && <div className="note-overlays">
          {findMode && <FindBar key={activeNote.id} editor={activeNote.editor} replace={findMode === "replace"} onClose={() => setFindMode(null)} />}
          {createPortal(<BlockHandle key={`handle-${activeNote.id}`} editor={activeNote.editor} canvas={notesCanvas} />, notesCanvas)}
          {createPortal(<TableHandles key={`table-${activeNote.id}`} editor={activeNote.editor} canvas={notesCanvas} />, notesCanvas)}
        </div>}
        </OpenNote.Provider>
        {editor && <Toolbar key={`toolbar-${writing ? writingIn : "idle"}`} editor={writing ?? editor} idle={!writing} disabled={saving && !autosave} citationStyle={citationStyle}
        openReferences={() => openPanel("references")}
        openFigure={() => setShowFigure(true)} openLink={() => setShowLink(true)}
        openComments={() => panel === "comments" ? setPanel(null) : openPanel("comments")} openChat={() => openPanel("chat")} commentCount={comments.threads.filter((thread) => !thread.resolved).length} />}
        </div>
      </div>
      <input ref={projectPicker} type="file" accept=".scidoc" hidden onChange={(event) => {
        void openProject(event.target.files?.[0]);
        event.target.value = "";
      }} />
      {editor && referenceDialog && <ReferenceLibrary key={referenceDialog === "note" ? "note" : "library"} editor={editor} into={writing} noted={notes.noted}
        onNote={(reference) => void openNote(reference)} pick={referenceDialog === "note"} references={references} citationStyle={citationStyle}
        onCitationStyle={(style) => updateField("citationStyle", style)} onImport={addReferences} onRemove={removeReference} onUpdate={updateReference}
        target={typeof referenceDialog === "string" ? undefined : referenceDialog} onClose={() => setReferenceDialog(null)} />}
      {panel === "versions" && <Versions etag={etag} canSave={!unsaved && !saving} onClose={() => { setPanel(null); setProjectStatus(""); }} />}
      {panel === "profiles" && <Profiles onStyle={setDocumentStyle} onSaved={setProfiles} onClose={() => { setPanel(null); setProjectStatus(""); }} />}
      {editor && panel === "comments" && <CommentsPanel editor={editor} threads={comments.threads} error={comments.error}
        pending={pendingThread} act={comments.act} active={activeThread} onActivate={activateThread} onDelete={deleteThread} ai={aiReplies}
        newThread={pendingThread && <NewThreadCard pending={pendingThread} onCreate={createComment} onCancel={cancelComment} mentions />}
        onClose={() => setPanel(null)} />}
      {editor && panel === "chat" && <ChatPanel editor={editor} chat={chat} language={language} request={chatRequest} onRequestDone={() => setChatRequest(null)}
        onClose={() => setPanel(null)} onConnections={() => setShowAIConnections(true)} onUsage={() => setShowAIUsage(true)}
        onDictation={() => setShowDictation(true)} references={references} onAddReferences={addReferences}
        onAcceptNote={acceptNote} onOpenNote={(reference) => void openNote(duplicateReference(references, reference) ?? reference)}
        notesShared={notesShared} onNotesShared={shareNotes} />}
      {showLanguage && <LanguageDialog language={language} onChange={(tag) => updateField("language", tag)} onClose={() => setShowLanguage(false)} />}
      {writing && showFigure && <FigureDialog editor={writing} onClose={() => setShowFigure(false)} />}
      {writing && showLink && <LinkDialog editor={writing} onClose={() => setShowLink(false)} />}
      {showProofingInstall && <ProofingInstall onClose={() => setShowProofingInstall(false)} />}
      {showShortcuts && <ShortcutsDialog onClose={() => setShowShortcuts(false)} />}
      {editor && showWordCount && <WordCountDialog editor={editor} abstract={abstract} onClose={() => setShowWordCount(false)} />}
      {showAIConnections && <AIConnectionsDialog onClose={() => setShowAIConnections(false)} />}
      {showAIUsage && <AIUsageDialog onClose={() => setShowAIUsage(false)} />}
      {showDictation && <DictationDialog onClose={() => setShowDictation(false)}
        onConnections={() => { setShowDictation(false); setShowAIConnections(true); }} />}
      {writing && <InlineMathDialog key={`math-${writingIn}`} editor={writing} />}
      {writing && showSymbols && <SymbolsDialog editor={writing} onClose={() => setShowSymbols(false)} />}
      {writing && writingCanvas && <SelectionMenu key={`selection-${writingIn}`} editor={writing} scrollTarget={writingCanvas} openLink={() => setShowLink(true)}
        openReferences={() => openPanel("references")} addComment={showingNotes ? undefined : startComment} />}
      {writing && writingCanvas && <LinkCard key={`link-${writingIn}`} editor={writing} scrollTarget={writingCanvas} openLink={() => setShowLink(true)} />}
      {writing && <SlashMenu key={`slash-${writingIn}`} editor={writing} actions={slashActions} />}
      {writing && <EditorContextMenu key={`context-${writingIn}`} editor={writing} openLink={() => setShowLink(true)} addComment={showingNotes ? undefined : startComment}
        openReferences={() => openPanel("references")} onNotice={(message) => showNotice(message)}
        askAI={showingNotes ? undefined : () => { openPanel("chat"); setChatRequest("focus"); }} />}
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
        <Logo />
        <span className="brand">SciDoc</span>
        <div className="workspace-status" role="status">{status}</div>
      </header>}
      {loadError && <main className="load-message"><p role="alert">Could not open the manuscript. Check the workspace and reload this page.</p></main>}
      {live?.error && <main className="load-message"><p role="alert">{live.error}</p></main>}
      {ready && <ManuscriptEditor initial={loaded} live={live} workspaceStatus={status} />}
    </>
  );
}
