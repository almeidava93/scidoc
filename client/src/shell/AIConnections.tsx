import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { aiConnectionsChanged } from "./aiCheck.ts";

/**
 * AI → AI connections…: the providers, endpoints, and models SciDoc may send text to when the
 * user sends a message in the AI chat or asks for a reply. Keys go to SciDoc's local server, which keeps them in the operating
 * system's credential store; the page never receives a saved key back.
 */

type Provider = "anthropic" | "openai" | "gemini" | "openai-compatible" | "ollama";

interface Connection {
  id: string;
  name: string;
  provider: Provider;
  baseUrl: string;
  model: string;
  organization: string;
  inputPrice: number | null;
  outputPrice: number | null;
  headers: string[];
  host: string;
  local: boolean;
  key: { hint: string; source: string } | null;
  keyVariable: string;
}

interface Listing {
  defaultId: string | null;
  store: string;
  connections: Connection[];
}

interface Model {
  id: string;
  name: string;
}

const providers: { value: Provider; label: string; baseUrl: string; model: string; key: "required" | "optional" | "none" }[] = [
  { value: "anthropic", label: "Anthropic", baseUrl: "https://api.anthropic.com", model: "claude-opus-5-5", key: "required" },
  { value: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "", key: "required" },
  { value: "gemini", label: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com", model: "", key: "required" },
  { value: "openai-compatible", label: "OpenAI-compatible endpoint", baseUrl: "", model: "", key: "optional" },
  { value: "ollama", label: "Ollama (on this computer)", baseUrl: "http://localhost:11434", model: "", key: "none" },
];
const providerOf = (value: Provider) => providers.find((provider) => provider.value === value) ?? providers[0];
const providerLabel = (value: Provider) => providerOf(value).label.replace(/ \(on this computer\)$/u, "");

async function call<T>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const response = await fetch(path, {
    method: init?.method ?? (init?.body === undefined ? "GET" : "POST"),
    headers: init?.body === undefined ? undefined : { "Content-Type": "application/json" },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const result = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(result.error ?? `SciDoc's server answered ${response.status}.`);
  return result;
}

export function AIConnectionsDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [listing, setListing] = useState<Listing | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<Connection | "new" | null>(null);
  const [results, setResults] = useState<Record<string, { ok: boolean; message: string }>>({});
  const [prices, setPrices] = useState<PriceListInfo | null>(null);
  const [pricesStatus, setPricesStatus] = useState<{ ok: boolean; message: string } | null>(null);

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => { call<PriceListInfo>("/api/ai/prices").then(setPrices, () => {}); }, []);

  async function updatePrices() {
    setPricesStatus({ ok: true, message: "Downloading the latest prices…" });
    try {
      const next = await call<PriceListInfo>("/api/ai/prices", { body: {} });
      setPrices(next);
      setPricesStatus({ ok: true, message: `Updated: prices for ${next.models.toLocaleString()} model${next.models === 1 ? "" : "s"}.` });
    } catch (failure) {
      setPricesStatus({ ok: false, message: (failure as Error).message });
    }
  }
  useEffect(() => {
    call<Listing>("/api/ai/connections").then(setListing, (failure: Error) => setError(failure.message));
  }, []);
  // What shows the default connection elsewhere, such as the chat, follows each change.
  const loaded = useRef(false);
  useEffect(() => {
    if (!listing) return;
    if (loaded.current) window.dispatchEvent(new Event(aiConnectionsChanged));
    loaded.current = true;
  }, [listing]);

  async function act(path: string, method: string) {
    setError("");
    try {
      setListing(await call<Listing>(path, { method, body: method === "DELETE" ? undefined : {} }));
    } catch (failure) {
      setError((failure as Error).message);
    }
  }

  async function test(connection: Connection) {
    setResults((current) => ({ ...current, [connection.id]: { ok: true, message: "Testing…" } }));
    try {
      const { message } = await call<{ message: string }>("/api/ai/test", { body: { connectionId: connection.id, connection: inputOf(connection) } });
      setResults((current) => ({ ...current, [connection.id]: { ok: true, message } }));
    } catch (failure) {
      setResults((current) => ({ ...current, [connection.id]: { ok: false, message: (failure as Error).message } }));
    }
  }

  return (
    <dialog ref={dialog} className="small-dialog ai-dialog" aria-labelledby="ai-dialog-title" onClose={onClose}>
      <header className="dialog-header">
        <h2 id="ai-dialog-title">{editing === "new" ? "Add AI connection" : editing ? `Edit ${editing.name}` : "AI connections"}</h2>
        <button type="button" onClick={() => dialog.current?.close()}>Close</button>
      </header>
      {editing ? (
        <ConnectionForm existing={editing === "new" ? null : editing} store={listing?.store ?? "the credential store"}
          onCancel={() => setEditing(null)} onSaved={(next) => { setListing(next); setEditing(null); }} />
      ) : (
        <>
          <p className="ai-note">
            SciDoc sends text to a connection only when you send a message in the chat or ask for a reply. Keys stay on this computer
            {listing ? `, in ${listing.store}` : ""}, and are never shown again.
          </p>
          {error && <p role="alert" className="field-error">{error}</p>}
          {listing && !listing.connections.length && <p className="ai-empty">No connections yet.</p>}
          <ul className="ai-connections" aria-label="AI connections">
            {listing?.connections.map((connection) => (
              <li key={connection.id} aria-label={connection.name}>
                <div className="ai-connection-head">
                  <strong>{connection.name}</strong>
                  {listing.defaultId === connection.id && <span className="ai-badge">Default</span>}
                  {connection.local && <span className="ai-badge is-local">On this computer</span>}
                </div>
                <p className="ai-connection-detail">
                  {providerLabel(connection.provider)} · {connection.model || "no model chosen"} · {connection.host}
                  {connection.key && ` · key ${connection.key.source === "store" ? "saved" : `from ${connection.key.source}`}${connection.key.hint ? ` (ends ${connection.key.hint})` : ""}`}
                </p>
                {results[connection.id] && (
                  <p role="status" className={results[connection.id].ok ? "ai-result" : "ai-result field-error"}>{results[connection.id].message}</p>
                )}
                <div className="ai-connection-actions">
                  <button type="button" onClick={() => test(connection)}>Test</button>
                  <button type="button" onClick={() => setEditing(connection)}>Edit</button>
                  {listing.defaultId !== connection.id && (
                    <button type="button" onClick={() => act(`/api/ai/connections/${connection.id}/default`, "POST")}>Make default</button>
                  )}
                  <button type="button" onClick={() => {
                    if (window.confirm(`Remove ${connection.name} and its saved key?`)) void act(`/api/ai/connections/${connection.id}`, "DELETE");
                  }}>Remove</button>
                </div>
              </li>
            ))}
          </ul>
          <div className="ai-prices-info">
            <p className="ai-note">
              Costs are estimated from <a href="https://github.com/BerriAI/litellm" target="_blank" rel="noreferrer">LiteLLM</a>'s
              community price list{prices && `, ${prices.source === "bundled" ? "included with SciDoc" : "downloaded"} on ${dateOnly.format(new Date(prices.updated))}`}.
              A price set on a connection takes precedence.
            </p>
            <button type="button" onClick={updatePrices} disabled={pricesStatus?.message.endsWith("…")}>Update prices</button>
            {pricesStatus && <p role={pricesStatus.ok ? "status" : "alert"} className={pricesStatus.ok ? "ai-result" : "ai-result field-error"}>{pricesStatus.message}</p>}
          </div>
          <div className="dialog-actions">
            <button type="button" className="primary-button" onClick={() => setEditing("new")}>Add connection</button>
          </div>
        </>
      )}
    </dialog>
  );
}

