import { gitCommand, gitEnvironment } from "./git.ts";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { z } from "zod";
import { currentSchemaVersion, manuscriptDocument, newManuscript, readManuscript } from "../shared/manuscript.ts";
import { loadManuscript, serialize } from "./manuscript.ts";
import { loadExportProfile, loadProfiles, profileFile, workspaceFigure } from "./workspace-files.ts";
import { commentsName, loadComments } from "./comments.ts";
import { newerProject, projectFormat } from "../shared/project.ts";
import { noteFigures } from "../shared/reference-notes.ts";
import { loadNotes, notesName } from "./reference-notes.ts";
import { loadUsage, usageName } from "./ai/usage.ts";
import type { createWriteQueue } from "./write-queue.ts";

const command = promisify(execFile);
const maximum = 80 * 1024 * 1024;
const digest = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const manifestSchema = z.strictObject({
  format: z.literal("scidoc-project"), version: z.number().int().min(1).max(projectFormat),
  entries: z.array(z.strictObject({ path: z.string(), size: z.number().int().nonnegative(), sha256: z.string().regex(/^[a-f0-9]{64}$/u) })),
});

function validPath(path: string) {
  return path.length > 0 && !path.includes("\\") && !path.includes(":")
    && path.split("/").every((part) => part && part !== "." && part !== "..");
}

async function git(args: string[], cwd: string) {
  return command(gitCommand(), args, { env: gitEnvironment(), cwd, timeout: 30_000, maxBuffer: 1024 * 1024, windowsHide: true });
}

async function packageProject(workspace: string) {
  const { snapshot, body } = await loadManuscript(workspace);
  const files = new Map<string, Uint8Array>([["workspace/manuscript.json", strToU8(body)]]);
  let total = body.length;
  async function add(path: string, data: Uint8Array) {
    if (!validPath(path) || files.has(path)) throw new Error("The project has a duplicate or invalid asset path.");
    total += data.length;
    if (total > maximum) throw new Error("The project exceeds the 80 MiB file limit.");
    files.set(path, data);
  }
  const root = await realpath(workspace);
  const figures = new Set<string>();
  manuscriptDocument(snapshot.document).descendants((node) => {
    if (node.type.name === "figure") figures.add(node.attrs.data.asset);
  });
  // Reference notes travel with the project, with the figures they show.
  const notes = await loadNotes(workspace);
  for (const figure of noteFigures(notes.file)) figures.add(figure);
  for (const figure of figures) {
    const { local, logical } = await workspaceFigure(root, figure);
    await add(`workspace/${logical}`, await readFile(local));
  }
  const profilePath = join(workspace, "profiles.json");
  if (await stat(profilePath).catch(() => null)) {
    const set = await loadProfiles(workspace);
    for (const profile of set.profiles) {
      for (const [field, extensions] of Object.entries({ wordReference: [".docx"], latexTemplate: [".tex", ".latex"], cslFile: [".csl"] })) {
        const path = profile.settings[field as keyof typeof profile.settings];
        if (!path) continue;
        const local = await profileFile(workspace, path, extensions);
        const logical = relative(root, await realpath(local)).split(sep).join("/");
        if (!validPath(logical) || logical.startsWith("../") || logical === "..") throw new Error("Move journal profile files into the workspace before packaging.");
        const archivePath = `workspace/${logical}`;
        if (!files.has(archivePath)) await add(archivePath, await readFile(local));
      }
    }
    await add("workspace/profiles.json", strToU8(`${JSON.stringify(set, null, 2)}\n`));
  } else {
    const legacy = await readFile(join(workspace, "export-profile.json")).catch(() => null);
    if (legacy) {
      const profile = await loadExportProfile(workspace);
      for (const [field, extensions] of Object.entries({ wordReference: [".docx"], latexTemplate: [".tex", ".latex"], cslFile: [".csl"] })) {
        const source = profile[field as keyof typeof profile];
        if (!source) continue;
        const local = await profileFile(workspace, source, extensions);
        const destination = `profile-assets/legacy-${field}${extname(local).toLowerCase()}`;
        await add(`workspace/${destination}`, await readFile(local));
        profile[field as keyof typeof profile] = destination as never;
      }
      await add("workspace/export-profile.json", strToU8(`${JSON.stringify(profile, null, 2)}\n`));
    }
  }
  const comments = await loadComments(workspace);
  if (comments.exists) await add(`workspace/${commentsName}`, strToU8(comments.body));
  const hasNotes = notes.file.notes.length > 0;
  if (hasNotes) await add(`workspace/${notesName}`, strToU8(notes.body));
  // The AI request log travels with the document, so its costs stay with it.
  const usage = await loadUsage(workspace);
  if (usage.exists) await add(`workspace/${usageName}`, strToU8(usage.body));
  const repository = join(workspace, "versions.git");
  if (await stat(repository).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  })) {
    const staging = await mkdtemp(join(tmpdir(), "scidoc-bundle-"));
    try {
      const bundle = join(staging, "versions.bundle");
      const head = await git(["--git-dir", repository, "show-ref", "--verify", "--quiet", "refs/heads/versions"], workspace)
        .catch((error) => {
          if (error.code === 1) return null; // An initialized repository without a first commit.
          throw new Error("Could not read Git version history. Repair Git or the version repository before saving.", { cause: error });
        });
      if (head) {
        await git(["--git-dir", repository, "bundle", "create", bundle, "refs/heads/versions"], workspace);
        await add("history/versions.bundle", await readFile(bundle));
      }
    } finally { await rm(staging, { recursive: true, force: true }); }
  }
  const entries = [...files].map(([path, data]) => ({ path, size: data.length, sha256: digest(data) }))
    .sort((a, b) => a.path.localeCompare(b.path));
  // Builds from before reference notes read only version 1, so a project without notes still opens in them.
  const version = hasNotes ? 2 : 1;
  const archive = Object.fromEntries([["manifest.json", strToU8(`${JSON.stringify({ format: "scidoc-project", version, entries }, null, 2)}\n`)], ...files]);
  return zipSync(archive, { level: 6 });
}

