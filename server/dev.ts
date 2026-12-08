import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer as createViteServer } from "vite";
import { manuscriptRoute } from "./manuscript.ts";
import { pubmedRoute } from "./pubmed.ts";
import { doiRoute } from "./doi.ts";
import { webpageRoute } from "./webpage.ts";
import { exportRoute } from "./export.ts";
import { attachCollaboration } from "./collaboration.ts";
import { versionsRoute } from "./versions.ts";
import { figuresRoute } from "./figures.ts";
import { profileFileRoute, profilesRoute } from "./profiles.ts";
import { createWriteQueue } from "./write-queue.ts";

const host = "127.0.0.1";
const port = Number(process.env.SCIDOC_PORT ?? 4317);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("SCIDOC_PORT must be an integer between 1 and 65535.");
}
const address = `${host}:${port}`;

const workspacePath = process.env.SCIDOC_WORKSPACE
  ? resolve(process.env.SCIDOC_WORKSPACE)
  : fileURLToPath(new URL("../.scidoc/workspace/", import.meta.url));

await mkdir(workspacePath, { recursive: true });
const enqueue = createWriteQueue();
const handleExport = exportRoute(workspacePath, `http://${address}`);

const server = createServer();
const collaboration = attachCollaboration(server, workspacePath, `http://${address}`);
const handleManuscript = manuscriptRoute(workspacePath, enqueue, collaboration.generation);
const handleVersions = versionsRoute(workspacePath, `http://${address}`, enqueue, collaboration.rotate);
const handleProfiles = profilesRoute(workspacePath, `http://${address}`, enqueue);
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
  if (url && url.pathname === "/api/export") {
    void handleExport(request, response, url.searchParams.get("format") ?? "");
    return;
  }
  if (url && url.pathname === "/api/references/webpage") {
    void webpageRoute(request, response, url.searchParams.get("q") ?? "");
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
