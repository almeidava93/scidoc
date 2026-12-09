import { randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { emptyUsage, type ShownUsageEntry, type UsageEntry, usageFile } from "../../shared/ai-usage.ts";
import type { createWriteQueue } from "../write-queue.ts";
import { describe as describeConnection, type SavedConnection } from "./connections.ts";
import { listPrice } from "./price-list.ts";
import { costOf, priceFor } from "./pricing.ts";
import type { TokenUsage } from "./providers.ts";

/** The document's AI request log, beside manuscript.json and saved with the project. */
export const usageName = "ai-usage.json";

export async function loadUsage(workspace: string) {
  const text = await readFile(join(workspace, usageName), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  const file = text === null ? emptyUsage() : usageFile.parse(JSON.parse(text));
  return { file, exists: text !== null, body: `${JSON.stringify(file, null, 2)}\n` };
}

/**
 * Prices requests that were logged without a price, using the current price list. Requests that had a
 * price keep it, so a later price change never rewrites a cost that was known.
 */
export async function priceUnpriced(entries: UsageEntry[]): Promise<ShownUsageEntry[]> {
  return Promise.all(entries.map(async (entry) => {
    if (entry.cost !== null || entry.inputTokens === null || entry.outputTokens === null || entry.provider === "ollama") return entry;
    const listed = await listPrice(entry.provider, entry.model);
    if (!listed) return entry;
    const cost = costOf({ ...listed, source: "list" }, entry);
    return { ...entry, cost, priceSource: "list" as const, pricedLater: true as const };
  }));
}

/** Prices the request and adds it to the log of the document it was made for. */
export async function logUsage(workspace: string, enqueue: ReturnType<typeof createWriteQueue>, details: {
  kind: string; connection: SavedConnection; usage: TokenUsage; characters: number; ok: boolean;
}): Promise<UsageEntry> {
  const { connection, usage } = details;
  const price = await priceFor(connection, usage.model);
  const entry: UsageEntry = {
    id: randomUUID(),
    at: new Date().toISOString(),
    kind: details.kind,
    connection: connection.name,
    provider: connection.provider,
    model: usage.model || connection.model,
    host: describeConnection(connection).host,
    local: describeConnection(connection).local,
    requests: usage.requests,
    characters: details.characters,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    cachedInputTokens: usage.cachedInputTokens,
    cost: costOf(price, usage),
    priceSource: price?.source ?? null,
    ok: details.ok,
  };
  await enqueue(async () => {
    const { file } = await loadUsage(workspace);
    file.entries.push(entry);
    const path = join(workspace, usageName);
    const temporary = `${path}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify(file, null, 2)}\n`);
    await rename(temporary, path);
  });
  return entry;
}
