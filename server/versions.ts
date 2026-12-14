import { gitCommand, gitEnvironment } from "./git.ts";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { promisify } from "node:util";
import { manuscriptDocument, type ManuscriptSnapshot, readManuscript } from "../shared/manuscript.ts";
import { compareManuscripts, type ManuscriptComparison } from "./compare.ts";
import { loadManuscript, serialize } from "./manuscript.ts";
import { commentsName, loadComments } from "./comments.ts";
import { loadExportProfile, loadProfiles, profileFile, workspaceFigure } from "./workspace-files.ts";
import type { createWriteQueue } from "./write-queue.ts";

const branch = "refs/heads/versions";
const command = promisify(execFile);
const versionFile = "manuscript.json";
const maxAssetBytes = 50 * 1024 * 1024;

function orderedJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(orderedJson);
  if (!value || typeof value !== "object") return value;
  const entries = Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return Object.fromEntries(entries.map(([name, child]) => [name, orderedJson(child)]));
}

function jsonFile(value: unknown) {
  return Buffer.from(`${JSON.stringify(orderedJson(value), null, 2)}\n`);
}

async function snapshotFiles(workspace: string, snapshot: ManuscriptSnapshot) {
  const files = new Map<string, Buffer>([[versionFile, jsonFile(snapshot)]]);
  const figures = new Set<string>();
  manuscriptDocument(snapshot.document).descendants((node) => {
    if (node.type.name === "figure") figures.add(node.attrs.data.asset);
  });

  let totalBytes = 0;
  async function add(path: string, local: string, size: number) {
    if (files.has(path)) return;
    totalBytes += size;
    if (totalBytes > maxAssetBytes) throw new Error("Reduce the combined figure and profile file size below 50 MiB.");
    files.set(path, await readFile(local));
  }

  const root = await realpath(workspace);
  for (const figure of figures) {
    const { local, logical, size } = await workspaceFigure(root, figure);
    await add(`assets/${logical}`, local, size);
  }

  const types = { wordReference: [".docx"], latexTemplate: [".tex", ".latex"], cslFile: [".csl"] };
  if (await stat(join(workspace, "profiles.json")).catch(() => null)) {
    const set = await loadProfiles(workspace);
    for (const profile of set.profiles) {
      for (const field of ["wordReference", "latexTemplate", "cslFile"] as const) {
        const original = profile.settings[field];
        if (!original) continue;
        const local = await profileFile(workspace, original, types[field]);
        const path = `profile/${profile.id}/${field}${extname(local).toLowerCase()}`;
        await add(path, local, (await stat(local)).size);
        profile.settings[field] = path;
      }
    }
    files.set("profiles.json", jsonFile(set));
  } else {
    const profile = await loadExportProfile(workspace);
    for (const field of ["wordReference", "latexTemplate", "cslFile"] as const) {
      const original = profile[field];
      if (!original) continue;
      const local = await profileFile(workspace, original, types[field]);
      const path = `profile/${field}${extname(local).toLowerCase()}`;
      await add(path, local, (await stat(local)).size);
      profile[field] = path;
    }
    files.set("export-profile.json", jsonFile(profile));
  }
  // Comment threads belong to the version, so restoring it brings back the discussion with the text.
  const comments = await loadComments(workspace);
  if (comments.exists) files.set(commentsName, jsonFile(comments.file));
  return files;
}

