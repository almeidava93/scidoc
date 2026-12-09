import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer as createViteServer } from "vite";
import { manuscriptRoute } from "./manuscript.ts";
import { pubmedRoute } from "./pubmed.ts";
import { doiRoute } from "./doi.ts";
import { webpageRoute } from "./webpage.ts";
import { reportRoute } from "./report.ts";
import { exportRoute } from "./export.ts";
import { attachCollaboration } from "./collaboration.ts";
import { versionsRoute } from "./versions.ts";
import { figuresRoute } from "./figures.ts";
import { profileFileRoute, profilesRoute } from "./profiles.ts";
import { projectRoute } from "./project.ts";
import { recoveryRoute } from "./recovery.ts";
import { commentsRoute } from "./comments.ts";
import { aiRoute } from "./ai/route.ts";
import { proofingRoute } from "./languagetool.ts";
import { createWriteQueue } from "./write-queue.ts";

const host = "127.0.0.1";
const port = Number(process.env.SCIDOC_PORT ?? 4317);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("SCIDOC_PORT must be an integer between 1 and 65535.");
}
const address = `${host}:${port}`;

const defaultWorkspace = process.env.SCIDOC_WORKSPACE
  ? resolve(process.env.SCIDOC_WORKSPACE)
  : fileURLToPath(new URL("../.scidoc/workspace/", import.meta.url));
const activePointer = join(dirname(defaultWorkspace), process.env.SCIDOC_WORKSPACE ? `${basename(defaultWorkspace)}.active-project` : "active-project");
const activeName = await readFile(activePointer, "utf8").catch(() => "");
let workspacePath = /^[a-f0-9-]{36}$/u.test(activeName.trim())
  ? join(dirname(defaultWorkspace), "projects", activeName.trim()) : defaultWorkspace;

await mkdir(workspacePath, { recursive: true });
const enqueue = createWriteQueue();
let handleExport = exportRoute(workspacePath, `http://${address}`);

const server = createServer();
const collaboration = attachCollaboration(server, workspacePath, `http://${address}`);
let handleManuscript = manuscriptRoute(workspacePath, enqueue, collaboration.generation);
let handleVersions = versionsRoute(workspacePath, `http://${address}`, enqueue, collaboration.rotate);
let handleProfiles = profilesRoute(workspacePath, `http://${address}`, enqueue);
const handleProject = projectRoute(() => workspacePath, dirname(defaultWorkspace), `http://${address}`, enqueue, async (path) => {
  await writeFile(activePointer, path.split(/[\\/]/u).at(-1) ?? "");
  collaboration.switchWorkspace(path);
  workspacePath = path;
  handleManuscript = manuscriptRoute(path, enqueue, collaboration.generation);
  handleVersions = versionsRoute(path, `http://${address}`, enqueue, collaboration.rotate);
  handleProfiles = profilesRoute(path, `http://${address}`, enqueue);
  handleExport = exportRoute(path, `http://${address}`);
}, defaultWorkspace);
const handleRecovery = recoveryRoute(() => workspacePath, `http://${address}`, enqueue);
const handleComments = commentsRoute(() => workspacePath, `http://${address}`, enqueue);
const handleProofing = proofingRoute(`http://${address}`);
const handleAI = aiRoute(`http://${address}`, () => workspacePath, enqueue);
const vite = await createViteServer({
  server: { middlewareMode: true, ws: { server } },
});

server.on("request", (request, response) => {
  if (request.headers.host !== address) {
    response.writeHead(403).end("Use SciDoc's local address.");
    return;
  }

  if (request.url === "/api/manuscript" || (request.url === "/api/workspace" && request.method === "GET")) {
    void handleManuscript(request, response);
    return;
  }

  const url = request.url && URL.parse(request.url, `http://${address}`);
  if (url && url.pathname === "/api/live-generation" && request.method === "GET") {
    response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" })
      .end(JSON.stringify({ generation: collaboration.generation() }));
    return;
  }
  if (url && url.pathname === "/api/versions") {
    void handleVersions(request, response, url);
    return;
  }
  if (url && url.pathname === "/api/figures") {
    void figuresRoute(request, response, workspacePath, `http://${address}`, url);
    return;
  }
  if (url && url.pathname === "/api/profiles") {
    void handleProfiles(request, response);
    return;
  }
  if (url && url.pathname === "/api/profiles/file") {
    void profileFileRoute(request, response, workspacePath, `http://${address}`, url);
    return;
  }
  if (url && url.pathname === "/api/project") {
    void handleProject(request, response, url);
    return;
  }
  if (url && url.pathname === "/api/comments") {
    void handleComments(request, response);
    return;
  }
  if (url && url.pathname === "/api/recovery") {
    void handleRecovery(request, response);
    return;
  }
  if (url && url.pathname === "/api/export") {
    void handleExport(request, response, url.searchParams.get("format") ?? "");
    return;
  }
  if (url && url.pathname === "/api/references/webpage") {
    void webpageRoute(request, response, url.searchParams.get("q") ?? "");
    return;
  }
  if (url && url.pathname === "/api/references/report") {
    void reportRoute(request, response, url.searchParams.get("q") ?? "");
    return;
  }
  if (url && url.pathname === "/api/references/doi") {
    void doiRoute(request, response, url.searchParams.get("q") ?? "");
    return;
  }
  if (url && url.pathname === "/api/references/pubmed") {
    void pubmedRoute(request, response, url.searchParams.get("q") ?? "");
    return;
  }

  const path = url ? url.pathname : "";
  if (path.startsWith("/api/ai/")) {
    void handleAI(request, response, path);
    return;
  }
  if (path.startsWith("/api/proofing/")) {
    void handleProofing(request, response, path);
    return;
  }

  if (request.url?.startsWith("/api/")) {
    response.writeHead(404).end();
    return;
  }

  vite.middlewares(request, response);
});

server.listen(port, host, () => {
  console.log(`SciDoc is ready at http://${address}`);
  console.log(`Workspace: ${workspacePath}`);
});
