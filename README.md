# SciDoc

SciDoc is a desktop editor for scientific manuscripts. Write with numbered sections, equations, tables, figures, citations and cross-references, work with an AI model of your choice, save named versions, and export Word, LaTeX or PDF. It runs on your computer, needs no SciDoc account, and works offline except for reference lookups, AI providers and first-time downloads.

[Website and documentation](https://almeidava93.github.io/scidoc/) · [User guide](docs/user-guide.md) · [Desktop guide](docs/desktop.md) · [Privacy policy](PRIVACY.md) · [Code signing policy](CODE_SIGNING.md) · [Third-party software](docs/distribution.md)

## Download

The current release is **0.3.0-beta.3**, an unsigned beta for Windows x64 and Linux x64 and arm64. Its [release notes](docs/releases/v0.3.0-beta.3.md) list the files, explain how to verify them, and summarise what's new. Get it from [GitHub Releases](https://github.com/almeidava93/scidoc/releases). Use a copy of your manuscript and keep a separate backup.

There is no macOS download yet. Automatic updates are disabled in betas, so install new versions by hand.

## Features

- **Writing.** Numbered headings, rich text, footnotes, KaTeX equations, tables with merged cells, figures with captions, an appendix with its own numbering, and cross-references that renumber as you move sections. Autosave, comments, find and replace, focus mode and a journal-style word count.
- **References.** Search PubMed, arXiv, bioRxiv and medRxiv; look up a DOI, webpage or report; import or paste BibTeX, RIS, CSL JSON, MEDLINE or EndNote XML. Cite from the library and switch among nine built-in citation styles or your own CSL. Keep searchable notes on what you read.
- **AI chat.** Connect Anthropic, OpenAI, Google Gemini, any OpenAI-compatible endpoint or a local Ollama model. The chat reads the manuscript with tools and proposes edits, additions and title or abstract changes as suggestions you accept or ignore. Ask `@ai` in a comment, dictate with a local Whisper model or a provider, and see what each request costs.
- **Spelling and grammar.** LanguageTool for about 30 languages and Harper for English, both running locally.
- **Versions.** Save named versions with Git and compare any two side by side, down to the word, the authors and the reference library.
- **Export.** Word with live fields, a LaTeX ZIP with BibLaTeX or natbib, and PDF through the bundled Pandoc and Tectonic. Named styles set the look, or use a journal's own LaTeX files, a reference DOCX, a LaTeX template and a citation style.
- **Projects.** A portable `.scidoc` file holds the manuscript, figures, references and history. A live draft lets two windows edit together.

The [user guide](docs/user-guide.md) explains each feature in detail.

## Privacy

Manuscripts stay on your computer. Manuscript text goes only to services you set up and use: the AI connection you choose, when you send a message; a provider's speech API, if you dictate through one; and an external LanguageTool server, if you configure one. Reference lookups send only your search terms, identifiers or URLs. API keys are kept in the operating system's credential store. See the [privacy policy](PRIVACY.md).

## Develop

Use Node.js 22.13 or newer in the 22 series, or Node.js 24 or newer.

```sh
npm ci
npm run dev
```

Open [http://127.0.0.1:4317](http://127.0.0.1:4317). The workspace defaults to `.scidoc/workspace` in the checkout; set `SCIDOC_WORKSPACE` and `SCIDOC_PORT` to change it or the port.

`npm ci` also downloads Pandoc, Tectonic, LanguageTool and a Java runtime into `.tools/`, checked against pinned SHA-256 digests: about 360 MB on the first install. Set `SCIDOC_SKIP_TOOLS=1` to use Pandoc and Tectonic from PATH instead, or `SCIDOC_SKIP_LANGUAGETOOL=1` to skip LanguageTool. Run `npm run tools` to retry a failed download.

| Task | Command |
| --- | --- |
| Run the desktop app | `npm run desktop` |
| Build installers for this OS and CPU (into `release/`) | `npm run package:desktop` |
| Lint and type-check | `npm run lint` and `npm run build` |
| Browser tests (install Chromium once with `npx playwright install chromium`) | `npm test` |
| LaTeX fixture checks | `python -B -m unittest discover -s fixtures/export` |
| Refresh the bundled AI price list | `npm run prices` |
| Build the website into `dist-site` | `npm run site` |
| Retake the website's screenshots | `npm run site:screenshots` |

The browser tests start their own server on port 4318 and, with Pandoc and Tectonic available, export DOCX, LaTeX and PDF. See the [export fixture notes](fixtures/export/README.md). The [desktop guide](docs/desktop.md) covers packaging, signing and the release checklist.

## Contribute

Work on a feature branch and open a pull request that links its issue. `main` is protected: **App checks** and **LaTeX fixture checks** must pass, the branch must be up to date, and conversations must be resolved, for administrators too.

Background: the [implementation plan](PLAN.md), the [project file format](docs/project-format.md), and the release checks for [v0.1](docs/release-v0.1.md) and [v0.2](docs/release-v0.2.md).

## License

SciDoc's original code is available under the [MIT License](LICENSE). Third-party software and data keep their own licenses, listed in [third-party software](docs/distribution.md). Your manuscripts are outside the scope of this license.
