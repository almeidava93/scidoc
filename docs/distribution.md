# Distributing SciDoc

The [MIT License](../LICENSE) applies to SciDoc's original software and documentation. Dependencies, imported styles, fonts, tools and data keep their own terms. Manuscripts belong to their respective rights holders.

## Before distributing binaries

Use this checklist for every target, including betas. The [staging script](../scripts/stage-desktop.ts) generates a starting inventory in `build/third-party.txt` from locally installed production packages and notices in `resources/`. This cannot identify every file inside a native archive or a generated cache.

1. Compare each unpacked application with its inventory. Record the version, originating project, license, patches and archive digest for each component. Resolve missing or incompatible terms before distributing it.
2. Assemble corresponding source for the exact GPL binaries shipped, including platform patches, required dependencies and build and installation scripts. Attach the source archives alongside the binaries with checksums and clear download instructions. GitHub's automatic SciDoc source archive covers only this repository. Check [GPL version 2, section 3](https://opensource.org/license/gpl-2-0) and the terms shipped with each component.
3. Inspect the installed copy for readable notices, original credits, licenses and source files. Check the [release checklist](desktop.md#release-procedure) and record the results in the draft.

| Component | Review |
| --- | --- |
| Portable Git | The [archive manifest](../scripts/portable-git.json) pins [dugite-native v2.56.1-1](https://github.com/desktop/dugite-native/releases/tag/v2.56.1-1). Match the Git GPLv2 sources to each archive. Check bundled helpers, libraries and Windows-specific changes separately. |
| Pandoc | Match [3.9.0.2](https://github.com/jgm/pandoc/tree/3.9.0.2) to the [tool manifest](../server/tools.ts). Include the GPLv2-or-later terms and [component exceptions](../resources/pandoc-COPYRIGHT.txt). |
| Tectonic | Review the [0.17.0 license](../resources/tectonic-LICENSE.txt), linked libraries and every TeX package and font in the prepared cache. Remove or replace anything without redistribution rights. |
| Electron and npm packages | Preserve Electron and Chromium notices. Check the lockfile, native modules, renderer assets, KaTeX fonts and Harper resources against the staged notices. |
| Citation styles and pricing | Keep [CSL credits and CC BY-SA terms](../client/src/csl/README.md) in the styles. The [LiteLLM notice](../resources/litellm-LICENSE.txt) accompanies model pricing data. |
| Optional proofreading | LanguageTool and Temurin are separate downloads. Recheck licenses, notices and source availability before changing their delivery or bundling them. |

### Citation engine

The npm metadata for `citeproc@2.5.0` lists AGPL-1.0. The [published LICENSE](https://unpkg.com/citeproc@2.5.0/LICENSE) and the JavaScript header instead offer CPAL 1.0 or later or AGPL 3.0 or later. SciDoc uses the [CPAL 1.0](../resources/CPAL-1.0.txt) option for this component. The editor bundles a minified copy. The installed `citeproc-source` directory beside `third-party.txt` supplies the unmodified readable JavaScript, upstream notice, package metadata and CPAL text. Recheck this choice and any attribution requirements if the component or its use changes.

## Applying for Windows signing

SciDoc has no SignPath approval. Review the [Foundation terms](https://signpath.org/terms) again when preparing an [application](https://signpath.org/apply).

- Document a public release with an actual Windows installer, project history, maintenance and evidence of adoption or reputation. Approval is discretionary.
- Check that all distributed components meet the Foundation's open source requirements. Identify authors, reviewers and signing approvers. Verify multi-factor authentication, tag protection and review practices.
- Link the [code signing policy](../CODE_SIGNING.md) and [privacy policy](../PRIVACY.md) from the project and download pages. After approval, add the required provider credit and the actual publisher identity to the policy and release pages.
- After onboarding, configure a verifiable build and manual signing approval for SciDoc's own binaries. Verify the signed application before building the installer, then sign and verify the installer. Regenerate update metadata and hashes from the final files. Test a signed upgrade before enabling distribution.

The current stable workflow uses a Windows certificate supplied to electron-builder. Integrating the Foundation service requires a separate workflow change after onboarding.
