import { z } from "zod";

/**
 * A log of the AI requests made for one document, stored beside it in ai-usage.json and saved with
 * the project. Costs are estimates in US dollars, priced when the request was made, so a later price
 * change never rewrites history.
 */

const count = z.number().int().nonnegative().nullable();

export const usageEntry = z.strictObject({
  id: z.string().min(1).max(64),
  at: z.iso.datetime(),
  /** What the request was for: "check" is the copy edit. */
  kind: z.string().min(1).max(40),
  connection: z.string().max(80),
  provider: z.string().max(40),
  /** The model that answered, which can differ from the one asked for after a server-side fallback. */
  model: z.string().max(200),
  host: z.string().max(200),
  local: z.boolean(),
  /** Requests sent, including a retry after a malformed answer. */
  requests: z.number().int().positive(),
  characters: z.number().int().nonnegative(),
  inputTokens: count,
  outputTokens: count,
  /** Input tokens the provider served from its cache, when it says so. */
  cachedInputTokens: count,
  /** US dollars, or null when the price or the token counts are unknown. */
  cost: z.number().nonnegative().nullable(),
  /** Where the price came from: a provider's list price, the connection's settings, or free because it is local. */
  priceSource: z.enum(["list", "connection", "local"]).nullable(),
  ok: z.boolean(),
});
export type UsageEntry = z.infer<typeof usageEntry>;

/**
 * An entry as the usage view shows it. A request logged without a price, for example before its model
 * was in the price list, is priced with the current list when shown; the log itself is not changed.
 */
export type ShownUsageEntry = UsageEntry & { pricedLater?: true };

export const usageFile = z.strictObject({ version: z.literal(1), entries: z.array(usageEntry) });
export type UsageFile = z.infer<typeof usageFile>;
export const emptyUsage = (): UsageFile => ({ version: 1, entries: [] });

export interface UsageTotals {
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cost: number;
  /** Requests whose cost is unknown, so the total cost leaves them out. */
  unpriced: number;
}

export interface UsageGroup extends UsageTotals {
  provider: string;
  model: string;
}

function add(totals: UsageTotals, entry: UsageEntry) {
  totals.requests += entry.requests;
  totals.inputTokens += entry.inputTokens ?? 0;
  totals.outputTokens += entry.outputTokens ?? 0;
  if (entry.cost === null) totals.unpriced += entry.requests;
  else totals.cost += entry.cost;
}

const zero = (): UsageTotals => ({ requests: 0, inputTokens: 0, outputTokens: 0, cost: 0, unpriced: 0 });

/** Totals for the document, per provider, and per model within each provider, most expensive first. */
export function summarizeUsage(file: { entries: UsageEntry[] }) {
  const total = zero();
  const providers = new Map<string, UsageTotals>();
  const models = new Map<string, UsageGroup>();
  for (const entry of file.entries) {
    add(total, entry);
    if (!providers.has(entry.provider)) providers.set(entry.provider, zero());
    add(providers.get(entry.provider) as UsageTotals, entry);
    const key = `${entry.provider}\u0000${entry.model}`;
    if (!models.has(key)) models.set(key, { provider: entry.provider, model: entry.model, ...zero() });
    add(models.get(key) as UsageGroup, entry);
  }
  const byCost = (a: UsageTotals, b: UsageTotals) => b.cost - a.cost || b.requests - a.requests;
  return {
    total,
    providers: [...providers].map(([provider, totals]) => ({ provider, ...totals })).sort(byCost),
    models: [...models.values()].sort(byCost),
  };
}
