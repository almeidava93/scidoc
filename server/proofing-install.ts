import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { download, unpackTar, unpackZip } from "./download.ts";
import { javaArchives, languageToolArchive, platformKey, javaDirectory, languageToolDirectory } from "./tools.ts";

let controller: AbortController | undefined;
let message = "";

export function proofingInstall(action: string) {
  const dir = process.env.SCIDOC_PROOFING_DIR;
  if (!dir) throw new Error("Use npm run tools in a development checkout.");
  const java = javaArchives[platformKey];
  if (!java) throw new Error("This Java runtime is not available for your computer.");
  const size = java.size + languageToolArchive.size;
  if (action === "cancel") controller?.abort();
  if (action === "start" && !controller) {
    controller = new AbortController();
    const { signal } = controller;
    message = "Preparing download…";
    void (async () => {
      await mkdir(dir, { recursive: true });
      const staging = await mkdtemp(join(dir, "pack-"));
      try {
        let completed = 0;
        for (const [archive, folder] of [[java, javaDirectory], [languageToolArchive, languageToolDirectory]] as const) {
          const bytes = await download(archive, signal, (n) => {
            message = `Downloading… ${Math.floor(100 * (completed + n) / size)}%`;
          });
          completed += archive.size;
          message = `Installing ${archive.root}…`;
          const path = join(staging, basename(folder));
          await mkdir(path);
          if (archive.url.endsWith(".zip")) await unpackZip(bytes, path);
          else await unpackTar(bytes, path);
          signal.throwIfAborted();
        }
        // Switch both verified folders together. The running Java process can keep its files until quit.
        await writeFile(join(dir, "active.tmp"), basename(staging));
        await rename(join(dir, "active.tmp"), join(dir, "active"));
        message = "Installed. Quit and reopen SciDoc to use multilingual proofreading.";
      } catch (error) {
        await rm(staging, { recursive: true, force: true });
        throw error;
      }
    })().catch(error => {
      message = signal.aborted ? "Download cancelled." : String(error);
    }).finally(() => { controller = undefined; });
  }
  return { busy: Boolean(controller), message, mb: Math.ceil(size / 1_000_000) };
}
