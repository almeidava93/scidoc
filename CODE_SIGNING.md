# Code signing policy

**Current status** — SciDoc's Windows preview installers are unsigned. SciDoc has no approved SignPath Foundation certificate. Do not treat a checksum as proof of publisher identity.

## Download and verification

Use [SciDoc releases](https://github.com/almeidava93/scidoc/releases) for public downloads. GitHub Actions test artifacts are temporary. For a Windows release, compare the SHA-256 digest from PowerShell with the entry for the same filename in the release's `SHA256SUMS` file.

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath .\SciDoc-VERSION-win-x64.exe
Get-AuthenticodeSignature -LiteralPath .\SciDoc-VERSION-win-x64.exe
```

Replace VERSION with the release version. Stop if a digest differs or a release advertised as signed lacks a valid signature from the stated publisher. Do not disable Windows security controls to run a download.

## Responsibilities

The [repository owner](https://github.com/almeidava93) maintains the release workflow, reviews contributed changes and decides whether to approve a release. These responsibilities include reviewing changes to dependencies, packaging resources, build scripts and workflows. Anyone with source or signing privileges must enable multi-factor authentication on GitHub and on the signing service. Outside contributions require maintainer review.

## Rules for signing

- Build from a reviewed commit using a verifiable CI run. Record the commit, workflow run, artifact names, hashes and release version.
- Require explicit maintainer approval for each signing request. Never submit arbitrary uploads or sign an unreviewed pull request.
- Limit a future Foundation signing configuration to approved SciDoc artifacts with the expected product name and version. Exclude upstream executables and libraries such as Git, Pandoc, Tectonic and the unmodified Electron runtime from signing requests. Retain upstream signatures.
- Verify the resulting signatures before publishing. Generate checksums and update metadata from the final distributed bytes. Review the draft and release notes before publication.
- If a download appears compromised, stop distribution, notify the signing service when applicable and investigate the build history before resuming releases.

See [Privacy policy](PRIVACY.md) for data handling and [installation and removal](https://github.com/almeidava93/scidoc/blob/main/docs/desktop.md) for changes to the user's computer.
