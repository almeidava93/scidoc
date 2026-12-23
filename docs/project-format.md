# SciDoc project file format (v0.2)

The user-facing project file has the `.scidoc` extension. It is a ZIP archive with a versioned manifest. SciDoc edits an unpacked local workspace; the project file is a portable saved copy, not a live database. This choice keeps the existing `manuscript.json` workflow compatible while allowing a project to move between computers.

## Version 1 archive

```text
paper.scidoc
├── manifest.json
├── workspace/
│   ├── manuscript.json
│   ├── comments.json                   (when the manuscript has comments)
│   ├── reference-notes.json            (when there are reference notes)
│   ├── figures/...
│   ├── profiles.json                   (when named profiles exist)
│   ├── export-profile.json             (legacy profile, when present)
│   └── profile-assets/...              (referenced profile files)
└── history/
    └── versions.bundle                (when named versions exist)
```

`manifest.json` has `format: "scidoc-project"`, a `version`, and an entry for every other member with its relative path, uncompressed byte size, and SHA-256 digest. Entries are sorted by path so exports are reproducible apart from ZIP metadata. `manuscript.json` remains the versioned SciDoc snapshot. Figure paths inside it stay relative to `workspace/`. Bibliographic records and citation groups are already part of that snapshot. The Git bundle contains the `refs/heads/versions` history and is checked with `git bundle verify` before import. It is not the source of the current saved manuscript; the snapshot is.

`comments.json` holds comment threads (`version: 1`, then `threads`, each with an `id`, the `quote` it was started on, `createdAt`, `resolved`, and `comments` with `id`, `author`, `body`, `createdAt`, and an optional `editedAt`). The commented text is marked in `manuscript.json` with a `comment` mark whose `threadId` names the thread. Comments are checked on import like the manuscript, are included in named versions so a restore brings back the discussion with the text, and are never exported.

