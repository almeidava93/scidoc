import { useEffect, useRef, useState } from "react";
import { type AIConnectionSummary, aiConnectionsChanged } from "./aiCheck.ts";
import { Icon } from "./Icon.tsx";

type Listing = { defaultId: string | null; connections: AIConnectionSummary[] };

async function call<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, body === undefined ? undefined
    : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const result = await response.json().catch(() => ({})) as T & { error?: string };
  if (!response.ok) throw new Error(result.error ?? `SciDoc's server answered ${response.status}.`);
  return result;
}

/**
 * The model name under the chat box, as a menu: choose which connection answers, and which of its models. Both are
 * the connection settings themselves (the default connection, and that connection's model), so comments' AI replies
 * and checks follow too.
 */
export function ModelPicker({ model, onConnections }: { model: string; onConnections: () => void }) {
  const [open, setOpen] = useState(false);
  const [listing, setListing] = useState<Listing | null>(null);
  /** The default connection's models; a string while loading or when they cannot be listed. */
  const [models, setModels] = useState<{ id: string; name: string }[] | string>("Loading models…");
  const [filter, setFilter] = useState("");
  const [error, setError] = useState("");
  const wrap = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  const chosen = listing?.connections.find(({ id }) => id === listing.defaultId) ?? null;

  useEffect(() => {
    if (!open) return;
    setError("");
    setFilter("");
    call<Listing>("/api/ai/connections").then(setListing, (failure: Error) => setError(failure.message));
    const close = (event: PointerEvent) => { if (!wrap.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);

  const chosenId = chosen?.id;
  useEffect(() => {
    if (!open || !chosenId) return;
    let current = true;
    setModels("Loading models…");
    call<{ models: { id: string; name: string }[] }>(`/api/ai/connections/${chosenId}/models`)
      .then(({ models: found }) => { if (current) setModels(found); })
      .catch((failure: Error) => { if (current) setModels(failure.message); });
    return () => { current = false; };
  }, [open, chosenId]);

  async function choose(path: string, body: unknown) {
    setError("");
    try {
      await call(path, body);
      setListing(await call<Listing>("/api/ai/connections"));
      window.dispatchEvent(new Event(aiConnectionsChanged));
    } catch (failure) {
      setError((failure as Error).message);
    }
  }

  const close = () => {
    setOpen(false);
    button.current?.focus();
  };
  const shown = Array.isArray(models) ? models.filter(({ id, name }) => `${id} ${name}`.toLowerCase().includes(filter.trim().toLowerCase())) : [];

  return (
    // Escape closes the menu, wherever the focus is in it or on its button, and not the chat around it.
    // biome-ignore lint/a11y/noStaticElementInteractions: the keys belong to the button and menu inside.
    <span className="chat-model-wrap" ref={wrap}
      onKeyDown={(event) => { if (event.key === "Escape" && open) { event.stopPropagation(); close(); } }}>
      <button ref={button} type="button" className="chat-model chat-model-button" aria-haspopup="menu" aria-expanded={open}
        title="Choose the connection and model" onClick={() => setOpen((value) => !value)}>
        <span className="chat-model-name">{model}</span>
        <Icon name="chevron-down" size={12} />
      </button>
      {open && (
        <div className="chat-model-menu" role="menu" aria-label="Connection and model">
          <p className="chat-model-heading">Connection</p>
          {listing?.connections.map((connection) => (
            <button key={connection.id} type="button" role="menuitemradio" aria-checked={connection.id === listing.defaultId}
              className="chat-menu-item chat-model-item" onClick={() => void choose(`/api/ai/connections/${connection.id}/default`, {})}>
              <span>{connection.name}</span>
              <small>{connection.model}</small>
            </button>
          ))}
          {chosen && <>
            <p className="chat-model-heading">Model of {chosen.name}</p>
            {Array.isArray(models) && models.length > 8 && (
              <input className="chat-model-filter" type="search" placeholder="Find a model" aria-label="Find a model" value={filter}
                // biome-ignore lint/a11y/noAutofocus: the menu was opened to pick from a long list.
                autoFocus onChange={(event) => setFilter(event.target.value)} />
            )}
            {typeof models === "string"
              ? <p className="chat-model-note">{models}</p>
              : <div className="chat-model-list">
                  {!models.some(({ id }) => id === chosen.model) && !filter && (
                    <button type="button" role="menuitemradio" aria-checked className="chat-menu-item chat-model-item">
                      <span>{chosen.model}</span>
                    </button>
                  )}
                  {shown.map((option) => (
                    <button key={option.id} type="button" role="menuitemradio" aria-checked={option.id === chosen.model}
                      className="chat-menu-item chat-model-item" onClick={() => void choose(`/api/ai/connections/${chosen.id}/model`, { model: option.id })}>
                      <span>{option.name}</span>
                      {option.name !== option.id && <small>{option.id}</small>}
                    </button>
                  ))}
                  {!shown.length && filter && <p className="chat-model-note">No model matches.</p>}
                </div>}
          </>}
          {error && <p className="chat-model-note field-error" role="alert">{error}</p>}
          <button type="button" role="menuitem" className="chat-menu-item chat-model-more" onClick={() => { setOpen(false); onConnections(); }}>AI connections…</button>
        </div>
      )}
    </span>
  );
}
