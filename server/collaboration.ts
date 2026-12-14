import type { IncomingMessage, Server } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Hocuspocus } from "@hocuspocus/server";
import { prosemirrorJSONToYDoc } from "@tiptap/y-tiptap";
import { WebSocketServer } from "ws";
import { encodeStateAsUpdate } from "yjs";
import { liveBody, liveDraft, liveRoom } from "../shared/live-draft.ts";
import { manuscriptSchema } from "../shared/manuscript.ts";
import { loadManuscript } from "./manuscript.ts";

export function attachCollaboration(server: Server, workspace: string, origin: string, authorized: (request: IncomingMessage) => boolean) {
  let activeWorkspace = workspace;
  let database: DatabaseSync;
  let select: ReturnType<DatabaseSync["prepare"]>;
  let store: ReturnType<DatabaseSync["prepare"]>;
  let generation: ReturnType<DatabaseSync["prepare"]>;
  function openDatabase(path: string) {
    database = new DatabaseSync(join(path, "live-draft.sqlite"));
    database.exec(`PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS live_drafts (name TEXT PRIMARY KEY, state BLOB NOT NULL) STRICT;`);
    select = database.prepare("SELECT state FROM live_drafts WHERE name = ?");
    store = database.prepare(`INSERT INTO live_drafts (name, state) VALUES (?, ?)
    ON CONFLICT (name) DO UPDATE SET state = excluded.state`);
    database.exec("CREATE TABLE IF NOT EXISTS draft_control (key TEXT PRIMARY KEY, value INTEGER NOT NULL) STRICT");
    generation = database.prepare("SELECT value FROM draft_control WHERE key = 'generation'");
  }
  openDatabase(workspace);
  server.once("close", () => database.close());
  const currentGeneration = () => Number(generation.get()?.value ?? 0);
  const room = (value = currentGeneration()) => value === 0 ? liveRoom : `${liveRoom}-${value}`;
  const hocuspocus = new Hocuspocus({
    async onAuthenticate({ documentName }) {
      if (documentName !== room()) throw new Error("This live draft was replaced. Reload the page.");
    },
    async onLoadDocument({ documentName }) {
      const existing = select.get(documentName);
      if (existing?.state instanceof Uint8Array) return existing.state;

      const { snapshot, etag } = await loadManuscript(activeWorkspace);
      const document = prosemirrorJSONToYDoc(manuscriptSchema, snapshot.document, liveBody);
      try {
        const { settings, references } = liveDraft(document);
        settings.set("title", snapshot.metadata.title);
        settings.set("abstract", snapshot.metadata.abstract);
        settings.set("authors", JSON.stringify(snapshot.metadata.authors));
        settings.set("citationStyle", snapshot.citationStyle ?? "apa");
        settings.set("language", snapshot.metadata.language);
        settings.set("savedVersion", etag);
        for (const reference of snapshot.references) references.set(reference.id, reference);
        const state = encodeStateAsUpdate(document);
        store.run(documentName, state);
        return state;
      } finally {
        document.destroy();
      }
    },
    async onChange({ document, documentName }) {
      store.run(documentName, encodeStateAsUpdate(document));
    },
  });

  const sockets = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });
  server.on("upgrade", (request, socket, head) => {
    if (request.url !== "/api/live") return;
    if (!authorized(request) || request.headers.origin !== origin || request.headers.host !== new URL(origin).host) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    sockets.handleUpgrade(request, socket, head, (ws) => {
      const connection = hocuspocus.handleConnection(ws, new Request(`${origin}/api/live`));
      ws.on("message", (data) => {
        const bytes = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data);
        connection.handleMessage(bytes);
      });
      ws.on("pong", () => connection.touch());
      ws.on("error", () => ws.terminate());
      ws.on("close", () => connection.handleClose());
    });
  });
  return {
    disconnect() { for (const client of sockets.clients) client.terminate(); },
    generation: currentGeneration,
    rotate() {
      const previous = room();
      database.exec("BEGIN IMMEDIATE");
      try {
        database.prepare("INSERT INTO draft_control (key, value) VALUES ('generation', 1) ON CONFLICT(key) DO UPDATE SET value = value + 1").run();
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
      hocuspocus.closeConnections(previous);
    },
    switchWorkspace(path: string) {
      const previous = room();
      const nextGeneration = currentGeneration() + 1;
      hocuspocus.closeConnections(previous);
      database.close();
      activeWorkspace = path;
      openDatabase(path);
      database.prepare("INSERT INTO draft_control (key, value) VALUES ('generation', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(nextGeneration);
    },
  };
}
