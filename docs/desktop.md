# SciDoc desktop

## Install

Use the [published releases](https://github.com/almeidava93/scidoc/releases) when a desktop build is available. Until the first signed release, the PR artifacts are **unsigned test builds**. Keep separate backups of real manuscripts. Do not disable OS security protections to run an untrusted build.

| Computer | Download | Installation |
| --- | --- | --- |
| Windows x64 | `win-x64.exe` | Run the installer and choose the destination. |
| Apple silicon Mac | `mac-arm64.dmg` | Open the disk image and drag SciDoc into Applications. |
| Intel Mac | `mac-x64.dmg` | Open the disk image and drag SciDoc into Applications. |
| Linux x64 or ARM64 | Matching `.AppImage` or `.deb` | Make the AppImage executable and run it, or install the local Debian package with your package manager. |

These are filename suffixes. Choose the CPU shown by About This Mac or `uname -m` on Linux (x86_64 means x64, aarch64 means arm64). AppImage may need FUSE and desktop integration for file associations. Use the Debian package on supported Debian-based systems if those are unavailable. Compare the download's SHA-256 digest to SHA256SUMS from the same release. ZIPs, blockmaps and YAML files support updates.

### Your work

- **File → Open project** imports a validated copy into the working area. Opening the same file again creates a new working copy. Use **Open recent** to resume an existing one. Close other live windows before switching projects.
- Autosave protects the working copy. Use **File → Save project** to choose a portable `.scidoc` file, **Save** to update it and **Save As** to change the destination. If another program changed the file, choose a different name and compare the copies before replacing anything.
- To migrate from a source checkout, save the live draft explicitly, export each manuscript using **Save project** with Git available and keep the checkout intact. Open the copy in the desktop app and verify the figures, profiles and version history. Review [the archive format](project-format.md) for exclusions.
- For a complete local backup, quit SciDoc and copy the user data directory as well as the portable files. The default Electron data folder is SciDoc under %APPDATA% on Windows, ~/Library/Application Support on macOS or $XDG_CONFIG_HOME (normally ~/.config) on Linux. The workspace is in `manuscripts`. Preferences and file links are separate. API secrets stay in the OS credential store. Unlock the system keyring if storing a key fails. Linux requires a working Secret Service provider.
- English proofreading runs locally with Harper. **Tools → Multilingual proofreading** downloads LanguageTool and a private Java runtime. Restart after installation. A cancelled or failed install can be retried. The standard PDF workflow uses a prepared cache. Additional languages and custom templates may need internet access for more TeX resources.
- **Help → Check for updates** reports updates in official release builds. Defer a restart until manuscripts are saved. For Debian installations, use the release link and the system package manager. If an update fails, keep the current app and retry later or reinstall a verified installer. Retain the user data directory. Back up before downgrading.

## Develop and test

Use a supported Node release from package.json, with npm and tar. On a clean checkout use `npm ci`. Set `SCIDOC_SKIP_TOOLS=1` to skip the development tool download. Packaging stages the required tools regardless. The default `npm run dev` workflow is still available.

| Command | Purpose |
| --- | --- |
| `npm run desktop` | Build and open the Electron editor. |
| `npm run build:desktop` | Type-check, build the renderer and compile the backend, preload and host. |
| `npm run test:runtime` | Exercise the compiled server in a temporary workspace with Git. |
| `npm run test:desktop` | Exercise Electron with a temporary profile. Set SCIDOC_EXECUTABLE to the absolute packaged executable to include offline exports. |
| `npm run package:desktop` | Stage native resources and create local packages under release/ without publishing. |
| `node scripts/check-artifacts.mjs` | Validate the downloads and embedded updater checksums in a clean output folder. |

Build on the target OS and CPU. CI uses [GitHub-hosted runners](https://docs.github.com/en/actions/reference/runners/github-hosted-runners) for Windows x64, macOS Intel and Apple silicon, and Ubuntu x64 and arm64. These are build environments. Record supported end-user OS versions after clean-machine testing. For Linux build dependencies see the [desktop workflow](../.github/workflows/desktop.yml).

The backend uses a private loopback port assigned at launch. The host adds a random session header to requests for that origin and its WebSocket endpoint. The sandboxed editor invokes a small preload API for preferences, file dialogs and updates. Executables and the TeX seed are read from packaged resources. Writeable files live under the user profile. The price list, CSL files, web fonts and Harper WASM are application assets.

## Release procedure

1. Review dependencies and their redistribution terms. Include corresponding source for the precise shipped GPL components and required notices alongside binaries. Review the TeX cache contents, Git helpers and optional language tools. The generated third-party notice is an inventory aid. Resolve any missing notices or source obligations before publication.
2. Run the PR or manual desktop workflow on the release commit. These branch builds have no signing secrets. Review all five jobs and the browser and export CI results. Keep the build directories clean between versions.
3. Restrict version tags to trusted maintainers. Configure repository Actions secrets for Windows (`WINDOWS_CERTIFICATE`, `WINDOWS_CERTIFICATE_PASSWORD`, base64 PFX) and macOS (`MAC_CERTIFICATE`, `MAC_CERTIFICATE_PASSWORD`, base64 Developer ID Application P12, plus `APPLE_ID`, `APPLE_TEAM_ID`, `APPLE_APP_SPECIFIC_PASSWORD`). Protect signing keys and use a compatible signing service if the Windows certificate is hardware-backed.
4. After merge, update the package and lockfile version together before creating a matching stable `vX.Y.Z` tag on the reviewed commit. A tag push reuses the CI workflow and builds signed installers. Missing signing credentials fail the release. Only the final job can create a draft. Check the draft contains every target, updater manifest and checksum, with separate macOS channels and matching ARM64 metadata. Never publish PR artifacts as official updates.
5. Verify installed copies using the checklist below. Attach source materials and complete the release notes, including tested systems and actual sizes. Publish manually only after review. If any check fails, leave the release unpublished and fix it. Use a new higher version for a correction to an already published release.

### Release evidence to record for each target

- [ ] Install on a clean machine with no system Git, Pandoc, Java or Node. Verify OS trust prompts, application icon, association, clipboard, keyboard shortcuts, startup and exit. Record OS, CPU, package size and installed size.
- [ ] Repeat the [submission walk-through](release-v0.2.md). Open a project produced on another OS, including a figure, references, comments, journal profile and versions. Verify two live editors, save, compare and restore. Interrupt a write and check draft recovery.
- [ ] Disconnect the network. Export DOCX, LaTeX and PDF. Inspect their contents, including figures, equation layout and citation fields. Test English checking, then reconnect to install multilingual proofreading. Cancel, retry, restart and test offline again.
- [ ] Test a mock AI connection using a disposable key, then lock and unlock the keyring. Verify secrets are absent from disk settings, project archives and logs.
- [ ] Upgrade between two controlled signed builds. Exercise deferred restart, an interrupted or invalid download, open live drafts, file links, preferences and test credentials. Confirm rollback or reinstall from a verified package works. Remove the test key.
- [ ] Uninstall and reinstall. Verify external documents and the working profile survive and no backend or Java service remains after quitting.