function gitRepository(workspace: string) {
  const directory = join(workspace, "versions.git");
  async function git(args: string[], input?: Buffer | string, index?: string, binary = false) {
    const exec = command(gitCommand(), ["--git-dir", directory, "-c", "user.name=SciDoc", "-c", "user.email=scidoc@localhost",
      "-c", "commit.gpgSign=false", ...args], {
      cwd: workspace,
      env: { ...gitEnvironment(), GIT_INDEX_FILE: index, GIT_OPTIONAL_LOCKS: "0" },
      timeout: 15_000,
      maxBuffer: 10 * 1024 * 1024,
      windowsHide: true,
      encoding: binary ? "buffer" : "utf8",
    });
    exec.child.stdin?.on("error", () => {});
    exec.child.stdin?.end(input);
    try {
      const output = (await exec).stdout;
      return binary ? (output as Buffer).toString("binary") : output as string;
    } catch (error) {
      const failure = error as NodeJS.ErrnoException & { stderr?: string };
      if (failure.code === "ENOENT") throw new Error("Install Git and restart SciDoc with Git on PATH.");
      throw new Error(failure.stderr?.trim() || failure.message, { cause: error });
    }
  }

  async function head() {
    const exists = await stat(join(directory, "HEAD")).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (!exists) return null;
    return git(["rev-parse", "--verify", "--quiet", branch]).then((id) => id.trim()).catch((error: Error) => {
      if ((error.cause as { code?: number })?.code === 1) return null;
      throw error;
    });
  }

  async function history() {
    const tip = await head();
    if (!tip) return [];
    const fields = (await git(["log", "-z", "--format=%H%x00%aI%x00%s", tip])).split("\0");
    const result = [];
    for (let i = 0; i + 2 < fields.length; i += 3) {
      result.push({ id: fields[i], date: fields[i + 1], name: fields[i + 2] });
    }
    return result;
  }

  async function saveFiles(name: string, files: Map<string, Buffer>) {
    await git(["init", "--bare", "--initial-branch=versions", "--object-format=sha1", "--quiet"]);
    const parent = await head();
    const staging = await mkdtemp(join(tmpdir(), "scidoc-version-"));
    try {
      const index = join(staging, "index");
      const entries = [];
      for (const [path, contents] of files) {
        const id = (await git(["hash-object", "-w", "--stdin"], contents)).trim();
        entries.push(`100644 ${id}\t${path}\0`);
      }
      await git(["update-index", "-z", "--index-info"], entries.join(""), index);
      const tree = (await git(["write-tree"], undefined, index)).trim();
      const id = (await git(["commit-tree", tree, ...(parent ? ["-p", parent] : []), "-F", "-"], `${name}\n`)).trim();
      await git(["update-ref", branch, id, parent ?? "0".repeat(40)]);
      return id;
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }

  async function save(name: string, snapshot: ManuscriptSnapshot) {
    return saveFiles(name, await snapshotFiles(workspace, snapshot));
  }

  async function snapshotAt(id: string) {
    const source = await git(["show", `${id}:${versionFile}`]);
    return readManuscript(JSON.parse(source));
  }

  // Saved versions never change, so a comparison of two of them is kept for the next time it is opened.
  const comparisons = new Map<string, ManuscriptComparison>();

  /** Compares two saved versions, or a version with the saved manuscript ("current"). */
  async function compare(base: string, head: string, current: () => Promise<ManuscriptSnapshot>) {
    const versions = await history();
    const entry = (id: string) => id === "current" ? { id, name: "Current manuscript", date: null }
      : versions.find((version) => version.id === id);
    const older = entry(base);
    const newer = entry(head);
    if (!older || !newer) return null;
    const key = `${base}..${head}`;
    let comparison = comparisons.get(key);
    if (!comparison) {
      const read = (id: string) => id === "current" ? current() : snapshotAt(id);
      comparison = compareManuscripts(await read(base), await read(head));
      if (base !== "current" && head !== "current") {
        if (comparisons.size >= 20) comparisons.delete(comparisons.keys().next().value as string);
        comparisons.set(key, comparison);
      }
    }
    return { base: older, head: newer, ...comparison };
  }

  async function versionFiles(id: string) {
    if (!(await history()).some((entry) => entry.id === id)) return null;
    const paths = (await git(["ls-tree", "-r", "-z", "--name-only", id])).split("\0").filter(Boolean);
    const files = new Map<string, Buffer>();
    for (const path of paths) {
      files.set(path, Buffer.from(await git(["show", `${id}:${path}`], undefined, undefined, true), "binary"));
    }
    return files;
  }

  return { history, save, saveFiles, compare, versionFiles };
}

export type VersionComparison = NonNullable<Awaited<ReturnType<ReturnType<typeof gitRepository>["compare"]>>>;
export type VersionEntry = Awaited<ReturnType<ReturnType<typeof gitRepository>["history"]>>[number];

export function versionsRoute(workspace: string, origin: string, enqueue: ReturnType<typeof createWriteQueue>, rotate?: () => void) {
  const repo = gitRepository(workspace);
  return async (request: IncomingMessage, response: ServerResponse, url: URL) => {
    function send(status: number, body: unknown) {
      response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" })
        .end(JSON.stringify(body));
    }
    try {
      if (url.searchParams.has("restore")) {
        if (request.method !== "POST") return send(405, { error: "Use POST to restore a version." });
        if (request.headers.origin && request.headers.origin !== origin) return send(403, { error: "Open SciDoc locally to restore." });
        const id = url.searchParams.get("restore") ?? "";
        if (!/^[a-f0-9]{40}$/u.test(id)) return send(400, { error: "Select a version from the history." });
        const expected = request.headers["if-match"];
        if (!expected) return send(428, { error: "Reload the saved manuscript before restoring." });
        return await enqueue(async () => {
          const current = await loadManuscript(workspace);
          if (current.etag !== expected) return send(412, { error: "The manuscript changed in another window. Reload before restoring." });
          const files = await repo.versionFiles(id);
          if (!files) return send(404, { error: "This version is no longer in the project history." });
          const snapshot = readManuscript(JSON.parse(files.get(versionFile)?.toString("utf8") ?? ""));
          const restored = serialize(snapshot);
          const staging = await mkdtemp(join(workspace, "restore-"));
          const backups = new Map<string, Buffer | null>();
          try {
            for (const [name, data] of files) {
              if (name === versionFile) continue;
              if (name.split("/").some((part) => !part || part === "." || part === ".." || part.includes("\\") || part.includes(":"))) {
                throw new Error("This version contains an invalid file path.");
              }
              const destination = join(staging, name);
              await mkdir(join(destination, ".."), { recursive: true });
              await writeFile(destination, data);
            }
            const profile = JSON.parse(files.get("export-profile.json")?.toString("utf8") ?? "{}");
            const set = files.has("profiles.json") ? await loadProfiles(staging) : null;
            if (files.has(commentsName)) await loadComments(staging);
            const targets = new Set<string>([join(workspace, versionFile), join(workspace, "export-profile.json"), join(workspace, "profiles.json"),
              join(workspace, commentsName)]);
            for (const field of ["wordReference", "latexTemplate", "cslFile"]) {
              if (!profile[field]) continue;
              const path = profile[field];
              if (typeof path !== "string" || !/^profile\/[a-zA-Z]+\.(?:docx|tex|latex|csl)$/u.test(path) || !files.has(path)) {
                throw new Error("This version has an invalid export profile.");
              }
              targets.add(join(workspace, path));
            }
            for (const entry of set?.profiles ?? []) {
              for (const field of ["wordReference", "latexTemplate", "cslFile"] as const) {
                const path = entry.settings[field];
                if (!path) continue;
                if (!new RegExp(`^profile/${entry.id}/${field}\\.(?:docx|tex|latex|csl)$`, "u").test(path) || !files.has(path)) {
                  throw new Error("This version has an invalid journal profile.");
                }
                targets.add(join(workspace, path));
              }
            }
            for (const [name] of files) {
              if (!name.startsWith("assets/")) continue;
              const logical = name.slice("assets/".length);
              if (!logical || logical.split("/").some((part) => !part || part === "." || part === ".." || part.includes("\\"))) {
                throw new Error("This version has an invalid figure path.");
              }
              targets.add(join(workspace, logical));
            }
            for (const target of targets) {
              backups.set(target, await readFile(target).catch((error: NodeJS.ErrnoException) => {
                if (error.code === "ENOENT") return null;
                throw error;
              }));
            }
            for (const field of ["wordReference", "latexTemplate", "cslFile"]) {
              if (!profile[field]) continue;
              const path = profile[field];
              const target = join(workspace, path);
              await mkdir(join(target, ".."), { recursive: true });
              await rename(join(staging, path), target);
              profile[field] = path;
            }
            for (const entry of set?.profiles ?? []) {
              for (const field of ["wordReference", "latexTemplate", "cslFile"] as const) {
                const path = entry.settings[field];
                if (!path) continue;
                const target = join(workspace, path);
                await mkdir(join(target, ".."), { recursive: true });
                await rename(join(staging, path), target);
              }
            }
            for (const [name] of files) {
              if (!name.startsWith("assets/")) continue;
              const target = join(workspace, name.slice("assets/".length));
              await mkdir(join(target, ".."), { recursive: true });
              await rename(join(staging, name), target);
            }
            for (const name of ["export-profile.json", "profiles.json", commentsName]) {
              const target = join(workspace, name);
              if (files.has(name)) await rename(join(staging, name), target);
              else await rm(target, { force: true });
            }
            const path = join(workspace, versionFile);
            await writeFile(join(staging, versionFile), restored.body);
            await rename(join(staging, versionFile), path);
            rotate?.();
            const commit = await repo.saveFiles(`Restore ${id.slice(0, 10)}`, files);
            send(200, { id: commit, etag: restored.etag });
          } catch (error) {
            for (const [target, original] of backups) {
              if (original === null) await rm(target, { force: true });
              else await writeFile(target, original);
            }
            throw error;
          } finally {
            await rm(staging, { recursive: true, force: true });
          }
        });
      }
      if (request.method === "GET") {
        // compare=<id> is the older form of base=<id>&head=current.
        const base = url.searchParams.get("base") ?? url.searchParams.get("compare");
        const head = url.searchParams.get("head") ?? "current";
        if (!base) return send(200, { versions: await repo.history() });
        const valid = (id: string) => id === "current" || /^[a-f0-9]{40}$/u.test(id);
        if (!valid(base) || !valid(head)) return send(400, { error: "Select two versions from the history." });
        const comparison = await repo.compare(base, head, async () => (await loadManuscript(workspace)).snapshot);
        return comparison ? send(200, comparison) : send(404, { error: "This version is no longer in the project history." });
      }
      if (request.method !== "POST") {
        response.setHeader("Allow", "GET, POST");
        return send(405, { error: "Use GET to read versions or POST to save a version." });
      }
      if (request.headers.origin && request.headers.origin !== origin) return send(403, { error: "Open SciDoc locally to save a version." });
      const name = url.searchParams.get("name")?.trim() ?? "";
      if (!name || name.length > 100 || Array.from(name).some((character) => character < " " || character === "\x7f")) {
        return send(400, { error: "Enter a version name between 1 and 100 characters on one line." });
      }
      const expected = request.headers["if-match"];
      if (!expected) return send(428, { error: "Save the current manuscript before creating a version." });

      await enqueue(async () => {
        const { etag, snapshot } = await loadManuscript(workspace);
        if (etag !== expected) {
          send(412, { error: "The saved manuscript changed in another window. Reopen it before creating a version." });
          return;
        }
        const id = await repo.save(name, snapshot);
        send(201, { id });
      });
    } catch (error) {
      send(422, { error: error instanceof Error ? error.message : "Could not access the project history." });
    }
  };
}
