import { startProduction } from "../server/production.ts";

// The session secret never appears in process arguments, environment or renderer JavaScript.
process.parentPort.once("message", async ({ data }) => {
  try {
    const backend = await startProduction(data.secret);
    process.parentPort.once("message", async () => {
      await backend.close();
      process.exit(0);
    });
    process.parentPort.postMessage({ origin: backend.origin });
  } catch (error) {
    process.parentPort.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
});
