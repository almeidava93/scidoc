import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer as createViteServer } from "vite";
import type { Workspace } from "../shared/workspace.ts";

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

const server = createServer();
const vite = await createViteServer({
  server: { middlewareMode: true, ws: { server } },
});

server.on("request", (request, response) => {
  if (request.headers.host !== address) {
    response.writeHead(403).end("Use SciDoc's local address.");
    return;
  }

  if (request.url === "/api/workspace" && request.method === "GET") {
    const workspace: Workspace = { manuscriptTitle: "Untitled manuscript" };
    response.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    });
    response.end(JSON.stringify(workspace));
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
