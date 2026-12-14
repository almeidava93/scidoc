import { type ChildProcess, spawn } from "node:child_process";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:net";
import { dirname } from "node:path";
import { z } from "zod";
import { bundledJava, bundledLanguageTool } from "./tools.ts";

/**
 * Runs SciDoc's bundled LanguageTool on demand and passes spelling and grammar checks to it.
 *
 * LanguageTool starts on the first check, listens only on this computer, and stops with SciDoc.
 * SCIDOC_LANGUAGETOOL_URL points SciDoc at another LanguageTool server instead, such as one the
 * user already runs; nothing is started then.
 */
export type LanguageToolState = "missing" | "starting" | "ready" | "failed";

const external = process.env.SCIDOC_LANGUAGETOOL_URL?.replace(/\/+$/u, "");
let state: LanguageToolState = external ? "ready" : "missing";
let base = external ?? "";
let child: ChildProcess | undefined;
let starting: Promise<void> | undefined;
let failure = "";

const checkRequest = z.object({ language: z.string().min(2).max(35), text: z.string().max(100_000) });

const freePort = () => new Promise<number>((resolve, reject) => {
  const probe = createServer();
  probe.once("error", reject);
  probe.listen(0, "127.0.0.1", () => {
    const address = probe.address();
    probe.close(() => typeof address === "object" && address ? resolve(address.port) : reject(new Error("No free port.")));
  });
});

async function waitUntilReady(url: string, process: ChildProcess) {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (process.exitCode !== null) throw new Error(`LanguageTool stopped while starting (exit code ${process.exitCode}).`);
    try {
      if ((await fetch(`${url}/v2/languages`, { signal: AbortSignal.timeout(2000) })).ok) return;
    } catch { /* Not listening yet. */ }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("LanguageTool did not start within 90 seconds.");
}

/** Starts the bundled LanguageTool once; later calls share the same start. */
function start() {
  if (external || state === "ready") return Promise.resolve();
  starting ??= (async () => {
    const java = bundledJava();
    const jar = bundledLanguageTool();
    if (!java || !jar) {
      state = "missing";
      starting = undefined;
      return;
    }
    state = "starting";
    try {
      const port = await freePort();
      // HTTPServer listens on this computer only unless given --public.
      child = spawn(java, ["-Xmx1g", "-cp", jar, "org.languagetool.server.HTTPServer", "--port", String(port)], {
        cwd: dirname(jar), stdio: "ignore", windowsHide: true,
      });
      child.once("exit", () => {
        if (state === "ready") { state = "failed"; failure = "LanguageTool stopped."; }
        child = undefined;
        starting = undefined;
      });
      base = `http://127.0.0.1:${port}`;
      await waitUntilReady(base, child);
      state = "ready";
    } catch (error) {
      state = "failed";
      failure = error instanceof Error ? error.message : String(error);
      child?.kill();
      starting = undefined;
    }
  })();
  return starting;
}

export function stopLanguageTool() { child?.kill(); }
process.once("exit", stopLanguageTool);
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { stopLanguageTool(); process.exit(); });

export function languageToolState() {
  if (state === "missing" && !external && bundledJava() && bundledLanguageTool()) return "starting" as const;
  return state;
}

type Match = {
  offset: number; length: number; message: string;
  replacements: { value: string }[]; rule: { id: string; issueType: string; category: { id: string } };
};

/**
 * POST /api/proofing/check with {language, text} returns {state, matches}. While LanguageTool starts
 * the answer is 503 with state "starting", so the editor can use its built-in checker meanwhile.
 * GET /api/proofing/status reports the state and starts LanguageTool if it is installed.
 */
export function proofingRoute(origin: string) {
  return async (request: IncomingMessage, response: ServerResponse, path: string) => {
    const send = (status: number, body: unknown) => response.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store",
    }).end(JSON.stringify(body));
    try {
      if (path === "/api/proofing/status" && request.method === "GET") {
        void start();
        return send(200, { state: languageToolState(), ...(state === "failed" && { error: failure }) });
      }
      if (path !== "/api/proofing/check") return send(404, { error: "Unknown proofing route." });
      if (request.method !== "POST") return send(405, { error: "Use POST to check text." });
      if (request.headers.origin && request.headers.origin !== origin) return send(403, { error: "Open SciDoc locally to check text." });
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > 1024 * 1024) { request.resume(); return send(413, { error: "Check at most 1 MiB of text at a time." }); }
        chunks.push(chunk);
      }
      const { language, text } = checkRequest.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      void start();
      if (state !== "ready") return send(503, { state: languageToolState(), ...(state === "failed" && { error: failure }) });
      const result = await fetch(`${base}/v2/check`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ language, text }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!result.ok) return send(422, { error: `LanguageTool could not check this text: ${(await result.text()).slice(0, 300)}` });
      const { matches } = await result.json() as { matches: Match[] };
      return send(200, {
        state: "ready",
        // LanguageTool counts offsets in UTF-16 units, as JavaScript does.
        matches: matches.map((match) => ({
          offset: match.offset, length: match.length, message: match.message, rule: match.rule.id,
          // Only typos are spelling; LanguageTool also files confused words such as their/there as misspellings.
          kind: match.rule.category.id === "TYPOS" ? "spelling" : "grammar",
          replacements: match.replacements.slice(0, 5).map(({ value }) => value),
        })),
      });
    } catch (error) {
      return send(400, { error: error instanceof Error ? error.message : "Could not check this text." });
    }
  };
}
