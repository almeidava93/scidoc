import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The export tools SciDoc ships with. `npm ci` (or `npm run tools`) downloads the official release
 * for this computer into `.tools/`, checks it against the SHA-256 below, and fetches the TeX
 * packages PDF export needs, so exporting never depends on what the user has installed.
 */
export type ToolName = "pandoc" | "tectonic";
export type ToolArchive = { url: string; sha256: string; size: number; binary: string };

const pandocVersion = "3.9.0.2";
const tectonicVersion = "0.17.0";
const pandocRelease = `https://github.com/jgm/pandoc/releases/download/${pandocVersion}`;
const tectonicRelease = `https://github.com/tectonic-typesetting/tectonic/releases/download/tectonic%40${tectonicVersion}`;

export const toolVersions: Record<ToolName, string> = { pandoc: pandocVersion, tectonic: tectonicVersion };

/** Release archives by `${process.platform}-${process.arch}`, with the path of the program inside each archive. */
export const toolArchives: Record<string, Record<ToolName, ToolArchive>> = {
  "win32-x64": {
    pandoc: { url: `${pandocRelease}/pandoc-${pandocVersion}-windows-x86_64.zip`, size: 41250425,
      sha256: "c97542f2800f446e788d9f74237856d995421ad1bb3cc8324286840c5f272d3a", binary: `pandoc-${pandocVersion}/pandoc.exe` },
    tectonic: { url: `${tectonicRelease}/tectonic-${tectonicVersion}-x86_64-pc-windows-msvc.zip`, size: 21060223,
      sha256: "f61ce51f0b0ade1015b7de7ef368541c5424e9756ecbd0d7af97d6d48030845f", binary: "tectonic.exe" },
  },
  "darwin-arm64": {
    pandoc: { url: `${pandocRelease}/pandoc-${pandocVersion}-arm64-macOS.zip`, size: 36687858,
      sha256: "6e9eca844076bcbb599bbeebbba78a70f93b5307782b85c2c272872812c88875", binary: `pandoc-${pandocVersion}-arm64/bin/pandoc` },
    tectonic: { url: `${tectonicRelease}/tectonic-${tectonicVersion}-aarch64-apple-darwin.tar.gz`, size: 21704674,
      sha256: "a3f1cac7c5678f01661a92212f58480ae3b0634115d880dbc59e2953ded45667", binary: "tectonic" },
  },
  "darwin-x64": {
    pandoc: { url: `${pandocRelease}/pandoc-${pandocVersion}-x86_64-macOS.zip`, size: 25764704,
      sha256: "b9fbceabccbc8f34ac021a50483fc32f8160568d0b4b2c22d81bb29e3054fd82", binary: `pandoc-${pandocVersion}-x86_64/bin/pandoc` },
    tectonic: { url: `${tectonicRelease}/tectonic-${tectonicVersion}-x86_64-apple-darwin.tar.gz`, size: 21790177,
      sha256: "7c90ef5b6ddb1eb1937e4337add5237b79338e4b9676459fa91187d24d6cdf80", binary: "tectonic" },
  },
  "linux-x64": {
    pandoc: { url: `${pandocRelease}/pandoc-${pandocVersion}-linux-amd64.tar.gz`, size: 34520947,
      sha256: "a69abfababda8a56969a254b09f9553a7be89ddec00d4e0fe9fd585d71a67508", binary: `pandoc-${pandocVersion}/bin/pandoc` },
    tectonic: { url: `${tectonicRelease}/tectonic-${tectonicVersion}-x86_64-unknown-linux-musl.tar.gz`, size: 10151914,
      sha256: "8533d07f9ccbd7a65824b9e0459041bca34af1eb33daba48f59215593753a3b7", binary: "tectonic" },
  },
  "linux-arm64": {
    pandoc: { url: `${pandocRelease}/pandoc-${pandocVersion}-linux-arm64.tar.gz`, size: 36948718,
      sha256: "b6d21e8f9c3b15744f5a7ab40248019157ed7793875dbe0383d4c82ff572b528", binary: `pandoc-${pandocVersion}/bin/pandoc` },
    tectonic: { url: `${tectonicRelease}/tectonic-${tectonicVersion}-aarch64-unknown-linux-musl.tar.gz`, size: 9926834,
      sha256: "b10954a95404f3ab2328d2fa59a5ebab8e657f893fab096f98be8db7c0c979b8", binary: "tectonic" },
  },
};

/** Where bundled tools live: `.tools/` in the SciDoc folder, or SCIDOC_TOOLS_DIR. */
export const toolsDirectory = process.env.SCIDOC_TOOLS_DIR
  ?? join(fileURLToPath(new URL("..", import.meta.url)), ".tools");

export const platformKey = `${process.platform}-${process.arch}`;
const executable = (name: ToolName) => process.platform === "win32" ? `${name}.exe` : name;