/** The saved settings as a request body, keeping saved secrets (a null header value keeps its saved value). */
function inputOf(connection: Connection) {
  return {
    name: connection.name, provider: connection.provider, baseUrl: connection.baseUrl, model: connection.model,
    organization: connection.organization, headers: connection.headers.map((name) => ({ name, value: null })),
    inputPrice: connection.inputPrice, outputPrice: connection.outputPrice,
  };
}

const hidden = "••••";
const dateOnly = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

type PriceListInfo = { source: "bundled" | "downloaded"; updated: string; models: number };
type ListPrice = { name: string; input: number; output: number; cachedInput: number | null };

/** Both prices or neither: the server ignores a price with only one half. */
function parsePrices(inputPrice: string, outputPrice: string) {
  const input = inputPrice.trim() === "" ? null : Number(inputPrice);
  const output = outputPrice.trim() === "" ? null : Number(outputPrice);
  if ((input === null) !== (output === null)) throw new Error("Enter both the input and the output price, or neither.");
  if ([input, output].some((value) => value !== null && !(value >= 0))) throw new Error("Prices must be zero or more.");
  return { inputPrice: input, outputPrice: output };
}
/** The dropdown's choice for typing a model name the provider does not list. */
const other = "\u0000other";

/** Parses "Name: value" lines; a value left as •••• keeps the saved one. */
function parseHeaders(text: string) {
  return text.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean).map((line) => {
    const colon = line.indexOf(":");
    if (colon < 1) throw new Error(`Write each header as Name: value (“${line}”).`);
    const value = line.slice(colon + 1).trim();
    return { name: line.slice(0, colon).trim(), value: value === hidden ? null : value };
  });
}

