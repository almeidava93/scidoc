import { existsSync } from "node:fs";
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
export const tectonicCacheDirectory = join(toolsDirectory, "tectonic-cache");

/** The command to run: the bundled program when installed, otherwise one on PATH. */
export function toolCommand(name: ToolName) {
  const bundled = bundledToolPath(name);
  return existsSync(bundled) ? bundled : name;
}

/** Environment for running a tool: Tectonic reads and fills SciDoc's own package cache. */
export function toolEnvironment(name: ToolName): NodeJS.ProcessEnv {
  return name === "tectonic" ? { ...process.env, TECTONIC_CACHE_DIR: tectonicCacheDirectory } : process.env;
}