async function unpackProject(data: Buffer, destination: string) {
  if (data.length > maximum) throw new Error("The project file exceeds 80 MiB.");
  let count = 0;
  let total = 0;
  const names = new Set<string>();
  const contents = unzipSync(data, { filter: (file) => {
    count++;
    total += file.originalSize;
    if (count > 1000 || total > maximum || !validPath(file.name) || names.has(file.name) || (file.attrs >>> 28) === 10) {
      throw new Error("The project archive has unsafe paths, links, or size.");
    }
    names.add(file.name);
    return true;
  } });
  if (Object.values(contents).reduce((sum, bytes) => sum + bytes.length, 0) > maximum) throw new Error("The expanded project exceeds 80 MiB.");
  const manifestBytes = contents["manifest.json"];
  if (!manifestBytes) throw new Error("The project manifest is missing.");
  const manifestValue = JSON.parse(strFromU8(manifestBytes));
  if (manifestValue.version > projectFormat) throw new Error(newerProject);
  const manifest = manifestSchema.parse(manifestValue);
  const listed = new Set<string>();
  for (const entry of manifest.entries) {
    if (!validPath(entry.path) || !/^(workspace\/|history\/versions\.bundle$)/u.test(entry.path) || listed.has(entry.path)) {
      throw new Error("The project manifest has an invalid or duplicate file path.");
    }
    const bytes = contents[entry.path];
    if (!bytes || bytes.length !== entry.size || digest(bytes) !== entry.sha256) throw new Error(`The project file ${entry.path} failed its checksum.`);
    listed.add(entry.path);
  }
  if (Object.keys(contents).length !== listed.size + 1 || !listed.has("workspace/manuscript.json")) throw new Error("The project archive has missing or unexpected files.");
  const manuscript = JSON.parse(strFromU8(contents["workspace/manuscript.json"]));
  if (manuscript?.schemaVersion > currentSchemaVersion) throw new Error(newerProject);
  const snapshot = readManuscript(manuscript);
  await mkdir(destination, { recursive: true });
  for (const path of listed) {
    if (!path.startsWith("workspace/")) continue;
    const target = join(destination, path.slice("workspace/".length));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, contents[path], { flag: "wx" });
  }
  const root = await realpath(destination);
  const bundle = contents["history/versions.bundle"];
  const expected = new Set(["workspace/manuscript.json", ...(bundle ? ["history/versions.bundle"] : [])]);
  const referenced = new Set<string>();
  manuscriptDocument(snapshot.document).descendants((node) => {
    if (node.type.name === "figure") referenced.add(node.attrs.data.asset);
  });
  if (listed.has(`workspace/${notesName}`)) {
    expected.add(`workspace/${notesName}`);
    for (const figure of noteFigures((await loadNotes(destination)).file)) referenced.add(figure);
  }
  for (const path of referenced) {
    const { logical } = await workspaceFigure(root, path);
    expected.add(`workspace/${logical}`);
  }
  if (listed.has("workspace/profiles.json")) {
    expected.add("workspace/profiles.json");
    const set = await loadProfiles(destination);
    for (const profile of set.profiles) {
      for (const [field, extensions] of Object.entries({ wordReference: [".docx"], latexTemplate: [".tex", ".latex"], cslFile: [".csl"] })) {
        const path = profile.settings[field as keyof typeof profile.settings];
        if (path) {
          const local = await profileFile(destination, path, extensions, true);
          expected.add(`workspace/${relative(root, await realpath(local)).split(sep).join("/")}`);
        }
      }
    }
  } else if (listed.has("workspace/export-profile.json")) {
    expected.add("workspace/export-profile.json");
    const profile = await loadExportProfile(destination);
    for (const [field, extensions] of Object.entries({ wordReference: [".docx"], latexTemplate: [".tex", ".latex"], cslFile: [".csl"] })) {
      const path = profile[field as keyof typeof profile];
      if (path) {
        const local = await profileFile(destination, path, extensions, true);
        expected.add(`workspace/${relative(root, await realpath(local)).split(sep).join("/")}`);
      }
    }
  }
  if (listed.has(`workspace/${commentsName}`)) {
    expected.add(`workspace/${commentsName}`);
    await loadComments(destination);
  }
  if (listed.has(`workspace/${usageName}`)) {
    expected.add(`workspace/${usageName}`);
    await loadUsage(destination);
  }
  if (expected.size !== listed.size || [...listed].some((path) => !expected.has(path))) throw new Error("The project archive contains unreferenced files.");
  if (bundle) {
    const bundlePath = join(destination, "versions.bundle");
    await writeFile(bundlePath, bundle);
    const repo = join(destination, "versions.git");
    await git(["init", "--bare", "--initial-branch=versions", repo], destination);
    await git(["--git-dir", repo, "bundle", "verify", bundlePath], destination);
    await git(["--git-dir", repo, "fetch", bundlePath, "refs/heads/versions:refs/heads/versions"], destination);
    await rm(bundlePath);
  }
}

