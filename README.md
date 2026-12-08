# SciDoc

SciDoc is a local scientific manuscript editor. The current build opens a basic rich-text editor in a browser and creates a workspace on disk. Draft edits live in the browser session.

## Run locally

Use Node.js 22.12 or newer in the 22 series, or Node.js 24 or newer.

```sh
npm ci
npm run dev
```

Open [http://127.0.0.1:4317](http://127.0.0.1:4317). The Node.js process serves both the editor and its workspace API on loopback. The default workspace is `.scidoc/workspace` in this checkout. Set `SCIDOC_WORKSPACE` to choose a different directory and `SCIDOC_PORT` to use another port. The server prints both values at startup.

## Test the editor

With the dev server running, type `Methods` in the editor and select **Heading 1** from the style menu. Press Enter and try **Bold** and **Bullets** on the next line. Refreshing clears the session draft in this version.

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

The private repository's current GitHub plan does not support branch protection. Until enforcement is available, use pull requests and verify both checks before merging. When protection becomes available, require pull requests and both checks on `main`, apply the rule to administrators, and disallow force pushes and deletion.

The [implementation plan](PLAN.md) covers the editor, collaboration, and Git history. The [export fixtures](fixtures/export/README.md) document the DOCX, LaTeX, and PDF feasibility checks.