/** The installed program for a tool, as `.tools/<name>-<version>/<name>`. */
export function bundledToolPath(name: ToolName) {
  return join(toolsDirectory, `${name}-${toolVersions[name]}`, executable(name));
}

/** Tectonic keeps the TeX packages it downloads next to the bundled program. */
export const tectonicCacheDirectory = process.env.SCIDOC_TEX_CACHE ?? join(toolsDirectory, "tectonic-cache");

/** The command to run: the bundled program when installed, otherwise one on PATH. */
export function toolCommand(name: ToolName) {
  const bundled = bundledToolPath(name);
  return process.env.SCIDOC_TEX_CACHE || existsSync(bundled) ? bundled : name;
}

/** Environment for running a tool: Tectonic reads and fills SciDoc's own package cache. */
export function toolEnvironment(name: ToolName): NodeJS.ProcessEnv {
  return name === "tectonic" ? { ...process.env, TECTONIC_CACHE_DIR: tectonicCacheDirectory } : process.env;
}

/**
 * LanguageTool (https://languagetool.org, LGPL-2.1) checks spelling and grammar in about 30 languages.
 * It runs on Java, so SciDoc also bundles Eclipse Temurin's Java runtime (GPLv2 with the Classpath
 * Exception). Both are whole folders rather than one program.
 */
export type FolderArchive = { url: string; sha256: string; size: number; root: string };

const javaVersion = "21.0.13.1+2";
const temurin = "https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2";
const javaRoot = `jdk-${javaVersion}-jre`;
export const languageToolVersion = "6.6";

/** LanguageTool publishes no checksum; this is the SHA-256 of the 6.6 download, pinned on 2026-12-09. */
export const languageToolArchive: FolderArchive = {
  url: `https://languagetool.org/download/LanguageTool-${languageToolVersion}.zip`, size: 251998221,
  sha256: "53600506b399bb5ffe1e4c8dec794fd378212f14aaf38ccef9b6f89314d11631", root: `LanguageTool-${languageToolVersion}`,
};

/** Temurin Java 21 runtimes, with Adoptium's published SHA-256 digests, and where `java` is inside each. */
export const javaArchives: Record<string, FolderArchive & { java: string }> = {
  "win32-x64": { url: `${temurin}/OpenJDK21U-jre_x64_windows_hotspot_21.0.13.1_2.zip`, size: 49108427,
    sha256: "e15ee1e54a5a3b38027a09cedfa87bc3348d7dd3ce50866dd3d9671d7fffc6c1", root: javaRoot, java: "bin/java.exe" },
  "darwin-arm64": { url: `${temurin}/OpenJDK21U-jre_aarch64_mac_hotspot_21.0.13.1_2.tar.gz`, size: 47946379,
    sha256: "848feb1906c7de79de4f8391636042193fbd46eff86e26299506c4656f62c260", root: javaRoot, java: "Contents/Home/bin/java" },
  "darwin-x64": { url: `${temurin}/OpenJDK21U-jre_x64_mac_hotspot_21.0.13.1_2.tar.gz`, size: 41907486,
    sha256: "10cee6ba4cd83fd4613a3f0bb3ef9dddd68c68d5f3ccfcc7e456707c9e1eafe0", root: javaRoot, java: "Contents/Home/bin/java" },
  "linux-x64": { url: `${temurin}/OpenJDK21U-jre_x64_linux_hotspot_21.0.13.1_2.tar.gz`, size: 52190567,
    sha256: "18f44fab9065217f3ba61d0eef8a7b5f3c3713aa7293001b0d4ac10ede3850f0", root: javaRoot, java: "bin/java" },
  "linux-arm64": { url: `${temurin}/OpenJDK21U-jre_aarch64_linux_hotspot_21.0.13.1_2.tar.gz`, size: 51283573,
    sha256: "52bc58323d9266538a6361a3cf8365fc1186dd9510d7f33f623681c4aabb7e72", root: javaRoot, java: "bin/java" },
};

const proofingRoot = process.env.SCIDOC_PROOFING_DIR;
const pointer = proofingRoot && join(proofingRoot, "active");
const pack = pointer && existsSync(pointer) ? readFileSync(pointer, "utf8") : "";
const proofing = proofingRoot ? join(proofingRoot, /^pack-[a-z0-9]+$/iu.test(pack) ? pack : "empty") : toolsDirectory;
export const javaDirectory = join(proofing, `java-${javaVersion}`);
export const languageToolDirectory = join(proofing, `languagetool-${languageToolVersion}`);

/** The bundled Java runtime, or null when it is not installed. */
export function bundledJava() {
  const archive = javaArchives[platformKey];
  const path = archive && join(javaDirectory, archive.root, archive.java);
  return path && existsSync(path) ? path : null;
}

/** The bundled LanguageTool server, or null when it is not installed. */
export function bundledLanguageTool() {
  const path = join(languageToolDirectory, languageToolArchive.root, "languagetool-server.jar");
  return existsSync(path) ? path : null;
}