export type ProjectEntry = { id: string; title: string; modified: string; active: boolean };
const projectId = /^[a-f0-9-]{36}$/u;

/** The default workspace and every opened or created project, most recently saved first. */
async function listProjects(projectParent: string, defaultWorkspace: string, active: string): Promise<ProjectEntry[]> {
  const parent = join(projectParent, "projects");
  const names = await readdir(parent).catch(() => [] as string[]);
  const candidates = [["default", defaultWorkspace], ...names.filter((name) => projectId.test(name)).map((name) => [name, join(parent, name)])];
  const entries: ProjectEntry[] = [];
  for (const [id, path] of candidates) {
    const file = await stat(join(path, "manuscript.json")).catch(() => null);
    if (!file) continue;
    const title = await loadManuscript(path).then(({ snapshot }) => snapshot.metadata.title).catch(() => null);
    if (title === null) continue;
    entries.push({ id, title: title || "Untitled manuscript", modified: file.mtime.toISOString(), active: path === active });
  }
  return entries.sort((a, b) => b.modified.localeCompare(a.modified));
}

export function projectRoute(getWorkspace: () => string, projectParent: string, origin: string, enqueue: ReturnType<typeof createWriteQueue>,
  activate: (path: string) => Promise<void>, defaultWorkspace = join(projectParent, "workspace")) {
  return async (request: IncomingMessage, response: ServerResponse, url: URL) => {
    const send = (status: number, body: unknown) => response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(body));
    if (request.headers.origin && request.headers.origin !== origin) return send(403, { error: "Open SciDoc locally to manage projects." });
    if (request.method === "GET" && url.searchParams.has("list")) {
      return send(200, { projects: await listProjects(projectParent, defaultWorkspace, getWorkspace()).catch(() => []) });
    }
    if (request.method !== "POST") return send(405, { error: "Use POST to save or open a project." });
    try {
      const switchTo = url.searchParams.get("switch");
      if (switchTo !== null) {
        if (switchTo !== "default" && !projectId.test(switchTo)) return send(400, { error: "Choose a project from the list." });
        const path = switchTo === "default" ? defaultWorkspace : join(projectParent, "projects", switchTo);
        if (!await stat(join(path, "manuscript.json")).catch(() => null)) return send(404, { error: "This project is no longer on this computer." });
        await enqueue(() => activate(path));
        return send(200, { ok: true, projectId: switchTo });
      }
      if (url.searchParams.has("new")) {
        const id = randomUUID();
        const path = join(projectParent, "projects", id);
        await mkdir(path, { recursive: true });
        await writeFile(join(path, "manuscript.json"), serialize(newManuscript()).body, { flag: "wx" });
        await enqueue(() => activate(path));
        return send(200, { ok: true, projectId: id });
      }
      if (url.searchParams.has("save")) {
        return await enqueue(async () => {
          const data = await packageProject(getWorkspace());
          response.writeHead(200, { "Content-Type": "application/vnd.scidoc+zip", "Content-Disposition": "attachment; filename=manuscript.scidoc", "Cache-Control": "no-store", "Content-Length": data.length }).end(data);
        });
      }
      if (!url.searchParams.has("open")) return send(400, { error: "Choose save or open." });
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > maximum) { request.resume(); return send(413, { error: "The project file exceeds 80 MiB." }); }
        chunks.push(chunk);
      }
      const parent = join(projectParent, "projects");
      await mkdir(parent, { recursive: true });
      const staging = await mkdtemp(join(parent, "staging-"));
      try {
        await unpackProject(Buffer.concat(chunks), staging);
        const destination = join(parent, randomUUID());
        await rename(staging, destination);
        await enqueue(() => activate(destination));
        send(200, { ok: true, projectId: destination.split(/[\\/]/u).at(-1) });
      } finally { await rm(staging, { recursive: true, force: true }); }
    } catch (reason) {
      send(422, { error: reason instanceof Error ? reason.message : "Could not open the project file." });
    }
  };
}
