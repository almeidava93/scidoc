# Editor redesign and baseline features

> The layout and visual language below were the first redesign. The design review in [issue #117](https://github.com/almeidava93/scidoc/issues/117) replaced them: one header with the menus behind a button, a dock of writing tools at the foot of the page, and a margin that shows comments, references and AI suggestions beside the text. The user guide describes the current editor.

SciDoc's data layer is solid, but the editor doesn't yet feel like a word processor. This plan borrows the parts of Word, Google Docs, and Notion that writers already know, and lists what any text editor is expected to do. It respects one constraint that those apps don't share: **journal profiles own the final formatting**. The editor uses semantic formatting (structure, emphasis, sub/superscript), not visual formatting (fonts, colors, alignment, spacing), because Pandoc can't carry visual formatting reliably into DOCX or LaTeX.

## What feels wrong today

Observed in the running app (1440×900 and 800×600):

1. **Three stacked bars of chrome** (brand header, manuscript bar, toolbar) take about 125 px before the document starts. Docs fits menus, title, and toolbar into two rows.
2. **The File menu floats in the middle of the manuscript bar**, with no Edit, Insert, View, or Format menus beside it. Commands have no consistent home: Versions and Profiles sit in the sidebar, References in the toolbar, citation style in the document metadata.
3. **The empty body is invisible.** There's no placeholder, page edge, or cursor target below the metadata, so it's unclear where to start typing.
4. **The page isn't a page.** Text sits on a white canvas with no page boundary, unlike Word and Docs (page view) or Notion (a clear centered column with generous margins).
5. **Metadata looks like a form.** Labels such as "Authors (one per line)" and the "Citation style" dropdown are form controls inside the manuscript. Citation style is a document setting, not content.
6. **Saving is manual, with no keyboard shortcut.** "No unsaved changes" and a separate Save button are the only feedback. Every modern editor autosaves and shows quiet status such as "Saved".
7. **The toolbar only covers part of the schema.** Underline, strikethrough, links, block quotes, inline code, code blocks, and horizontal rules are already in the schema and the Pandoc export, but the UI can't reach them. Undo and redo have no buttons.
8. **Panels are modal dialogs.** References, Versions, and Profiles block the document. Word and Docs open these as side panels so you can keep writing.
9. **No contextual editing:** no menu on text selection, no `/` command, no table toolbar, no right-click menu.
10. **The outline doesn't show where you are**, and its ↑/↓ buttons are always visible and noisy.

## Target layout

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│ ▣  Untitled manuscript ☆          Saved · .scidoc linked   [● 2] [Live] [⤓] │  row 1: identity + status
│    File  Edit  View  Insert  Format  References  Tools                       │        + menu bar (Docs)
├──────────────────────────────────────────────────────────────────────────────┤
│ ↶ ↷ │ 100% ▾ │ Normal text ▾ │ B I U S x² x₂ │ 🔗 ❝ │ • 1. ⇤ ⇥ │ ∑ ▦ 🖼 ⌗ │ 💬  │  row 2: one toolbar
├────────────┬─────────────────────────────────────────────────┬───────────────┤
│ OUTLINE    │  ░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░  │ REFERENCES  × │
│ 1 Intro  ◀ │  ░  ┌─────────────────────────────────────┐  ░  │ 🔍 Filter     │
│ 2 Methods  │  ░  │ Title of the paper                  │  ░  │ ─────────────│
│  2.1 Data  │  ░  │ [A. Author] [B. Author] + Add       │  ░  │ Smith 2024 …  │
│ 3 Results  │  ░  │ ABSTRACT                            │  ░  │ Lee 2023 …    │
│            │  ░  │ Lorem ipsum…                        │  ░  │               │
│ Figures 2  │  ░  │ 1 Introduction                      │  ░  │ [Insert cite] │
│ Tables 1   │  ░  │ Body text… [1]                      │  ░  │               │
│            │  ░  └─────────────────────────────────────┘  ░  │               │
├────────────┴─────────────────────────────────────────────────┴───────────────┤
│ Section 2.1 · 3,412 words · 18 citations · 2 figures      Page ▾  − 100% +  │  status bar (Word)
└──────────────────────────────────────────────────────────────────────────────┘
```

| Element | Inspiration | Notes |
| --- | --- | --- |
| Title and status row with the menu bar below | Google Docs | The document title is editable in place. The status reads "Saving…", "Saved", "Saved · project file needs saving", or "Offline". Presence avatars and a **Live** button replace "Open live draft". |
| Menu bar | Docs, Word | Every command has a home. Toolbar, bubble menu, slash menu, and shortcuts are shortcuts to menu items, never the only route. |
| Single toolbar | Docs | Groups: history, zoom, style, inline marks, link and quote, lists and indent, scientific inserts, comment. Overflow collapses into a "⋯" menu on narrow windows. |
| Page canvas | Word, Docs | A grey canvas with a white A4 or Letter page and shadow. **View → Pageless** switches to a centered Notion-style column. Default: page view. |
| Document header block | Notion | Large title, authors as chips (click to edit, Enter to add, drag to reorder), and the abstract as a labelled block. These remain separate metadata fields in the snapshot. |
| Left panel: outline | Docs | Highlights the current section, moves sections by dragging (arrows on hover or keyboard), and counts figures and tables with jump links. Collapsible. |
| Right panel: tools | Word's side panes | References (library, search, import, citation style), Comments, Version history, and Journal profiles open here instead of as modals. One panel at a time; the document stays editable. |
| Status bar | Word | Current section, word count (click for details), citation and figure counts, view mode, zoom. |
| Bubble menu on selection | Notion, Docs | B, I, U, link, sup/sub, comment, cite. |
| `/` command menu | Notion | Headings, lists, quote, equation, table, figure, citation, cross-reference, footnote. Type to filter. |

Visual language: keep the green accent and Georgia body text, use a neutral grey canvas (`#f1f3f4` range), 1 px hairlines, 6 px radii, and 32 px toolbar targets. Add a dark theme through `prefers-color-scheme` and a View toggle. Replace the text arrows (↑ ↓) and emoji with the existing SVG icon set.

## Expected functionality

Priorities: **P0** is what users notice immediately if it's missing; **P1** is expected of a serious editor; **P2** is useful but deferrable. "Schema" marks work that changes `manuscript.json` and needs a `schemaVersion` migration, Pandoc mapping, and tests.

### Writing and formatting

| Feature | Priority | Schema | Notes |
| --- | --- | --- | --- |
| Undo and redo buttons; Ctrl+Z, Ctrl+Y, Ctrl+Shift+Z | P0 | – | Collaboration uses Yjs undo; wire the buttons to whichever is active. |
| Underline, strikethrough, inline code | P0 | – | Already in the schema and export. |
| Links: Ctrl+K dialog, hover card with open, edit, and remove | P0 | – | `link` mark already exported. |
| Block quote, code block, horizontal rule | P0 | – | Already in the schema. |
| Superscript and subscript (Ctrl+. and Ctrl+,) | P0 | **yes** | Essential in science (units, chemistry, ordinals). Pandoc `Superscript` and `Subscript`. |
| Clear formatting (Ctrl+\\) | P0 | – | |
| Indent and outdent lists (Tab, Shift+Tab) | P0 | – | |
| Heading shortcuts (Ctrl+Alt+0–3) | P0 | – | |
| Markdown shortcuts (`# `, `- `, `1. `, `> `, `**bold**`) | P0 | – | Tiptap input rules, mostly on already; document them. |
| Placeholder text in an empty body and in empty headings | P0 | – | |
| Paste cleanup from Word, Docs, and the web: keep structure and semantic marks, drop fonts and colors; Ctrl+Shift+V pastes plain text | P0 | – | |
| Special characters and symbols (Greek, math, ±, °, µ, arrows) | P1 | – | Insert menu and `/symbol`. |
| Rendered equations (KaTeX preview; LaTeX source on click) | P1 | – | Equations show as raw text today. |
| Inline math | P1 | **yes** | Pandoc `Math InlineMath`. |
| Footnotes | P1 | **yes** | Pandoc `Note`; many journals require them. |
| Table tools: add or remove rows and columns, header row, merge and split, caption, context toolbar | P1 | – | TableKit already supports most of this. |
| Figure toolbar: replace, edit caption, width presets | P1 | width: yes | |
| Drag handle to move any block | P2 | – | Notion-style. The outline already moves sections. |
| Highlight (for drafting, never exported) | P2 | yes | Could be a comment instead. |
| Document-wide font, colors, line spacing, paper, margins | P1 | – | Set in the journal profile's document style, which the editor and exports share. *Implemented (#116).* |
| Alignment | **Not planned** | – | Journal profiles control it on export. |

### Navigation, review, and productivity

| Feature | Priority | Notes |
| --- | --- | --- |
| Find (Ctrl+F) and replace (Ctrl+H): case and whole-word options, highlights all matches, replace all | P0 | ProseMirror decorations; must not touch citations or cross-reference atoms. |
| Word count: live in the status bar; detailed dialog with words, characters, and selection counts, excluding or including abstract and references | P0 | Journals impose word limits. Optional word target per profile (P2). |
| Keyboard shortcut reference (Ctrl+/) | P0 | Lists every shortcut. |
| Ctrl+S saves; Ctrl+P prints; Ctrl+O opens a project | P0 | |
| Warning before closing with unsaved changes (`beforeunload`) | P0 | Recovery copies exist, but the browser should still warn. |
| Current section highlighted in the outline | P0 | |
| Zoom (50–200 %) and page or pageless view | P1 | Stored per browser, not in the manuscript. |
| Print stylesheet and **File → Print** | P1 | Page canvas, no chrome. Export is still the route for submission PDFs. |
| Spellcheck: browser native, with a document language setting (`lang`) | P1 | Language belongs in metadata (schema) and also feeds Pandoc `lang`. |
| Comments: anchored to a range, threaded, resolve and reopen, shown in a margin rail and the right panel | P1 | Stored beside the manuscript, not in exported text. Synced in live drafts. Needs a storage and format decision; see below. |
| Right-click menu: cut, copy, paste, link, comment, cite, table operations | P2 | |
| Focus mode: hide panels and toolbar | P2 | |
| Command palette (Ctrl+Shift+P) | P2 | Searches every menu command. |
| Dark theme | P2 | |
| Recent projects and **File → New manuscript** | P2 | Requires a workspace list on the server. |
| Tracked changes and suggestion mode | **Out of scope** | Excluded in PLAN.md for v0.1 and v0.2. Comments cover review needs for now. |

## Decisions needed before building

1. **Autosave.** Docs and Notion have no Save button. Proposal: debounce writes to `manuscript.json` (about 1.5 s after typing stops, plus on blur and close), keep **named versions** as the explicit checkpoints, and keep Ctrl+S as "save now and update the linked `.scidoc` file". Rewriting `.scidoc` packages on every keystroke is too heavy, so the project file keeps an explicit save, shown as "Project file needs saving". The etag conflict protection stays as is. This changes the tests that assert on Save behavior.
2. **Schema v2.** Superscript, subscript, inline math, footnotes, document language, and figure width each need a schema change. Bundle them into one `schemaVersion: 2` with a v1→v2 migration on read, matching the project format's rule of explicit migrations.
3. **Comments storage.** Either in `manuscript.json` (simple, goes into versions and `.scidoc` files, but changes the snapshot) or in a sibling `comments.json` (keeps the manuscript clean, but needs its own sync, versioning, and packaging). Recommendation: a sibling file, included in versions and projects, and in the Yjs document for live drafts.
4. **Page size.** Default the page canvas to A4 or Letter. Journal profiles could set it later.

## Implementation phases

Each phase is one pull request that leaves the app working and keeps the existing Playwright coverage green. Update selectors in tests by role and name, not CSS.

| Phase | Scope | Exit check |
| --- | --- | --- |
| **1. Shell and canvas** (no schema change). *Implemented except drag-to-move in the outline and a toolbar overflow menu (the toolbar scrolls horizontally instead).* | Two-row header with menu bar; single toolbar exposing every schema mark and block; page canvas and pageless view; document header block (title, author chips, abstract); right side panel hosting References, Versions, and Profiles; citation style moves to References; status bar with word count; outline highlights the current section; body placeholder; shortcuts (Ctrl+S, B, I, U, K, Alt+0–3, Z, Y); `beforeunload` warning. Split `App.tsx` into `shell/` components (MenuBar, Toolbar, StatusBar, SidePanel, DocumentHeader) while doing this. | Existing tests pass with updated selectors. New tests cover menus, shortcuts, the side panel, and word count. Keyboard-only use works and focus stays visible. |
| **2. Editing essentials**. *Implemented. The print stylesheet, shortcut reference, and zoom shipped in Phase 1.* | Bubble menu, `/` menu, find and replace, link dialog and hover card, paste cleanup, table context toolbar, special characters, rendered equations, print stylesheet, shortcut reference, zoom. | Tests for find and replace across citations, for paste from a Word HTML fixture, and for table operations surviving export. |
| **3. Autosave** (decision 1). *Implemented for local workspaces; live drafts keep an explicit save because a save there captures the shared draft for every editor.* | Debounced save, quiet status, Ctrl+S semantics, `.scidoc` dirty state, conflict UI. | A reload after typing without saving keeps the text. A second window that saved a newer version is never overwritten. |
| **4. Schema v2** (decision 2). *Implemented. Footnotes are edited in place as a numbered inline note rather than at the page bottom. The schema and migration are documented in `docs/project-format.md`.* | Superscript and subscript, inline math, footnotes, document language, figure width; migration; Pandoc mapping; project format note. | v1 manuscripts and `.scidoc` files open. DOCX, LaTeX, and PDF exports render the new nodes. |
| **5. Comments** (decision 3). *Implemented as recommended: threads live in `comments.json` and anchors are a `comment` mark (schema v3). Live drafts sync the anchors through the shared document and tell other editors to reload threads after each change.* | Anchored threads, margin rail, panel, resolve, live sync, included in versions and projects. | Two windows comment on the same range. Comments survive a save, a version restore, and a `.scidoc` round trip, and never appear in exports. |
| **6. Polish**. *Implemented. The theme follows the system unless View → Theme chooses light or dark; the right-click menu leaves Shift+right-click to the browser for spelling suggestions; recent projects are the default workspace and every project opened or created on this computer.* | Dark theme, focus mode, command palette, right-click menu, drag handles, recent projects. | – |

Phase 1 shipped in #58. Phase 2 adds `client/src/shell/EditorMenus.tsx` (selection menu and link card), `SlashMenu.tsx`, `find.ts` and `FindBar.tsx`, `paste.ts`, `TableToolbar.tsx`, `SymbolsDialog.tsx`, and `equations.ts`. Its tests are in `tests/editing.spec.ts`. Phase 3 autosave lives in `client/src/App.tsx` (`save`, the autosave effect, and the conflict notice); its tests are the autosave and conflict cases in `tests/editor.spec.ts` and the failed-save case in `tests/recovery.spec.ts`. Phase 4 adds `client/src/shell/scientific.tsx` (superscript and subscript shortcuts, inline math, footnotes) and `languages.ts`; its tests are in `tests/schema-v2.spec.ts`, with the version 1 project case in `tests/project.spec.ts`. Phase 5 adds `shared/comments.ts` (the thread format and actions), `server/comments.ts` (the `/api/comments` route), `client/src/shell/comments.ts` (anchors and loading) and `CommentsUI.tsx` (margin rail, panel, and cards); its tests are in `tests/comments.spec.ts`. Phase 6 adds `CommandPalette.tsx`, `ContextMenu.tsx`, `BlockHandle.tsx`, and `RecentProjects.tsx` in `client/src/shell/`, the theme in `preferences.ts` and `styles.css`, and the project list, switch, and new endpoints in `server/project.ts`; its tests are in `tests/polish.spec.ts`.