function ConnectionForm({ existing, store, onCancel, onSaved }: {
  existing: Connection | null;
  store: string;
  onCancel: () => void;
  onSaved: (listing: Listing) => void;
}) {
  const [provider, setProvider] = useState<Provider>(existing?.provider ?? "anthropic");
  const [name, setName] = useState(existing?.name ?? providerLabel("anthropic"));
  const [named, setNamed] = useState(Boolean(existing));
  const [baseUrl, setBaseUrl] = useState(existing?.baseUrl ?? "");
  const [apiKey, setApiKey] = useState("");
  const [removeKey, setRemoveKey] = useState(false);
  const [organization, setOrganization] = useState(existing?.organization ?? "");
  const [inputPrice, setInputPrice] = useState(existing?.inputPrice?.toString() ?? "");
  const [outputPrice, setOutputPrice] = useState(existing?.outputPrice?.toString() ?? "");
  const [listPrice, setListPrice] = useState<ListPrice | null>(null);
  const [headers, setHeaders] = useState(existing?.headers.map((header) => `${header}: ${hidden}`).join("\n") ?? "");
  const [model, setModel] = useState(existing?.model ?? providerOf("anthropic").model);
  // The price list's price for the model, shown as the price fields' placeholders.
  useEffect(() => {
    setListPrice(null);
    if (!model || provider === "ollama") return;
    const timer = window.setTimeout(() => {
      call<{ price: ListPrice | null }>(`/api/ai/prices?${new URLSearchParams({ provider, model })}`).then(({ price }) => setListPrice(price), () => {});
    }, 250);
    return () => window.clearTimeout(timer);
  }, [provider, model]);
  const [models, setModels] = useState<Model[]>([]);
  /** Whether the user is typing a model name instead of choosing one from the provider's list. */
  const [typing, setTyping] = useState(false);
  const modelInput = useRef<HTMLInputElement>(null);
  useEffect(() => { if (typing) modelInput.current?.focus(); }, [typing]);
  const [status, setStatus] = useState<{ ok: boolean; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const info = providerOf(provider);
  const local = /^https?:\/\/(localhost|127\.|\[::1\])/u.test(baseUrl || info.baseUrl);
  const savedKey = existing?.provider === provider ? existing.key : null;

  const body = useCallback(() => ({
    connectionId: existing?.id,
    connection: {
      name, provider, baseUrl, model, organization, removeKey,
      ...parsePrices(inputPrice, outputPrice),
      ...(apiKey.trim() && { apiKey: apiKey.trim() }),
      headers: provider === "openai-compatible" ? parseHeaders(headers) : [],
    },
  }), [existing, name, provider, baseUrl, model, organization, removeKey, apiKey, headers, inputPrice, outputPrice]);

  const loadModels = useCallback(async (quiet = false) => {
    if (!quiet) setStatus({ ok: true, message: "Loading models…" });
    try {
      const { models: found } = await call<{ models: Model[] }>("/api/ai/models", { body: body() });
      setModels(found);
      if (!quiet) setStatus({ ok: true, message: found.length ? `${found.length} models available.` : "The endpoint lists no models; type the model's name." });
    } catch (failure) {
      if (!quiet) setStatus({ ok: false, message: (failure as Error).message });
    }
  }, [body]);

  // A saved connection lists its models when it opens; a new one waits for its key or address.
  const loadedFor = useRef("");
  useEffect(() => {
    if (!existing || loadedFor.current === existing.id) return;
    loadedFor.current = existing.id;
    void loadModels(true);
  }, [existing, loadModels]);

  function chooseProvider(next: Provider) {
    setProvider(next);
    setModels([]);
    setTyping(false);
    setStatus(null);
    setBaseUrl(existing?.provider === next ? existing.baseUrl : "");
    setModel(existing?.provider === next ? existing.model : providerOf(next).model);
    if (!named) setName(providerLabel(next));
  }

  async function run(action: "test" | "save", event?: FormEvent) {
    event?.preventDefault();
    setBusy(true);
    setStatus(action === "test" ? { ok: true, message: "Testing…" } : null);
    try {
      if (action === "test") {
        const result = await call<{ message: string; models: Model[] }>("/api/ai/test", { body: body() });
        if (result.models.length) setModels(result.models);
        setStatus({ ok: true, message: result.message });
      } else {
        const { connection } = body();
        onSaved(await call<Listing>(existing ? `/api/ai/connections/${existing.id}` : "/api/ai/connections",
          { method: existing ? "PUT" : "POST", body: connection }));
      }
    } catch (failure) {
      setStatus({ ok: false, message: (failure as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="ai-form" onSubmit={(event) => run("save", event)}>
      <label>Provider
        <select value={provider} onChange={(event) => chooseProvider(event.target.value as Provider)}>
          {providers.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </label>
      <label>Name<input value={name} required onChange={(event) => { setName(event.target.value); setNamed(true); }} /></label>
      <label>{provider === "openai-compatible" ? "Base URL" : "Base URL (optional, for a gateway or proxy)"}
        <input type="text" inputMode="url" value={baseUrl} required={provider === "openai-compatible"}
          placeholder={info.baseUrl || "https://example.org/v1"} onChange={(event) => setBaseUrl(event.target.value)} />
      </label>
      {info.key !== "none" && (
        <div className="ai-key">
          <label>{info.key === "optional" ? "API key (if the endpoint needs one)" : "API key"}
            <input type="password" autoComplete="off" spellCheck={false} value={apiKey}
              placeholder={savedKey && !removeKey ? "Leave empty to keep the saved key" : ""}
              onChange={(event) => { setApiKey(event.target.value); setRemoveKey(false); }} />
          </label>
          {savedKey && !removeKey && (
            <p className="ai-key-state">
              {savedKey.source === "store" ? `Saved in ${store}` : `Using ${savedKey.source} from the environment`}
              {savedKey.hint && ` · ends in ${savedKey.hint}`}
              {savedKey.source === "store" && <button type="button" className="link-button" onClick={() => { setRemoveKey(true); setApiKey(""); }}>Remove key</button>}
            </p>
          )}
          {removeKey && <p className="ai-key-state">The saved key will be removed when you save.</p>}
          {!savedKey && existing && <p className="ai-key-state">Or set {existing.keyVariable} before starting SciDoc.</p>}
        </div>
      )}
      {provider === "openai" && (
        <label>Organization ID (optional)<input value={organization} onChange={(event) => setOrganization(event.target.value)} /></label>
      )}
      {provider === "openai-compatible" && (
        <label>Extra headers (optional, one “Name: value” per line; values are kept with the key)
          <textarea rows={2} spellCheck={false} value={headers} placeholder="api-key: …" onChange={(event) => setHeaders(event.target.value)} />
        </label>
      )}
      <div className="ai-model">
        {models.length && !typing ? (
          <label>Model
            <select value={model} required onChange={(event) => {
              if (event.target.value === other) setTyping(true);
              else setModel(event.target.value);
            }}>
              {!model && <option value="">Choose a model</option>}
              {model && !models.some((option) => option.id === model) && <option value={model}>{model} (not in the provider's list)</option>}
              {models.map((option) => (
                <option key={option.id} value={option.id}>{option.name === option.id ? option.id : `${option.name} (${option.id})`}</option>
              ))}
              <option value={other}>Other: type a model name…</option>
            </select>
          </label>
        ) : (
          <label>Model
            <input value={model} spellCheck={false} required ref={modelInput}
              placeholder={models.length ? "Type the model's name" : "Load models, or type the model's name"}
              onChange={(event) => setModel(event.target.value)} />
          </label>
        )}
        {typing && models.length
          ? <button type="button" onClick={() => setTyping(false)}>Choose from list</button>
          : <button type="button" onClick={() => loadModels()}>Load models</button>}
      </div>
      {provider !== "ollama" && (
        <fieldset className="ai-prices">
          <legend>Price, to estimate costs (US$ per million tokens)</legend>
          <label>Input<input type="number" min="0" step="any" inputMode="decimal" value={inputPrice}
            placeholder={listPrice ? String(listPrice.input) : "Unknown"} onChange={(event) => setInputPrice(event.target.value)} /></label>
          <label>Output<input type="number" min="0" step="any" inputMode="decimal" value={outputPrice}
            placeholder={listPrice ? String(listPrice.output) : "Unknown"} onChange={(event) => setOutputPrice(event.target.value)} /></label>
          <p className="ai-key-state">
            {listPrice ? `Empty uses the price list's price for ${listPrice.name}.`
              : local ? "Empty counts this connection as free, because it runs on this computer."
                : "Without a price, SciDoc logs the tokens but not the cost. Use your provider's price list."}
          </p>
        </fieldset>
      )}
      {status && <p role={status.ok ? "status" : "alert"} className={status.ok ? "ai-result" : "ai-result field-error"}>{status.message}</p>}
      <div className="dialog-actions">
        <button type="button" disabled={busy} onClick={() => run("test")}>Test connection</button>
        <button type="button" onClick={onCancel}>Cancel</button>
        <button type="submit" className="primary-button" disabled={busy}>Save</button>
      </div>
    </form>
  );
}
