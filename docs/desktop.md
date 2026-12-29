# SciDoc desktop

[Code signing policy](../CODE_SIGNING.md) · [Privacy policy](../PRIVACY.md) · [Third-party software](distribution.md)

## Install

Download SciDoc from its [published releases](https://github.com/almeidava93/scidoc/releases). The current ones are **unsigned betas** for Windows and Linux; there is no macOS download yet. Check the release notes for limitations, and keep separate backups of real manuscripts. Do not disable OS security protections to run an untrusted build.

| Computer | Download | Installation |
| --- | --- | --- |
| Windows x64 | `win-x64.exe` | Run the installer and choose the destination. |
| Apple silicon Mac (not yet available) | `mac-arm64.dmg` | Open the disk image and drag SciDoc into Applications. |
| Intel Mac (not yet available) | `mac-x64.dmg` | Open the disk image and drag SciDoc into Applications. |
| Linux x64 or ARM64 | Matching `.AppImage` or `.deb` | Make the AppImage executable and run it, or install the local Debian package with your package manager. |

These are filename suffixes. Choose the CPU shown by About This Mac or `uname -m` on Linux (x86_64 means x64, aarch64 means arm64). AppImage may need FUSE and desktop integration for file associations. Use the Debian package on supported Debian-based systems if those are unavailable. Compare the download's SHA-256 digest to SHA256SUMS from the same release. ZIPs, blockmaps and YAML files support updates.

### Remove SciDoc

Quit the app before uninstalling. On Windows, go to **Settings → Apps → Installed apps → SciDoc → Uninstall**. On macOS, move SciDoc from Applications to Trash. On Linux, remove the Debian package using your package manager or delete the AppImage and any shortcut you created. Installation may create launcher entries, shortcuts and a file association for `.scidoc`. The working profile, downloaded language tools and saved documents can remain on disk. Back up your work before removing any user data. See the [privacy policy](../PRIVACY.md#control-and-removal) for removing credentials.

### Your work

- **File → Open project** imports a validated copy into the working area. Opening the same file again creates a new working copy. Use **Open recent** to resume an existing one. Close other live windows before switching projects.
- Autosave protects the working copy. Use **File → Save project** to choose a portable `.scidoc` file, **Save** to update it and **Save As** to change the destination. If another program changed the file, choose a different name and compare the copies before replacing anything.
- To migrate from a source checkout, save the live draft explicitly, export each manuscript using **Save project** with Git available and keep the checkout intact. Open the copy in the desktop app and verify the figures, profiles and version history. Review [the archive format](project-format.md) for exclusions.
- For a complete local backup, quit SciDoc and copy the user data directory as well as the portable files. The default Electron data folder is SciDoc under %APPDATA% on Windows, ~/Library/Application Support on macOS or $XDG_CONFIG_HOME (normally ~/.config) on Linux. The workspace is in `manuscripts`. Preferences and file links are separate. API secrets stay in the OS credential store. Unlock the system keyring if storing a key fails. Linux requires a working Secret Service provider.
- English proofreading runs locally with Harper. **Tools → Multilingual proofreading** downloads LanguageTool and a private Java runtime. Restart after installation. A cancelled or failed install can be retried. The standard PDF workflow uses a prepared cache. Additional languages and custom templates may need internet access for more TeX resources.
- **Help → Check for updates** reports updates in official release builds. Defer a restart until manuscripts are saved. For Debian installations, use the release link and the system package manager. If an update fails, keep the current app and retry later or reinstall a verified installer. Retain the user data directory. Back up before downgrading.

## Develop and test

The desktop builds attached to pull requests are unsigned test builds. Never offer them as releases.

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

1. Review [redistribution terms and corresponding source](distribution.md) for all included software. Restrict version tags to trusted maintainers. Use multi-factor authentication and review all changes to the release workflow.
2. Choose the release type below. Update the root version in both package files together, for example with `npm version 0.3.0-beta.1 --no-git-tag-version`. Commit those changes for review. The example version does not reserve a release number.
3. Run the PR or manual desktop workflow. These builds are unsigned, even when manually run on a tag. Review all five targets and the app and export checks. After merge, push a matching version tag on the reviewed commit. Only a tag push can create a release draft.
4. Inspect the draft and verify the installed packages using the checklist below. Verify SciDoc-third-party-sources.zip and its checksum against the matching workflow run. Complete the release notes with the supported systems, sizes and known limitations. Publish manually only after review. If a published release needs correction, use a higher version.
5. Publishing the release also publishes the [website](https://almeidava93.github.io/scidoc/) with links to it (see [pages.yml](../.github/workflows/pages.yml)). If the interface changed, run `npm run site:screenshots` before the release, and look at the images.

### Unsigned beta

Add the release notes and download instructions under `docs/releases/` using the tag as the filename, for example [v0.3.0-beta.1.md](releases/v0.3.0-beta.1.md). A tag like `v0.3.0-beta.1` creates a draft prerelease with those notes. The beta number must be a positive integer without leading zeros. The workflow checks all five targets and selects the Windows x64 installer, Linux x64 and arm64 AppImages and Debian packages, the companion source ZIP and SHA256SUMS. It excludes macOS downloads and updater files. Verify the unsigned warning, disabled automatic updates and prerelease designation before publication. Windows users need only the .exe to install.

### Stable release

A tag like `v0.3.0` requires signing credentials. The current workflow uses Windows secrets `WINDOWS_CERTIFICATE` (base64 PFX) and `WINDOWS_CERTIFICATE_PASSWORD`. macOS uses `MAC_CERTIFICATE` (base64 Developer ID Application P12), `MAC_CERTIFICATE_PASSWORD`, `APPLE_ID`, `APPLE_TEAM_ID` and `APPLE_APP_SPECIFIC_PASSWORD`. Missing credentials fail the release. See [Windows signing plans](distribution.md#applying-for-windows-signing) for the proposed service integration.

Check the draft for signed Windows installers, signed and notarized macOS packages, Linux packages, updater manifests and checksums. Confirm separate macOS channels and matching ARM64 metadata. Never publish PR artifacts as official updates.

### Release evidence to record for each target

- [ ] Install on a clean machine with no system Git, Pandoc, Java or Node. Verify OS trust prompts, application icon, association, clipboard, keyboard shortcuts, startup and exit. Record OS, CPU, package size and installed size.
- [ ] Repeat the [submission walk-through](release-v0.2.md). Open a project produced on another OS, including a figure, references, comments, journal profile and versions. Verify two live editors, save, compare and restore. Interrupt a write and check draft recovery.
- [ ] Disconnect the network. Export DOCX, LaTeX and PDF. Inspect their contents, including figures, equation layout and citation fields. Test English checking, then reconnect to install multilingual proofreading. Cancel, retry, restart and test offline again.
- [ ] Test a mock AI connection using a disposable key, then lock and unlock the keyring. Verify secrets are absent from disk settings, project archives and logs.
- [ ] For a beta, confirm that SciDoc makes no automatic update check. For a stable release, upgrade between two controlled signed builds. Exercise deferred restart, an interrupted or invalid download, open live drafts, file links, preferences and test credentials. Confirm rollback or reinstall from a verified package works. Remove the test key.
- [ ] Uninstall and reinstall. Verify external documents and the working profile survive and no backend or Java service remains after quitting.