`reference-notes.json` holds the reference notes (`version: 1`, then `notes`, each with an `id`, the `referenceId` of the library entry it is about, `createdAt`, `updatedAt`, a `revision` that counts changes to its text, the `document`, and `reference`, a copy of the entry's details for when the library no longer has it). A note's document uses the manuscript's nodes and marks, except the appendix and comments, and its cross-references name targets in the manuscript. A reference has at most one note. Unlike comments, notes are not part of named versions, and restoring a version leaves them unchanged. They are never exported. A project that contains this file has manifest version 2; one with no notes leaves the file out.

The archive contains only files referenced by the saved manuscript, a reference note, or any named profile, plus the profile index, comments, reference notes, and named Git history. It excludes `live-draft.sqlite`, temporary files, caches, and a working Git index. An unsaved live draft is never silently packaged as if it were the saved manuscript.

## Save to disk

1. The editor saves current local or live edits to `manuscript.json` before packaging a project.
2. The local server serializes the saved snapshot with other writes, validates referenced assets and profiles, creates a Git bundle, and stages a complete archive in a temporary location. It verifies member hashes before returning it.
3. **Save project** offers `paper.scidoc` through the browser's file picker where a durable file handle is available. SciDoc remembers the handle for the active workspace and later **Save** actions update the same file after permission is granted. Opening a `.scidoc` file through the browser's open picker also binds its handle to the imported workspace. Other browsers download a new `.scidoc` file on each save; the UI tells the user to replace the earlier copy.
4. A failed package or write leaves the working workspace intact. The app reports whether the disk copy was updated.

**File → Save** (Ctrl+S) updates the local working workspace and any linked `.scidoc` file. **Save project** creates a file when none is linked, or updates the linked file. The UI reports disk write failures separately from local manuscript saves.

```mermaid
stateDiagram-v2
    [*] --> SavedWorkspace: Open or create workspace
    SavedWorkspace --> UnsavedEdits: Edit
    UnsavedEdits --> SavedWorkspace: Save manuscript
    SavedWorkspace --> ProjectFileCurrent: Save project
    ProjectFileCurrent --> UnsavedEdits: Edit
    ProjectFileCurrent --> SavedWorkspace: Create named version or change profile
    ProjectFileCurrent --> SavedWorkspace: Open another project
```

## Open from disk

1. **Open project** selects a `.scidoc` file. The server stages it outside the active workspace and checks the manifest, all hashes, schema version, member sizes, and Git bundle. It rejects absolute paths, `..` segments, duplicate names, symbolic links, unexpected members, and excessive decompressed size before writing project files.
2. After validation, SciDoc creates a fresh workspace and installs the staged files atomically. It never overwrites the current workspace as part of opening. A current workspace with unsaved edits stays available.
3. The app switches to the new workspace and loads its saved manuscript, figures, profiles, and named versions. A new live draft is seeded from the imported snapshot; an old collaboration room cannot write to it.

For version 1, an unknown future archive version is refused with a clear message. Future schema changes add explicit migrations rather than guessing.

### Manuscript schema versions

The archive format and the manuscript schema are versioned separately: the manifest has its `version`, and `workspace/manuscript.json` carries its own `schemaVersion`. Manifest version 2 marks a project with reference notes. A project without them is still written as version 1, so builds from before reference notes can open it; those builds refuse version 2 as not supported. Manifest version 3 marks a project with a document style in one of its profiles (`style` in `profiles.json`: fonts, `fontSize`, `lineSpacing`, `paper`, `margin` in centimetres (one number, or `top`, `bottom`, and `sides`), colors, and optionally `headings`, the look of levels 1 to 3); a project without one keeps the lower version. Manifest version 4 marks a profile with a journal's LaTeX style: `latexStyle` names a ZIP of its files, and `latexStyleSettings` says how to load them. When either version is newer than the build knows, SciDoc says that the project needs an update and offers it.

- **Schema version 2** adds superscript and subscript marks, inline math (`inlineMath` with a `latex` attribute), footnotes (`footnote` with inline content), an optional figure `width` percentage, and `metadata.language` (a BCP 47 tag such as `en-US`).
- **Migration.** Version 2 only adds content, so a version 1 manuscript is migrated on read by setting `metadata.language` to `en-US` and `schemaVersion` to 2. The same function (`migrateManuscript` in `shared/manuscript.ts`) runs for the saved workspace, opened projects, named versions, and recovery copies. Migrations run one version at a time, so a version 1 file is upgraded to the current version the next time it is saved.
- **Schema version 3** adds the `comment` mark (a `threadId` attribute) that anchors comment threads. Different threads may overlap. Version 3 only adds a mark, so a version 2 manuscript is migrated on read by setting `schemaVersion` to 3. Older builds cannot open version 3.
- **Schema version 4** turns `metadata.authors` from names into authors with details: `name`, optional `degrees` (such as `MD, PhD`), `email`, `orcid` (`0000-0000-0000-000X`), `affiliations` (a list of strings; authors sharing an affiliation use the same text, and exports number them in order of first appearance), and an optional `corresponding` flag. It also adds the `textColor` (`color`, `#rrggbb`), `fontSize` (`size` in points: 8, 9, 10, 11, 12, 14, 16, 18, 20, or 24), and `highlight` (`color`, `#rrggbb`) marks. A version 3 manuscript is migrated on read by turning each author name into `{ "name": …, "affiliations": [] }`. SciDoc writes version 4; older builds cannot open it.
- An unknown future schema version is refused rather than guessed. A corrupt archive, missing asset, mismatched digest, or invalid Git bundle must leave the active project unchanged.

## Scope and limits

This format is a local interchange and backup format. It does not merge two projects or synchronize collaborators across computers. The `.scidoc` file is not meant to be edited by hand; advanced users can still inspect its ZIP contents and the underlying workspace files. A single file can be attached to an email or stored in a user's chosen folder, subject to the publication and asset licenses that apply to its contents.
