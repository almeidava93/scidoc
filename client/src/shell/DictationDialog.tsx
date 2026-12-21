import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { type DictationSettings, dictationLanguages, type InstalledModel } from "../../../shared/speech.ts";
import { type DictationConnection, type DictationState, dictationCall } from "./dictation.ts";

/**
 * AI → Dictation…: where dictation in the chat turns speech into text.
 *
 * - On this computer: SciDoc downloads a Whisper model from Hugging Face once and runs it itself, so the audio never
 *   leaves the computer. The suggested models are listed; any other Whisper or Moonshine model converted for
 *   transformers.js can be added by its Hugging Face name.
 * - Through an AI connection: OpenAI, Gemini, or an OpenAI-compatible endpoint, which can itself be a speech server on
 *   this computer (Speaches, LocalAI, whisper.cpp's server).
 */

const megabytes = (bytes: number) => `${Math.max(1, Math.round(bytes / 1_000_000)).toLocaleString()} MB`;
const providerLabels: Record<DictationConnection["provider"], string> = { openai: "OpenAI", gemini: "Google Gemini", "openai-compatible": "OpenAI-compatible" };
/** A model to suggest first for each provider, when it lists it. */
const preferred = ["gpt-live-transcribe", "gpt-4o-mini-transcribe", "whisper-1", "gemini-2.5-flash", "whisper-large-v3-turbo"];

