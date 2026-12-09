import { isLocal, type SavedConnection } from "./connections.ts";
import { listPrice } from "./price-list.ts";

/** US dollars per million tokens; cached input is billed at its own rate where the list gives one. */
export interface Price {
  input: number;
  output: number;
  cachedInput: number | null;
  source: PriceSource;
}

export type PriceSource = "list" | "connection" | "local";

/** The connection's own price, else the price list's (see price-list.ts), else free for a model on this computer. */
export async function priceFor(connection: SavedConnection, servedModel: string): Promise<Price | null> {
  if (connection.inputPrice !== null && connection.outputPrice !== null) {
    return { input: connection.inputPrice, output: connection.outputPrice, cachedInput: null, source: "connection" };
  }
  if (connection.provider !== "ollama") {
    const listed = await listPrice(connection.provider, servedModel) ?? await listPrice(connection.provider, connection.model);
    if (listed) return { input: listed.input, output: listed.output, cachedInput: listed.cachedInput, source: "list" };
  }
  if (isLocal(connection)) return { input: 0, output: 0, cachedInput: null, source: "local" };
  return null;
}

/** Input counts include cached tokens, which are billed at the cached rate when there is one. */
export function costOf(price: Price | null, tokens: { inputTokens: number | null; outputTokens: number | null; cachedInputTokens: number | null }) {
  if (!price || tokens.inputTokens === null || tokens.outputTokens === null) return null;
  const cached = Math.min(tokens.cachedInputTokens ?? 0, tokens.inputTokens);
  const input = (tokens.inputTokens - cached) * price.input + cached * (price.cachedInput ?? price.input);
  return (input + tokens.outputTokens * price.output) / 1_000_000;
}
