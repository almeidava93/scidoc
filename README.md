# SciDoc

SciDoc is a local scientific manuscript editor. The editor supports numbered headings and scientific blocks, rich text, editable equations and tables, and cross-references. A versioned snapshot stores the manuscript, its title, authors, abstract, and bibliography. The schema also preserves citation groups and figure asset paths and captions.

## Run locally

Use Node.js 22.12 or newer in the 22 series, or Node.js 24 or newer.

```sh
npm ci
npm run dev
```

Open [http://127.0.0.1:4317](http://127.0.0.1:4317). The Node.js process serves both the editor and its workspace API on loopback. The default workspace is `.scidoc/workspace` in this checkout. Set `SCIDOC_WORKSPACE` to choose a different directory and `SCIDOC_PORT` to use another port. The server prints both values at startup.

## Test the editor

With the dev server running, type `Methods` in the editor and select **Heading 1** from the style menu. Press Enter and try **Bold** and **Bullets** on the next line. Give the manuscript a title and click **Save**. Reload the page to confirm the saved edits return. The snapshot lives in `manuscript.json` in your workspace. A stale draft cannot overwrite a version saved from another window.

Click a heading in **Outline** to jump to it. Use the arrows to move a section among its siblings, including its content and subsections. From a body paragraph, use **Cross-reference** to insert a link to a section, equation, figure, or table. Moving sections with the outline preserves link targets and recalculates the visible numbers. Removing a target leaves a visible missing reference.

Open **References** and use **Search PubMed** to find a title, author, or keyword, or paste a PMID or PubMed article link. Choose **Add to library** on a result. You can also use **Import bibliography** for BibTeX and BibLaTeX (`.bib`), RIS (`.ris`), CSL JSON (`.json`), and PubMed/MEDLINE (`.nbib`) exports. Existing entries keep their citation keys when a duplicate is found.

For a DOI lookup, choose **DOI** from the **Source** menu, paste the identifier or its `doi.org` link, and add the result to your library. Both PubMed and DOI lookups use the network.

Choose **Webpage** from the **Source** menu in **References** and enter a public page URL. When you leave the URL field, SciDoc fills in the details the page publishes. **Retrieve details** retries the lookup. Review the title, website name, author, publication date, and access date before adding the webpage. You can fill in missing details manually.

Use **Filter library** to find a saved entry by title, author, year, DOI, PMID, or citation key. Select one or more entries, add page, chapter, or section locators as needed, and choose **Insert citation**. Click **Save** to keep the library and citation group with the manuscript. Citations display their keys until CSL styling is implemented.

Run the automated checks from the checkout root. Install Playwright's Chromium once before running the browser tests.

```sh
npm run lint
npm run build
npx playwright install chromium
npm test
python -B -m unittest discover -s fixtures/export
```

The browser tests launch an isolated local server on port 4318. The Python checks require Pandoc on PATH and verify both LaTeX bundles. The [export fixture notes](fixtures/export/README.md) cover the Word and Tectonic checks.

## Contribute

Create a feature branch, link the relevant issue in a pull request, and wait for **App checks** and **LaTeX fixture checks** to pass before merging to `main`. CI runs linting, the TypeScript build, Playwright, and the LaTeX bundle tests on pull requests and pushes to `main`.

GitHub protects `main`. Pull requests must pass both checks, be up to date with `main`, and have resolved conversations. The rule applies to administrators, and force pushes and deletion are disabled.

The [implementation plan](PLAN.md) covers the editor, collaboration, and Git history. The [export fixtures](fixtures/export/README.md) document the DOCX, LaTeX, and PDF feasibility checks.
