const { arch, platform } = process;
const signed = process.env.SCIDOC_SIGN === "1";

module.exports = {
  extraMetadata: { releaseBuild: signed },
  appId: "io.github.almeidava93.scidoc",
  productName: "SciDoc",
  artifactName: "SciDoc-${version}-${os}-${arch}.${ext}",
  directories: { output: "release", buildResources: "build" },
  files: ["dist/**/*", "runtime/**/*", "package.json"],
  asarUnpack: ["**/*.node"],
  npmRebuild: false,
  forceCodeSigning: signed && platform !== "linux",
  icon: "build/icon.png",
  extraResources: [
    { from: ".tools/desktop-git", to: "git" },
    { from: ".tools", to: "tools", filter: ["pandoc-3.9.0.2/**/*", "tectonic-0.17.0/**/*", "tectonic-cache/**/*", "tectonic-cache/.scidoc-warm"] },
    { from: "LICENSE", to: "LICENSE.txt" },
    { from: "build/citeproc-source", to: "citeproc-source" },
    { from: "PRIVACY.md", to: "PRIVACY.md" },
    { from: "CODE_SIGNING.md", to: "CODE_SIGNING.md" },
    { from: "build/third-party.txt", to: "third-party.txt" },
  ],
  fileAssociations: [{ ext: "scidoc", name: "SciDoc manuscript", role: "Editor", mimeType: "application/vnd.scidoc+zip" }],
  publish: { provider: "github", owner: "almeidava93", repo: "scidoc", releaseType: "draft",
    channel: platform === "darwin" && arch === "arm64" ? "latest-arm64" : "latest" },
  win: { target: "nsis" },
  nsis: { oneClick: false, perMachine: false, allowToChangeInstallationDirectory: true, deleteAppDataOnUninstall: false },
  mac: { category: "public.app-category.productivity", target: ["dmg", "zip"], hardenedRuntime: true,
    ...(signed ? { notarize: true } : { identity: null }) },
  linux: { category: "Office", target: ["AppImage", "deb"], executableName: "scidoc",
    maintainer: "SciDoc <almeidava93@users.noreply.github.com>" },
};
