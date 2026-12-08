# SciDoc implementation plan

## First release

Build a local scientific writing app that lets an author draft a structured paper, manage citations, collaborate in two browser sessions, save and restore named Git versions, and export the same manuscript as DOCX, compilable LaTeX, and PDF. Start with one manuscript per project and a generic article template. A journal profile supplies a Word reference document or LaTeX template and the relevant citation settings.

## Architecture

| Layer | Choice |
| --- | --- |
| Local app | TypeScript, React, Vite, and a Node.js server bound to loopback |
| Editing | Tiptap/ProseMirror with a versioned schema for headings, citations, cross-references, equations, figures, and tables |
| Collaboration | Yjs and Hocuspocus over WebSockets, with SQLite for durable working drafts |
| References | An embedded library in CSL JSON, BibTeX import, and citeproc-js for citation and bibliography previews |
| History | System Git with one repository per manuscript project and deterministic snapshots |
| Export | Pandoc JSON as the interchange format, plus a local TeX engine to compile the LaTeX package into PDF |

Use stable IDs for reference entries and link targets. Derive numbering from document order. Keep the document, bibliography, metadata, and referenced assets together in each export and Git snapshot. A restore creates a new commit and starts a fresh collaboration session so a stale client cannot reapply edits from the old draft. Export settings and templates belong to a journal profile so the same manuscript can produce several submission formats.

## Execution order

The [Local editor v0.1 milestone](https://github.com/almeidava93/scidoc/milestone/1) tracks implementation. Start with [the representative manuscript fixture](https://github.com/almeidava93/scidoc/issues/2).

| Stage | Deliverable | Exit check |
| --- | --- | --- |
| 1. Export feasibility | A representative manuscript fixture and separate DOCX, LaTeX, and PDF checks | Open DOCX in Word, compile the LaTeX ZIP in a clean folder, and inspect the PDF. Record which links and fields remain updateable. |
| 2. Structured editor | Local app, manuscript schema, outline, numbering, cross-references, and scientific content | Move a section with a referenced equation or figure and verify that its links and displayed numbers update. |
| 3. References and journal exports | Built-in reference library, citation picker, bibliography preview, and export controls with profiles | Export the current manuscript in all three formats and verify the bibliography, links, captions, and assets after reordering. |
| 4. Collaboration and Git history | Two synchronized sessions, crash-safe draft persistence, named checkpoints, comparison, and restore | Verify concurrent edits, restart recovery, and restore while an older client is open. |
| 5. Local release | Setup instructions and the complete sample-paper workflow | From a clean setup, two windows edit a paper, save and restore a version, then produce all three submission files. |

Run the export feasibility checks before freezing the editor schema. Builds should surface missing tools, unresolved references, and compilation errors. Treat native Word citation fields, automatically updateable Word cross-references, and formatting for individual journals as demonstrated capabilities. Record actual fidelity per export profile. Keep remote hosting, account management, tracked changes, round-trip imports, and a journal template catalog outside the first release.

## Release acceptance

- Start the app locally and reopen the project after a server restart.
- Write and reorder a representative paper with headings, citations, an equation, a table, and a figure. Verify its numbering and cross-references.
- Edit in two windows, save a named version, compare versions, and restore one with a second window open.
- Open the DOCX in Word, compile the LaTeX bundle in a clean directory, and inspect the resulting PDF. Export the restored draft and verify that its citations, bibliography, assets, and displayed numbering match that version.

## Next milestone: local submission workflow v0.2

The [v0.2 milestone](https://github.com/almeidava93/scidoc/milestone/2) aims to let an author prepare and move a journal submission without editing workspace files by hand. Complete these stages in order:

| Stage | Work | Exit check |
| --- | --- | --- |
| 1. Figure assets | [Upload, insert, replace, and validate figures](https://github.com/almeidava93/scidoc/issues/32) | A saved figure with caption, alt text, and stable cross-reference survives reload, version restore, and every export. |
| 2. Journal profiles | [Create and select profiles in the editor](https://github.com/almeidava93/scidoc/issues/35) | A user can switch citation style and format templates without editing JSON; old profiles still load. |
| 3. Word fields | [Updateable numbering and cross-references](https://github.com/almeidava93/scidoc/issues/38) | Word updates section and scientific-block numbers and references after a move. Native Word source-manager citations are outside this stage. |
| 4. Project files | [Decide the disk format, then implement save and open](https://github.com/almeidava93/scidoc/issues/41) | A project saved on one computer opens in a fresh workspace with its manuscript, assets, profiles, and named Git versions intact. |
| 5. Release | [End-to-end check and documentation](https://github.com/almeidava93/scidoc/issues/44) | A clean install completes the full author-to-submission workflow and records remaining format limits. |

### Project file decision to make first

The [format decision](https://github.com/almeidava93/scidoc/issues/47) uses a `.scidoc` ZIP archive with a versioned manifest, the saved `manuscript.json`, referenced assets, named journal profiles, and a Git bundle of named versions. The unpacked workspace remains the active editing copy. **Save project** packages the current saved state into one file; **Open project** validates a selected file and creates a new workspace before switching to it. Unsaved live edits must be saved or explicitly handled before packaging. An invalid or newer format must leave the current workspace untouched.

The [project format decision](docs/project-format.md) records the archive layout, validation rules, and disk save/open states for implementation.

Browser file access differs by platform. Where a durable file handle is available, repeated saves should update the chosen `.scidoc` file safely. Elsewhere, saving should download a new file and opening should use a file picker. The format excludes transient live drafts; #42 and #43 implement the validation and migration policy in the decision document.

Remote hosting, accounts, permissions, tracked changes, reverse DOCX/LaTeX import, and a journal template catalog remain outside v0.2.
