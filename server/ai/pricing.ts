import { isLocal, type SavedConnection } from "./connections.ts";

/**
 * Prices in US dollars per million tokens. SciDoc knows only Anthropic's list prices (as of November
 * 2026). For other hosted providers the user enters the price on the connection, because prices
 * change and differ by account; without one, SciDoc logs the tokens and leaves the cost unknown.
 */
export const anthropicListPrices: Record<string, { input: number; output: number }> = {
  "claude-fable-5-2": { input: 8, output: 40 },
  "claude-mythos-5-2": { input: 8, output: 40 },
  "claude-fable-5-1": { input: 10, output: 50 },
  "claude-mythos-5-1": { input: 10, output: 50 },
  "claude-fable-5": { input: 10, output: 50 },
  "claude-opus-5-5": { input: 4, output: 20 },
  "claude-opus-5": { input: 5, output: 25 },
  "claude-opus-4-8": { input: 5, output: 25 },
  "claude-opus-4-7": { input: 5, output: 25 },
  "claude-opus-4-6": { input: 5, output: 25 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-sonnet-5": { input: 2, output: 10 },
  "claude-sonnet-4-6": { input: 3, output: 15 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  "claude-haiku-4-5": { input: 1, output: 5 },
};

export type PriceSource = "list" | "connection" | "local";

/** The price for a request: the connection's own, else a list price, else free for a model on this computer. */
export function priceFor(connection: SavedConnection, servedModel: string): { input: number; output: number; source: PriceSource } | null {
  if (connection.inputPrice !== null && connection.outputPrice !== null) {
    return { input: connection.inputPrice, output: connection.outputPrice, source: "connection" };
  }
  if (connection.provider === "anthropic") {
    const list = anthropicListPrices[servedModel] ?? anthropicListPrices[connection.model];
    if (list) return { ...list, source: "list" };
  }
  if (isLocal(connection)) return { input: 0, output: 0, source: "local" };
  return null;
}

export function costOf(price: { input: number; output: number } | null, inputTokens: number | null, outputTokens: number | null) {
  if (!price || inputTokens === null || outputTokens === null) return null;
  return (inputTokens * price.input + outputTokens * price.output) / 1_000_000;
}
