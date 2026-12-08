# Local editor v0.1 release check

This check uses a fresh checkout and a separate workspace so it cannot change a working manuscript.

## Install and run

Install Node.js 22.13+ (22 series) or 24+, Git, Pandoc 3, and Tectonic. Add all four executables to `PATH`. Tectonic needs network access the first time it fetches TeX packages. Install Playwright Chromium for browser tests.

```powershell
git clone https://github.com/almeidava93/scidoc.git
cd scidoc
npm ci
npx playwright install chromium
$env:SCIDOC_WORKSPACE = Join-Path (Get-Location) '.scidoc/manual-release-workspace'
npm run dev
```

Open `http://127.0.0.1:4317`. The workspace path printed by the server is where `manuscript.json`, `live-draft.sqlite`, and `versions.git` are stored. The server binds to loopback; the live URL is for other windows on this computer.

## Sample paper workflow

1. Add a title, authors, abstract, a Heading 1 **Methods**, a Heading 2 **Calibration**, and a Heading 1 **Results**. Add a paragraph, equation, table, and a PNG or JPEG figure from the workspace. Insert cross-references to the scientific blocks.
2. Open **References**. Import `fixtures/export/references.bib`, insert a citation group, select a citation style, and save the manuscript.
3. Choose **Open live draft** and open the same URL in a second window. Edit different paragraphs and metadata in both. Confirm both windows show both edits, then use **Save manuscript** in a live window.
4. Create a named version in **Version history**. Change and save the manuscript, compare it with the version, then restore the version. Confirm the old content and referenced figure return. Reload any live windows after restore; stale drafts cannot save over it.
5. Export **Word (DOCX)**, **LaTeX (ZIP)**, and **PDF**. Open the DOCX in Word, extract the ZIP into a fresh directory and compile `main.tex` with `tectonic main.tex`, and inspect every PDF page. Check heading numbers, math, tables, figures, citations, bibliography, and links.

The automated equivalent uses isolated workspaces and generated sample papers:

```powershell
npm run lint
npm run build
$env:SCIDOC_TEST_EXPORTS = '1'
npm test
python -B -m unittest discover -s fixtures/export
```

## Validation record

On 8 December 2026, a fresh local clone installed with `npm ci`. Lint, TypeScript build, all 28 Playwright tests, and the LaTeX fixture test passed. The browser tests exercised two live windows, concurrent edits, a server restart, named Git versions and restore, and DOCX, LaTeX, and PDF export from the saved calibration manuscript. The LaTeX fixture compiled from a fresh ZIP extraction. Its two-page PDF was rendered and visually inspected: headings, equation, table, figure, citations, and bibliography were legible. The fixture DOCX opened in Microsoft Word as two pages with the expected math, figure, table, links, and references. The app's DOCX output was checked by the export test for these structures and citation content.

## Format limits

| Format | Current behavior |
| --- | --- |
| DOCX | Word headings, equation, figure, and table remain editable structures. Heading numbers, captions, citations, and bibliography are rendered text. Moving sections in Word will not renumber them, and Word's source manager has no linked citation records. Word opened the sample on this machine, but the installed copy has an expired license, so editing in Word could not be checked in this release run. |
| LaTeX ZIP | Contains `main.tex`, `references.json`, and referenced figures. It compiles with Tectonic. Citation text and heading numbers are generated at export time; edit the SciDoc manuscript and export again to recalculate them. A journal-specific template may require an export profile. |
| PDF | Uses the LaTeX pipeline and is a submission preview, not an editable manuscript. Font and page layout can change with a journal template or TeX installation, so inspect each exported PDF before submitting. |

The first release is local only. Collaboration works between windows connected to the same local server. It does not include remote accounts, permissions, or hosted synchronization.

No unresolved blocker was found in the automated workflow. Word editing remains an unverified manual check on this computer because Word is unlicensed.
