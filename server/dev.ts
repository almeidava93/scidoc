import { createServer as createViteServer } from "vite";
import { startServer } from "./app.ts";

const port = Number(process.env.SCIDOC_PORT ?? 4317);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("SCIDOC_PORT must be an integer between 1 and 65535.");
}

const backend = await startServer({
  port,
  async frontend(server) {
    const vite = await createViteServer({ server: { middlewareMode: true, ws: { server } } });
    return (request, response) => vite.middlewares(request, response);
  },
});
console.log("SciDoc is ready at", backend.origin);
console.log("Workspace:", backend.workspace());
