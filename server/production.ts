import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { startServer } from "./app.ts";

const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
  ".wasm": "application/wasm", ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf",
};

export function startProduction(secret: string) {
  const root = fileURLToPath(new URL("../../dist/", import.meta.url));
  return startServer({
    port: 0, secret,
    async frontend(_server, origin) {
      const index = await readFile(join(root, "index.html"));
      return async (request, response) => {
        const path = URL.parse(request.url ?? "", origin)?.pathname;
        const type = path && types[extname(path)];
        const data = path === "/" ? index : path && type && /^\/assets\/[\w.-]+$/u.test(path)
          ? await readFile(join(root, path)).catch(() => null) : null;
        if (!data || request.method !== "GET") return response.writeHead(404).end();
        response.writeHead(200, {
          "Content-Type": type || types[".html"],
          "Content-Security-Policy": `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; worker-src 'self' blob:; connect-src 'self' blob: ${origin.replace("http:", "ws:")}; frame-ancestors 'none'; object-src 'none'; base-uri 'none'`,
          "X-Content-Type-Options": "nosniff",
        }).end(data);
      };
    },
  });
}
