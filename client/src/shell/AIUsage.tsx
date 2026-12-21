import { Fragment, useEffect, useRef, useState } from "react";
import type { ShownUsageEntry, UsageGroup, UsageTotals } from "../../../shared/ai-usage.ts";
import { formatCost } from "./aiCheck.ts";

/**
 * AI → AI usage in this document: what the document's AI requests used and cost, per provider
 * and per model, from the log saved beside the manuscript (ai-usage.json).
 */

type Usage = {
  total: UsageTotals;
  providers: (UsageTotals & { provider: string })[];
  models: UsageGroup[];
  entries: ShownUsageEntry[];
};

const providerNames: Record<string, string> = {
  anthropic: "Anthropic", openai: "OpenAI", gemini: "Google Gemini", "openai-compatible": "OpenAI-compatible", ollama: "Ollama",
};
const kinds: Record<string, string> = { check: "Check", review: "Review", reply: "Reply", chat: "Chat", dictation: "Dictation" };
const number = new Intl.NumberFormat();
const time = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

/** The cost, noting requests that have no price and so are not in it. */
function cost(totals: UsageTotals) {
  if (totals.unpriced === totals.requests && totals.requests) return "Unknown";
  return totals.unpriced ? `${formatCost(totals.cost)} + ${totals.unpriced} unpriced` : formatCost(totals.cost);
}

export function AIUsageDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [error, setError] = useState("");

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    fetch("/api/ai/usage").then(async (response) => {
      if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error ?? "SciDoc could not read the AI usage log.");
      setUsage(await response.json());
    }).catch((failure: Error) => setError(failure.message));
  }, []);

  return (
    <dialog ref={dialog} className="small-dialog ai-usage-dialog" aria-labelledby="ai-usage-title" onClose={onClose}>
      <header className="dialog-header">
        <h2 id="ai-usage-title">AI usage in this document</h2>
        <button type="button" onClick={() => dialog.current?.close()}>Close</button>
      </header>
      {error && <p role="alert" className="field-error">{error}</p>}
      {usage && !usage.entries.length && <p className="ai-empty">No AI requests yet in this document.</p>}
      {usage && usage.entries.length > 0 && (
        <>
          <dl className="ai-usage-total" aria-label="Totals">
            <div><dt>Estimated cost</dt><dd>{usage.total.unpriced === usage.total.requests ? "Unknown" : formatCost(usage.total.cost)}</dd></div>
            <div><dt>Requests</dt><dd>{number.format(usage.total.requests)}</dd></div>
            <div><dt>Tokens in</dt><dd>{number.format(usage.total.inputTokens)}</dd></div>
            <div><dt>Tokens out</dt><dd>{number.format(usage.total.outputTokens)}</dd></div>
          </dl>
          {usage.total.unpriced > 0 && (
            <p className="ai-note">
              {usage.total.unpriced === 1 ? "1 request has" : `${usage.total.unpriced} requests have`} no price, so the cost leaves {usage.total.unpriced === 1 ? "it" : "them"} out.
              Add the model's price to its connection in AI → AI connections to price future requests.
            </p>
          )}
          <table className="ai-usage-table" aria-label="Usage by provider and model">
            <thead>
              <tr className="ai-usage-head"><th scope="col">Provider and model</th><th scope="col">Requests</th><th scope="col">Tokens in</th><th scope="col">Tokens out</th><th scope="col">Cost</th></tr>
            </thead>
            <tbody>
              {usage.providers.map((provider) => (
                <Fragment key={provider.provider}>
                  <tr className="ai-usage-provider">
                    <th scope="row">{providerNames[provider.provider] ?? provider.provider}</th>
                    <td>{number.format(provider.requests)}</td><td>{number.format(provider.inputTokens)}</td>
                    <td>{number.format(provider.outputTokens)}</td><td>{cost(provider)}</td>
                  </tr>
                  {usage.models.filter((model) => model.provider === provider.provider).map((model) => (
                    <tr key={model.model} className="ai-usage-model">
                      <th scope="row">{model.model}</th>
                      <td>{number.format(model.requests)}</td><td>{number.format(model.inputTokens)}</td>
                      <td>{number.format(model.outputTokens)}</td><td>{cost(model)}</td>
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
          <h3>Recent requests</h3>
          <ol className="ai-usage-log" aria-label="Recent requests">
            {usage.entries.map((entry) => (
              <li key={entry.id}>
                <span>{time.format(new Date(entry.at))} · {kinds[entry.kind] ?? entry.kind}{entry.ok ? "" : " (failed)"} · {entry.connection}, {entry.model}</span>
                <span className="ai-usage-spent">
                  {entry.inputTokens === null ? "tokens not reported" : `${number.format(entry.inputTokens)} in, ${number.format(entry.outputTokens ?? 0)} out`}
                  {" · "}{entry.cost === null ? "cost unknown" : entry.priceSource === "local" ? "free" : formatCost(entry.cost)}
                  {entry.pricedLater && " (priced later)"}
                </span>
              </li>
            ))}
          </ol>
          {usage.entries.some((entry) => entry.pricedLater) && (
            <p className="ai-note">Requests marked “priced later” were logged without a price and are priced with the current price list.</p>
          )}
          <p className="ai-note">
            Costs are estimates from the tokens each provider reported and the prices when the request was made: the price on the
            connection, or else LiteLLM's community price list. Your provider's bill is the final word. The log is saved with this document.
          </p>
        </>
      )}
    </dialog>
  );
}
