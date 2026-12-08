import type { Server } from "node:http";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Hocuspocus } from "@hocuspocus/server";
import { prosemirrorJSONToYDoc } from "@tiptap/y-tiptap";
import { WebSocketServer } from "ws";
import { encodeStateAsUpdate } from "yjs";
import { liveBody, liveDraft, liveRoom } from "../shared/live-draft.ts";
import { manuscriptSchema } from "../shared/manuscript.ts";
import { loadManuscript } from "./manuscript.ts";

export function attachCollaboration(server: Server, workspace: string, origin: string) {
  const database = new DatabaseSync(join(workspace, "live-draft.sqlite"));
  server.once("close", () => database.close());
  database.exec(`PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS live_drafts (name TEXT PRIMARY KEY, state BLOB NOT NULL) STRICT;`);
  const select = database.prepare("SELECT state FROM live_drafts WHERE name = ?");
  const store = database.prepare(`INSERT INTO live_drafts (name, state) VALUES (?, ?)
    ON CONFLICT (name) DO UPDATE SET state = excluded.state`);
  const hocuspocus = new Hocuspocus({
    async onAuthenticate({ documentName }) {
      if (documentName !== liveRoom) throw new Error("Unknown live draft.");
    },
    async onLoadDocument({ documentName }) {
      const existing = select.get(documentName);
      if (existing?.state instanceof Uint8Array) return existing.state;

      const { snapshot, etag } = await loadManuscript(workspace);
      const document = prosemirrorJSONToYDoc(manuscriptSchema, snapshot.document, liveBody);
      try {
        const { settings, references } = liveDraft(document);
        settings.set("title", snapshot.metadata.title);
        settings.set("abstract", snapshot.metadata.abstract);
        settings.set("authors", snapshot.metadata.authors.join("\n"));
        settings.set("citationStyle", snapshot.citationStyle ?? "apa");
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
    if (request.headers.origin !== origin || request.headers.host !== new URL(origin).host) {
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
}