export function DictationDialog({ onClose, onConnections }: { onClose: () => void; onConnections: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [state, setState] = useState<DictationState | null>(null);
  const [error, setError] = useState("");
  const [custom, setCustom] = useState("");
  /** Models each connection lists, once loaded. */
  const [models, setModels] = useState<Record<string, { id: string; name: string }[] | string>>({});

  useEffect(() => { dialog.current?.showModal(); }, []);
  const refresh = useCallback(() => dictationCall("/api/ai/dictation").then(setState, (failure: Error) => setError(failure.message)), []);
  useEffect(() => { void refresh(); }, [refresh]);

  // While a model downloads, its progress is polled.
  const downloading = state?.install.job;
  useEffect(() => {
    if (!downloading) return;
    const timer = window.setInterval(() => void refresh(), 700);
    return () => window.clearInterval(timer);
  }, [downloading, refresh]);

  async function act(path: string, init?: { method?: string; body?: unknown }) {
    setError("");
    try {
      setState(await dictationCall(path, init));
      return true;
    } catch (failure) {
      setError((failure as Error).message);
      // What the server has now, so an earlier result is not shown beside this error.
      void refresh();
      return false;
    }
  }

  // Changes are saved one at a time, each on top of the last, so a quick second change never undoes the first.
  const latest = useRef<DictationSettings | null>(null);
  const saving = useRef(Promise.resolve(true));
  const pending = useRef(0);
  useEffect(() => { if (state && !pending.current) latest.current = state.settings; }, [state]);
  const save = (change: Partial<DictationSettings>) => {
    if (!latest.current) return Promise.resolve(false);
    const next = { ...latest.current, ...change };
    latest.current = next;
    pending.current += 1;
    saving.current = saving.current.then(() => act("/api/ai/dictation", { method: "PUT", body: next }))
      .finally(() => { pending.current -= 1; });
    return saving.current;
  };
  const settings = state?.settings;
  const source = settings?.source;

  async function loadModels(connection: DictationConnection) {
    if (Array.isArray(models[connection.id])) return models[connection.id] as { id: string; name: string }[];
    setModels((current) => ({ ...current, [connection.id]: "Loading models…" }));
    try {
      const { models: found } = await dictationCall<{ models: { id: string; name: string }[] }>("/api/ai/dictation/models", { body: { connectionId: connection.id } });
      setModels((current) => ({ ...current, [connection.id]: found }));
      return found;
    } catch (failure) {
      setModels((current) => ({ ...current, [connection.id]: (failure as Error).message }));
      return [];
    }
  }

  // The chosen connection's models are listed when the dialog opens.
  const listedFor = useRef("");
  useEffect(() => {
    if (source?.kind !== "connection" || listedFor.current === source.connectionId) return;
    const connection = state?.connections.find(({ id }) => id === source.connectionId);
    if (!connection) return;
    listedFor.current = connection.id;
    void loadModels(connection);
  });

  async function chooseConnection(connection: DictationConnection) {
    if (!settings) return;
    const found = await loadModels(connection);
    const model = preferred.find((name) => found.some(({ id }) => id === name)) ?? found[0]?.id;
    if (model) await save({ source: { kind: "connection", connectionId: connection.id, model } });
    else setError(`${connection.name} lists no models. Type the model's name in the box beside it.`);
  }

  function install(id: string, event?: FormEvent) {
    event?.preventDefault();
    void act("/api/ai/dictation/install", { body: { id } }).then((ok) => { if (ok && event) setCustom(""); });
  }

  const installed = new Map(state?.installed.map((model) => [model.id, model]));
  // Suggested models first, then the others the author added.
  const rows: { id: string; name: string; note: string; size: string; model?: InstalledModel }[] = [
    ...(state?.catalog ?? []).map((entry) => ({ id: entry.id, name: entry.name, note: entry.note, size: `about ${megabytes(entry.megabytes * 1_000_000)}`, model: installed.get(entry.id) })),
    ...(state?.installed ?? []).filter(({ id }) => !state?.catalog.some((entry) => entry.id === id))
      .map((model) => ({ id: model.id, name: model.name, note: model.id, size: megabytes(model.bytes), model })),
  ];
  const last = state?.install.last;

  return (
    <dialog ref={dialog} className="small-dialog ai-dialog dictation-dialog" aria-labelledby="dictation-title" onClose={onClose}>
      <header className="dialog-header">
        <h2 id="dictation-title">Dictation</h2>
        <button type="button" onClick={() => dialog.current?.close()}>Close</button>
      </header>
      <p className="ai-note">
        Speak instead of typing in the AI chat: press the microphone beside the message box. Choose where your voice is turned
        into text. Recordings are never saved.
      </p>
      {error && <p role="alert" className="field-error">{error}</p>}

      <section className="dictation-section" aria-labelledby="dictation-local">
        <h3 id="dictation-local">On this computer</h3>
        <p className="ai-note">
          Downloaded once from Hugging Face, then run inside SciDoc. Your voice never leaves this computer, and dictation works
          offline. Larger models are more accurate but slower to load and to run.
        </p>
        <ul className="ai-connections dictation-models" aria-label="Speech models on this computer">
          {rows.map((row) => {
            const busy = downloading?.id === row.id;
            const chosen = source?.kind === "local" && source.model === row.id;
            return (
              <li key={row.id} aria-label={row.name}>
                <div className="ai-connection-head">
                  {row.model
                    ? <label className="dictation-choice">
                        <input type="radio" className="dictation-radio" name="dictation-source" checked={chosen}
                          onChange={() => void save({ source: { kind: "local", model: row.id } })} />
                        <strong>{row.name}</strong>
                      </label>
                    : <strong>{row.name}</strong>}
                  {chosen && <span className="ai-badge">In use</span>}
                  {row.model && <span className="ai-badge is-local">On this computer</span>}
                </div>
                <p className="ai-connection-detail">{row.note} · {row.size}</p>
                {busy && downloading && (
                  <div className="dictation-progress">
                    <progress max={downloading.total || 1} value={downloading.received} aria-label={`Downloading ${row.name}`} />
                    <span role="status">{downloading.message}{downloading.total ? ` ${Math.floor(100 * downloading.received / downloading.total)}%` : ""}</span>
                  </div>
                )}
                {last?.id === row.id && !busy && (
                  <p role={last.ok ? "status" : "alert"} className={last.ok ? "ai-result" : "ai-result field-error"}>{last.message}</p>
                )}
                <div className="ai-connection-actions">
                  {busy
                    ? <button type="button" onClick={() => void act("/api/ai/dictation/install", { body: { cancel: true } })}>Cancel download</button>
                    : row.model
                      ? <button type="button" onClick={() => {
                          if (window.confirm(`Remove ${row.name} from this computer? You can download it again later.`)) {
                            void act(`/api/ai/dictation/local/${row.id.split("/").map(encodeURIComponent).join("/")}`, { method: "DELETE" });
                          }
                        }}>Remove</button>
                      : <button type="button" disabled={Boolean(downloading)} onClick={() => install(row.id)}>Download</button>}
                </div>
              </li>
            );
          })}
        </ul>
        <form className="dictation-add" onSubmit={(event) => install(custom.trim(), event)}>
          <label>Add another model from Hugging Face
            <input value={custom} spellCheck={false} placeholder="owner/name, such as distil-whisper/distil-small.en"
              onChange={(event) => setCustom(event.target.value)} />
          </label>
          <button type="submit" disabled={!custom.trim() || Boolean(downloading)}>Download</button>
          <p className="ai-key-state">
            Any Whisper or Moonshine model converted for transformers.js (with an onnx folder), such as those from onnx-community,
            including models fine-tuned for a language or for medical speech.
          </p>
        </form>
        {last && !rows.some(({ id }) => id === last.id) && (
          <p role={last.ok ? "status" : "alert"} className={last.ok ? "ai-result" : "ai-result field-error"}>{last.message}</p>
        )}
        {downloading && !rows.some(({ id }) => id === downloading.id) && (
          <div className="dictation-progress">
            <progress max={downloading.total || 1} value={downloading.received} aria-label={`Downloading ${downloading.id}`} />
            <span role="status">{downloading.id}: {downloading.message}</span>
            <button type="button" onClick={() => void act("/api/ai/dictation/install", { body: { cancel: true } })}>Cancel download</button>
          </div>
        )}
      </section>

      <section className="dictation-section" aria-labelledby="dictation-connections">
        <h3 id="dictation-connections">Through an AI connection</h3>
        <p className="ai-note">
          The recording is sent to the provider, which may charge for it. To use a speech server running on this computer, such
          as Speaches, LocalAI or whisper.cpp's server, add it as an OpenAI-compatible connection with its address
          (for example http://localhost:8000/v1).
        </p>
        {state && !state.connections.length && <p className="ai-empty">No connection can transcribe yet. OpenAI, Gemini and OpenAI-compatible connections can.</p>}
        <ul className="ai-connections" aria-label="Connections that transcribe">
          {state?.connections.map((connection) => {
            const chosen = source?.kind === "connection" && source.connectionId === connection.id ? source : null;
            const listed = models[connection.id];
            return (
              <li key={connection.id} aria-label={connection.name}>
                <div className="ai-connection-head">
                  <label className="dictation-choice">
                    <input type="radio" className="dictation-radio" name="dictation-source" checked={Boolean(chosen)} onChange={() => void chooseConnection(connection)} />
                    <strong>{connection.name}</strong>
                  </label>
                  {chosen && <span className="ai-badge">In use</span>}
                  {connection.local && <span className="ai-badge is-local">On this computer</span>}
                </div>
                <p className="ai-connection-detail">{providerLabels[connection.provider]} · {connection.host}</p>
                {chosen && settings && (
                  <label className="dictation-model" htmlFor={`dictation-model-${connection.id}`}>Model
                    {Array.isArray(listed) && listed.length
                      ? <select id={`dictation-model-${connection.id}`} value={chosen.model} onChange={(event) => void save({ source: { ...chosen, model: event.target.value } })}>
                          {!listed.some(({ id }) => id === chosen.model) && <option value={chosen.model}>{chosen.model}</option>}
                          {listed.map((model) => <option key={model.id} value={model.id}>{model.name}</option>)}
                        </select>
                      : <input id={`dictation-model-${connection.id}`} defaultValue={chosen.model} spellCheck={false}
                          onBlur={(event) => { const model = event.target.value.trim(); if (model && model !== chosen.model) void save({ source: { ...chosen, model } }); }} />}
                  </label>
                )}
                {typeof listed === "string" && <p className={listed.endsWith("…") ? "ai-result" : "ai-result field-error"}>{listed}</p>}
              </li>
            );
          })}
        </ul>
        <p className="dictation-more"><button type="button" className="link-button" onClick={onConnections}>AI connections…</button></p>
      </section>

      <section className="dictation-section">
        <label className="dictation-language">Language
          <select value={settings?.language ?? "document"} disabled={!settings}
            onChange={(event) => void save({ language: event.target.value })}>
            <option value="document">The document's language</option>
            <option value="auto">Detect it</option>
            {dictationLanguages.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
          </select>
        </label>
        <p className="ai-key-state">Telling the model the language makes it faster and more accurate. Models whose names end in .en, and Moonshine, understand English only.</p>
        <label className="dictation-choice dictation-live">
          <input type="checkbox" className="dictation-radio" checked={settings?.live ?? true} disabled={!settings}
            onChange={(event) => void save({ live: event.target.checked })} />
          Show the words as I speak
        </label>
        <p className="ai-key-state">With a model on this computer, SciDoc transcribes again every couple of seconds while you speak, which keeps the processor
          or graphics card busy; untick to transcribe once, when you stop. Models marked “live”, such as OpenAI's gpt-live-transcribe, always show the words as you speak.</p>
      </section>
    </dialog>
  );
}
