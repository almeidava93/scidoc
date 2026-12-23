import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { once } from "node:events";
import { manuscriptRoute } from "./manuscript.ts";
import { abstractRoute } from "./abstracts.ts";
import { pubmedRoute } from "./pubmed.ts";
import { preprintRoute } from "./preprints.ts";
import { doiRoute } from "./doi.ts";
import { webpageRoute } from "./webpage.ts";
import { reportRoute } from "./report.ts";
import { exportRoute, latexStyleRoute } from "./export.ts";
import { attachCollaboration } from "./collaboration.ts";
import { versionsRoute } from "./versions.ts";
import { figuresRoute } from "./figures.ts";
import { profileFileRoute, profilesRoute } from "./profiles.ts";
import { projectRoute } from "./project.ts";
import { recoveryRoute } from "./recovery.ts";
import { commentsRoute } from "./comments.ts";
import { chatsRoute } from "./chats.ts";
import { notesRoute } from "./reference-notes.ts";
import { aiRoute } from "./ai/route.ts";
import { attachLiveDictation } from "./ai/speech-live.ts";
import { proofingRoute, stopLanguageTool } from "./languagetool.ts";
import { proofingInstall } from "./proofing-install.ts";
import { createWriteQueue } from "./write-queue.ts";

type Frontend = (request: IncomingMessage, response: ServerResponse) => void;

export async function startServer(options: {
  port: number;
  secret?: string;
  frontend: (server: Server, origin: string) => Promise<Frontend>;
}) {
  const server = createServer();
  const host = "127.0.0.1";
  server.listen(options.port, host);
  await once(server, "listening");
  const bound = server.address();
  if (!bound || typeof bound === "string") throw new Error("Missing local address.");
  const address = `${host}:${bound.port}`;
  const origin = `http://${address}`;
  const authorized = (request: IncomingMessage) => !options.secret ||
    (request.headers["x-scidoc-session"] === options.secret && (!request.headers.origin || request.headers.origin === origin));
  try {
    const defaultWorkspace = process.env.SCIDOC_WORKSPACE
      ? resolve(process.env.SCIDOC_WORKSPACE)
      : fileURLToPath(new URL("../.scidoc/workspace/", import.meta.url));
    const activePointer = join(dirname(defaultWorkspace), process.env.SCIDOC_WORKSPACE ? `${basename(defaultWorkspace)}.active-project` : "active-project");
    const activeName = await readFile(activePointer, "utf8").catch(() => "");
    let workspacePath = /^[a-f0-9-]{36}$/u.test(activeName.trim())
      ? join(dirname(defaultWorkspace), "projects", activeName.trim()) : defaultWorkspace;

    await mkdir(workspacePath, { recursive: true });
    const enqueue = createWriteQueue();
    let handleExport = exportRoute(workspacePath, origin);
    let handleLatexStyle = latexStyleRoute(workspacePath, origin);

    const collaboration = attachCollaboration(server, workspacePath, origin, authorized);
    let handleManuscript = manuscriptRoute(workspacePath, enqueue, collaboration.generation);
    let handleVersions = versionsRoute(workspacePath, origin, enqueue, collaboration.rotate);
    let handleProfiles = profilesRoute(workspacePath, origin, enqueue);
    const handleProject = projectRoute(() => workspacePath, dirname(defaultWorkspace), origin, enqueue, async (path) => {
      await writeFile(activePointer, path.split(/[\\/]/u).at(-1) ?? "");
      collaboration.switchWorkspace(path);
      workspacePath = path;
      handleManuscript = manuscriptRoute(path, enqueue, collaboration.generation);
      handleVersions = versionsRoute(path, origin, enqueue, collaboration.rotate);
      handleProfiles = profilesRoute(path, origin, enqueue);
      handleExport = exportRoute(path, origin);
      handleLatexStyle = latexStyleRoute(path, origin);
    }, defaultWorkspace);
    const handleRecovery = recoveryRoute(() => workspacePath, origin, enqueue);
    const handleComments = commentsRoute(() => workspacePath, origin, enqueue);
    const handleNotes = notesRoute(() => workspacePath, origin, enqueue);
    const handleChats = chatsRoute(() => workspacePath, origin, enqueue);
    const handleProofing = proofingRoute(origin);
    const handleAI = aiRoute(origin, () => workspacePath, enqueue);
    attachLiveDictation(server, origin, authorized, () => workspacePath, enqueue);
    // The port is already open: handle requests now, or one that comes while the frontend starts would never be
    // answered. Only those for the frontend wait for it.
    const frontend = options.frontend(server, origin);
    server.on("request", (request, response) => {
      if (request.headers.host !== address || !authorized(request)) {
        response.writeHead(403).end("Use SciDoc's local address.");
        return;
      }

      if (request.url === "/api/manuscript" || (request.url === "/api/workspace" && request.method === "GET")) {
        void handleManuscript(request, response);
        return;
      }

      const url = request.url && URL.parse(request.url, origin);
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
        void figuresRoute(request, response, workspacePath, origin, url);
        return;
      }
      if (url && url.pathname === "/api/profiles") {
        void handleProfiles(request, response);
        return;
      }
      if (url && url.pathname === "/api/profiles/file") {
        void profileFileRoute(request, response, workspacePath, origin, url);
        return;
      }
      if (url && url.pathname === "/api/profiles/latex-style") {
        void handleLatexStyle(request, response, url);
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
      if (url && url.pathname === "/api/reference-notes") {
        void handleNotes(request, response);
        return;
      }
      if (url && (url.pathname === "/api/chats" || url.pathname.startsWith("/api/chats/"))) {
        void handleChats(request, response, url.pathname);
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
      if (url && url.pathname === "/api/references/preprints") {
        void preprintRoute(request, response, url.searchParams.get("q") ?? "", url.searchParams.get("servers") ?? "");
        return;
      }
      if (url && url.pathname === "/api/references/abstract") {
        void abstractRoute(request, response, url.searchParams);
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
      if (url && path === "/api/proofing/install" && options.secret && request.method === "POST") {
        try {
          const status = proofingInstall(url.searchParams.get("action") ?? "");
          response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(status));
        } catch { response.writeHead(400).end(); }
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

      frontend.then((serve) => serve(request, response), () => response.writeHead(503).end());
    });

    await frontend;
    return {
      origin, workspace: () => workspacePath,
      async close() {
        collaboration.disconnect();
        const closed = once(server, "close");
        server.close();
        server.closeIdleConnections();
        await closed;
        await enqueue(async () => {});
        stopLanguageTool();
      },
    };
  } catch (error) {
    server.close();
    throw error;
  }
}
