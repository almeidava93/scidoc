import { execFile } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { promisify } from "node:util";
import { manuscriptDocument, type ManuscriptSnapshot, readManuscript } from "../shared/manuscript.ts";
import { compareManuscripts } from "./compare.ts";
import { loadManuscript } from "./manuscript.ts";
import { loadExportProfile, profileFile, workspaceFigure } from "./workspace-files.ts";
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

  const profile = await loadExportProfile(workspace);
  const types = { wordReference: [".docx"], latexTemplate: [".tex", ".latex"], cslFile: [".csl"] };
  for (const field of ["wordReference", "latexTemplate", "cslFile"] as const) {
    const original = profile[field];
    if (!original) continue;
    const local = await profileFile(workspace, original, types[field]);
    const path = `profile/${field}${extname(local).toLowerCase()}`;
    await add(path, local, (await stat(local)).size);
    profile[field] = path;
  }
  files.set("export-profile.json", jsonFile(profile));
  return files;
}

function gitRepository(workspace: string) {
  const directory = join(workspace, "versions.git");
  async function git(args: string[], input?: Buffer | string, index?: string) {
    const exec = command("git", ["--git-dir", directory, "-c", "user.name=SciDoc", "-c", "user.email=scidoc@localhost",
      "-c", "commit.gpgSign=false", ...args], {
      cwd: workspace,
      env: { ...process.env, GIT_INDEX_FILE: index, GIT_OPTIONAL_LOCKS: "0" },
      timeout: 15_000,
      maxBuffer: 10 * 1024 * 1024,
      windowsHide: true,
    });
    exec.child.stdin?.on("error", () => {});
    exec.child.stdin?.end(input);
    try {
      return (await exec).stdout;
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

  async function save(name: string, snapshot: ManuscriptSnapshot) {
    const files = await snapshotFiles(workspace, snapshot);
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

  async function compare(id: string, snapshot: ManuscriptSnapshot) {
    const version = (await history()).find((entry) => entry.id === id);
    if (!version) return null;
    const source = await git(["show", `${id}:${versionFile}`]);
    return { version, ...compareManuscripts(readManuscript(JSON.parse(source)), snapshot) };
  }

  return { history, save, compare };
}

export type VersionComparison = NonNullable<Awaited<ReturnType<ReturnType<typeof gitRepository>["compare"]>>>;
export type VersionEntry = Awaited<ReturnType<ReturnType<typeof gitRepository>["history"]>>[number];

export function versionsRoute(workspace: string, origin: string, enqueue: ReturnType<typeof createWriteQueue>) {
  const repo = gitRepository(workspace);
  return async (request: IncomingMessage, response: ServerResponse, url: URL) => {
    function send(status: number, body: unknown) {
      response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" })
        .end(JSON.stringify(body));
    }
    try {
      if (request.method === "GET") {
        const id = url.searchParams.get("compare");
        if (!id) return send(200, { versions: await repo.history() });
        if (!/^[a-f0-9]{40}$/u.test(id)) return send(400, { error: "Select a version from the history." });
        const { snapshot } = await loadManuscript(workspace);
        const comparison = await repo.compare(id, snapshot);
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
