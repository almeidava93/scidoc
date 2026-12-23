# Distributing SciDoc

The [MIT License](../LICENSE) applies to SciDoc's original software and documentation. Dependencies, imported styles, fonts, tools and data keep their own terms. Manuscripts belong to their respective rights holders.

## What ships with a desktop build

Each installer includes SciDoc's license, privacy and signing policies, third-party notices, a list of TeX files and readable citeproc-js source. The **desktop-sources** artifact contains `SciDoc-third-party-sources.zip` for all platforms. The release workflow includes it in the draft and in SHA256SUMS. Users can install the app without downloading this ZIP.

Run `python3 scripts/package-sources.py` at the repository root with Python 3.10 or later. On Windows use `python`. The script verifies each entry in the [source lockfile](../resources/sources.sha256), checks the TeX inventory and writes the ZIP in `release/`. To check its contents, unpack the ZIP, change to its root directory and run `sha256sum -c SHA256SUMS`. With the same release's SciDoc checkout, follow the [desktop build instructions](desktop.md#develop-and-test).

### Review of the pinned inputs

- **Git** — The [dugite-native release](https://github.com/desktop/dugite-native/tree/v2.56.1-1) provides the binaries. [Staging](../scripts/stage-git.mjs) selects the Git executable for local history. It excludes the shell, network transports, credential managers, Git LFS and sample hooks. The ZIP's `native/` directory includes the packaging scripts and Git submodule at `03b41523c576f26ad34085378717a0c1b287470f` for Linux and macOS. Linux arm64 reports `2.56.1.dirty` because the upstream cross-build script edits the Makefile to select the target strip utility. Extract that source into the packaging repository's `git/` directory before following its build instructions.
- **Windows Git** — The [MinGit 2.56.1 package list](https://github.com/git-for-windows/git/releases/tag/v2.56.1.windows.1) identifies the UCRT64 packages. The Git source package includes the Windows tree and PKGBUILD. The four accompanying DLLs come from gettext 1.0-1, libiconv 1.19-1, PCRE2 10.49-1 and zlib 1.3.2-3. Their MSYS2 source packages include build recipes. Upstream notices remain under `git/ucrt64/share/licenses`.
- **Pandoc** — `native/` includes [Pandoc 3.9.0.2](https://github.com/jgm/pandoc/tree/3.9.0.2) with its build configuration. The [build plan check](#rechecking-the-pandoc-sources) covers the Haskell dependencies. See the [component terms](../resources/pandoc-COPYRIGHT.txt).
- **PDF export** — `native/` includes [Tectonic 0.17.0](https://github.com/tectonic-typesetting/tectonic/tree/tectonic%400.17.0). The [cache inventory](../resources/tex-files.txt) lists the SHA-256 digest, package and filename for each input from the v33 bundle. `tex/` contains [TeX Live 2021 final](https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2021/tlnet-final/) archives with sources and documentation where available. The package database's SHA-512 checksums were checked before pinning. The source job compares 372 unmodified files with their archives. Two upstream adaptations remove terminal input from `latex.ltx` and replace the external version check in `l3backend-xetex.def`. Tectonic supplies the one-line format entry point. TeX Live generates `language.dat`, `kanjix.map` and `pdftex.map`. Staging verifies all six against their bundle digests as well. Latin Modern and TeX Gyre fonts retain the GUST Font License and their manifests in the documentation archives.
- **Electron and npm** — Preserve the Electron and Chromium notices. [Staging](../scripts/stage-desktop.ts) reads installed production packages including Harper and KaTeX, and the packages Vite bundles into the page, such as the IBM Plex Sans and STIX Two Text fonts (OFL 1.1). The [supplemental notices](../resources/npm-notices.txt) cover packages without a separate license file. These use the npm authors and license declarations, the data-uri-to-buffer README, boolbase's ISC notice and the [Standard Webhooks libraries license](https://github.com/standard-webhooks/standard-webhooks/blob/daee8284cfe9d4e435ec16e3e68a8f30084d6aaf/libraries/LICENSE).
- **Data and optional tools** — Keep [CSL credits and CC BY-SA terms](../client/src/csl/README.md) in the styles. The [LiteLLM notice](../resources/litellm-LICENSE.txt) covers the model price data. LanguageTool and Temurin are separate upstream downloads.

### Rechecking the Pandoc sources

The original [release build](https://github.com/jgm/pandoc/actions/runs/23291135915) no longer exposes its job logs. We reconstructed the Windows executable's dependency graph from the upstream 3.9.0.2 tree using GHC 9.10.3, Cabal 3.14.2.0 and the Hackage index as of 2026-03-19 10:44:08 UTC. The following command is for that checkout with the package index available. Run the second command from SciDoc with the generated plan's path.

```sh
cabal build --dry-run --index-state=2026-03-19T10:44:08Z -fembed_data_files -fserver -flua pandoc-cli:exe:pandoc
python3 scripts/check-pandoc-plan.py /path/to/pandoc/dist-newstyle/cache/plan.json
```

The executable and its build tools resolve to 223 external source packages, four local Pandoc packages and 26 compiler packages. We checked source and revised Cabal file hashes for the 223 external packages against the historical index. The companion ZIP includes those sources, the Pandoc and GHC trees and additional conditional dependencies under `hs-extra/`.

We compared the version identifiers embedded in all five binaries with this reconstruction. Windows matched all 156 detected identifiers. Linux and macOS also use `unix-2.8.7.0`, shipped with the GHC source and included separately. The macOS comparison accounts for abbreviated names. This verifies the observable versions and the reconstruction. The upstream build could still differ for dependencies without embedded identifiers. Repeat the comparison when changing binaries.

### Before publishing any beta or stable release

1. Confirm that the source artifact and the installed notices match the binaries, including static libraries, native modules, runtime components and generated files. Review [GPL version 2, section 3](https://opensource.org/license/gpl-2.0) and each component's terms. Investigate any unaccounted dependencies or changes before publishing. GitHub's automatic source archive contains only SciDoc's repository.
2. When changing versions, review the upstream release and build recipes, check source checksums against upstream records and update the source lockfile, notices and cache inventory together. The source job checks the pinned downloads. It cannot discover new dependencies automatically.
3. Check the [release checklist](desktop.md#release-procedure) and record results in the draft. Keep source downloads available alongside the binaries.

### Citation engine

The npm metadata for `citeproc@2.5.0` lists `CPAL-1.0 OR AGPL-1.0`. The [published LICENSE](https://unpkg.com/citeproc@2.5.0/LICENSE) and the JavaScript header instead offer CPAL 1.0 or later or AGPL 3.0 or later. SciDoc uses the [CPAL 1.0](../resources/CPAL-1.0.txt) option for this component. The editor bundles a minified copy. The installed `citeproc-source` directory beside `third-party.txt` supplies the unmodified readable JavaScript, upstream notice, package metadata and CPAL text. Recheck this choice and any attribution requirements if the component or its use changes.

## Applying for Windows signing

SciDoc has no SignPath approval. Review the [Foundation terms](https://signpath.org/terms) again when preparing an [application](https://signpath.org/apply).

- Document a public release with an actual Windows installer, project history, maintenance and evidence of adoption or reputation. Approval is discretionary.
- Check that all distributed components meet the Foundation's open source requirements. Identify authors, reviewers and signing approvers. Verify multi-factor authentication, tag protection and review practices.
- Link the [code signing policy](../CODE_SIGNING.md) and [privacy policy](../PRIVACY.md) from the project and download pages. After approval, add the required provider credit and the actual publisher identity to the policy and release pages.
- After onboarding, configure a verifiable build and manual signing approval for SciDoc's own binaries. Verify the signed application before building the installer, then sign and verify the installer. Regenerate update metadata and hashes from the final files. Test a signed upgrade before enabling distribution.

The current stable workflow uses a Windows certificate supplied to electron-builder. Integrating the Foundation service requires a separate workflow change after onboarding.
