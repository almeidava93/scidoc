# SciDoc v0.2 local submission checklist

## Setup

- Install Node 22.13+ (or 24+) and Git. `npm ci` downloads SciDoc's own Pandoc, Tectonic, LanguageTool, and Java runtime into `.tools/` and prepares PDF export; `npm run tools` repairs that installation.
- From a clean checkout, run `npm ci`, then `npm run dev` and open the local address printed by the server. `SCIDOC_WORKSPACE` can point to a different local workspace.
- Run `npm run lint`, `npm run build`, and `npm test`. The CI export job additionally installs Pandoc, Tectonic, and Chromium and runs the combined submission test.

## Submission walk-through

1. Add a title, authors, abstract, sections, citations, a figure, and a table. Save the manuscript before exporting.
2. In **References**, choose **Report or PDF** for a technical report. Retrieve metadata, review every field, and leave the author blank when the publication recommends a title-first citation. DOI, PubMed, webpage, and bibliography import remain available.
3. In **Journal profiles**, create and select the target profile. Upload a Word reference, LaTeX template, or CSL file if the journal supplies one. Profile files and settings are included in named versions and project files.
4. Use **Open live draft** in two windows to collaborate, then **Save manuscript**. A live draft is separate from the saved manuscript used for export.
5. Create a named version. After revisions, use **Compare** and **Restore** to verify the Git history.
6. Export Word, LaTeX, and PDF. In Word, update all fields after moving a numbered section, figure, table, or equation. Compile the extracted LaTeX bundle with `tectonic --untrusted main.tex`.
7. Use **Save project** to write a `.scidoc` backup. **Open project** validates it and switches to a fresh workspace, leaving the prior workspace on disk. Verify the manuscript, assets, profiles, and version history after opening.

## Release validation

The isolated [submission workflow test](../tests/release.spec.ts) covers figure and profile file uploads, two live editors, Git version restore, DOCX/LaTeX/PDF export, and project import. The [report tests](../tests/report.spec.ts) cover the WHO 2022 report's direct IRIS PDF metadata and title-first citation. The [project tests](../tests/project.spec.ts) reject corrupt checksums and a future archive version without changing the active workspace. CI runs lint, typecheck/build, browser tests, the LaTeX fixture checks, and the complete submission workflow with Pandoc and Tectonic.

On 8 December 2026, a clean local clone passed the combined test. The generated DOCX opened in Microsoft Word with one image and one table; updating six fields returned no errors. Moving the Methods section after Results in a separate Word fixture and updating fields changed the section and cross-reference numbers to 2 and 2.1. The exported `.scidoc` backup reopened with its manuscript, figure, selected profile, and Git history.

The extracted LaTeX bundle compiled with Tectonic. Both pages of its PDF and both pages of SciDoc's PDF export were rendered and visually inspected. The figure, captions, table, cross-reference, and title-first bibliography were legible, with no clipping or overlap. Word's one-page rendering was also inspected. References began on a separate page in the generic PDF layout. No release blocker was found in this sample workflow.

## Format and workflow limits

- SciDoc is a local editor. Live collaboration is limited to clients connected to the same local server; the Git history does not synchronize remote contributors by itself.
- A `.scidoc` file is a portable copy of the saved workspace, not an autosaved live draft. Save manuscript edits first. Browser support determines whether **Save project** can update a chosen file or downloads another copy.
- Figure insertion accepts PNG and JPEG. A project archive has an 80 MiB expanded size limit. Journal profiles and CSL styles can change the appearance and completeness of bibliography entries, so review the target journal's output.
- WHO IRIS report links resolve through repository metadata. Other PDF links open the report entry form with a filename-derived title and require manual bibliographic review. License metadata is stored separately and is not automatically appended to bibliography text.
- Word section and caption numbers and cross-references are updateable fields. Citation and bibliography text is rendered at export time; re-export after changing references or citation style. The generic PDF and Word layouts are starting points for journal-specific templates.
