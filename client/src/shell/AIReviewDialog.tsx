import { storage } from "../storage.ts";
import type { Editor } from "@tiptap/react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { CommentAction } from "../../../shared/comments.ts";
import { type AIConnectionSummary, AICheckError, connectionPrice, describeUsage, formatCost, type ModelPrice } from "./aiCheck.ts";
import { type AIReviewScope, planAIReview, runAIReview } from "./aiReview.ts";
import { currentSection } from "./StatusBar.tsx";

/**
 * AI → Review with AI…: the user asks for a review in their own words; the model answers with
 * comments on the passages they are about. Says where the text goes and roughly what it costs first.
 */

const examples = [
  "Critique the methods for rigour and reproducibility.",
  "Does the discussion follow from the results?",
  "Are the claims supported by the evidence and citations?",
  "Is the argument clear and well structured?",
  "What are peer reviewers likely to question?",
];
const lastRequestKey = "scidoc-ai-review-request";
const number = new Intl.NumberFormat();

export type AIReviewResult = { count: number; message: string; firstThread: string | null };

export function AIReviewDialog({ editor, language, abstract, act, onDone, onNeedsConnection, onClose }: {
  editor: Editor;
  language: string;
  abstract: string;
  act: (action: CommentAction) => Promise<boolean>;
  onDone: (result: AIReviewResult) => void;
  onNeedsConnection: () => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef<HTMLTextAreaElement>(null);
  const hasSelection = !editor.state.selection.empty;
  const section = currentSection(editor);
  const [scope, setScope] = useState<AIReviewScope>(hasSelection ? "selection" : section ? "section" : "manuscript");
  const [instruction, setInstruction] = useState(() => storage.getItem(lastRequestKey) ?? "");
  const [connections, setConnections] = useState<AIConnectionSummary[] | null>(null);
  const [connectionId, setConnectionId] = useState("");
  const [price, setPrice] = useState<ModelPrice | null | undefined>(undefined);
  const [error, setError] = useState("");
  const [running, setRunning] = useState<AbortController | null>(null);
  const plan = useMemo(() => planAIReview(editor, scope, abstract), [editor, scope, abstract]);
  const connection = connections?.find(({ id }) => id === connectionId) ?? null;
  const callbacks = useRef({ onNeedsConnection, onDone });
  callbacks.current = { onNeedsConnection, onDone };

  useEffect(() => {
    dialog.current?.showModal();
    request.current?.focus();
    fetch("/api/ai/connections").then((response) => response.json()).then(({ defaultId, connections: listed }: {
      defaultId: string | null; connections: AIConnectionSummary[];
    }) => {
      if (!listed.length) {
        dialog.current?.close();
        callbacks.current.onNeedsConnection();
        return;
      }
      setConnections(listed);
      setConnectionId(listed.some(({ id }) => id === defaultId) ? defaultId ?? "" : listed[0].id);
    }).catch(() => setError("Could not load the AI connections."));
  }, []);

  useEffect(() => {
    if (!connection) return;
    let current = true;
    setPrice(undefined);
    connectionPrice(connection).then((found) => { if (current) setPrice(found); }).catch(() => { if (current) setPrice(null); });
    return () => { current = false; };
  }, [connection]);

  const cost = price ? (plan.inputTokens * price.input + plan.outputTokens * price.output) / 1_000_000 : null;
  const where = connection ? connection.local ? "on this computer" : `at ${connection.host}` : "";

  async function review() {
    if (!connection || !instruction.trim() || running) return;
    storage.setItem(lastRequestKey, instruction.trim());
    const controller = new AbortController();
    setRunning(controller);
    setError("");
    try {
      const result = await runAIReview(editor, { scope, instruction: instruction.trim(), language, abstract, connection, signal: controller.signal, act });
      const who = `${result.connection.name} (${result.connection.model}) ${where}`;
      callbacks.current.onDone({ count: result.count, firstThread: result.first, message: `${result.count
        ? `${who} left ${result.count} comment${result.count === 1 ? "" : "s"} on ${result.what}.`
        : `${who} had no comments on ${result.what}.`} ${describeUsage(result.usage)}` });
      dialog.current?.close();
    } catch (failure) {
      if (controller.signal.aborted) setError("Review stopped.");
      else {
        setError(failure instanceof Error ? failure.message : "The AI review failed.");
        if (failure instanceof AICheckError && failure.needsConnection) {
          dialog.current?.close();
          callbacks.current.onNeedsConnection();
        }
      }
    } finally {
      setRunning(null);
    }
  }

  return (
    <dialog ref={dialog} className="small-dialog ai-check-dialog ai-review-dialog" aria-labelledby="ai-review-title"
      onClose={() => { running?.abort(); onClose(); }}>
      <header className="dialog-header">
        <h2 id="ai-review-title">Review with AI</h2>
        <button type="button" onClick={() => dialog.current?.close()}>Close</button>
      </header>
      <form onSubmit={(event) => { event.preventDefault(); void review(); }}>
        <label className="ai-review-request">What should the review look at?
          <textarea ref={request} value={instruction} rows={3} maxLength={2000} disabled={Boolean(running)}
            placeholder="For example: critique the methods for rigour and reproducibility."
            onChange={(event) => setInstruction(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void review(); } }} />
        </label>
        <ul className="ai-review-examples" aria-label="Example requests">
          {examples.map((example) => <li key={example}>
            <button type="button" className="ai-review-example" disabled={Boolean(running)} onClick={() => { setInstruction(example); request.current?.focus(); }}>{example}</button>
          </li>)}
        </ul>
        <fieldset className="ai-check-level" disabled={Boolean(running)}>
          <legend>Review</legend>
          <label><input type="radio" name="scope" checked={scope === "selection"} disabled={!hasSelection} onChange={() => setScope("selection")} /> The selection</label>
          <label><input type="radio" name="scope" checked={scope === "section"} disabled={!section} onChange={() => setScope("section")} />
            {section ? ` This section: ${section.number ? `${section.number} ` : ""}${section.title}` : " This section"}</label>
          <label><input type="radio" name="scope" checked={scope === "manuscript"} onChange={() => setScope("manuscript")} /> The whole manuscript</label>
        </fieldset>
        <dl className="ai-check-facts">
          <div><dt>Sent to</dt><dd>
            {connections && connections.length > 1
              ? <select aria-label="AI connection" value={connectionId} disabled={Boolean(running)} onChange={(event) => setConnectionId(event.target.value)}>
                {connections.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}, {entry.model}</option>)}
              </select>
              : connection ? `${connection.name}, ${connection.model}` : "…"}
            {connection && <span className="ai-review-host"> {where}</span>}
          </dd></div>
          <div><dt>Text</dt><dd>{plan.paragraphs.length
            ? `${number.format(plan.words)} words in ${number.format(plan.paragraphs.length)} paragraph${plan.paragraphs.length === 1 ? "" : "s"}`
            : `No text to review in ${plan.what}`}</dd></div>
          <div><dt>Estimate</dt><dd>
            About {number.format(plan.inputTokens + plan.outputTokens)} tokens
            {price === undefined ? "" : price === null ? "; cost unknown, since the model has no price"
              : cost === 0 ? ", free" : `, about ${formatCost(cost ?? 0)}`}
          </dd></div>
        </dl>
        <p className="ai-note">
          Citations and cross-references are sent as they read, such as (Silva, 2021) or Figure 2.
          {scope === "manuscript" ? "" : " The headings and abstract are sent too, for context."} References, comments and author details are not.
          The model answers with comments on the passages it means; it never changes the text.
        </p>
        {error && <p role="alert" className="field-error">{error}</p>}
        {running && <p role="status" className="ai-review-running">
          Reviewing {plan.what} with {connection?.name} ({connection?.model}) {where}…
        </p>}
        <div className="dialog-actions">
          {running
            ? <button type="button" onClick={() => running.abort()}>Stop</button>
            : <button type="button" onClick={() => dialog.current?.close()}>Cancel</button>}
          <button type="submit" className="primary-button" disabled={!connection || !instruction.trim() || !plan.paragraphs.length || Boolean(running)}>
            Review
          </button>
        </div>
      </form>
    </dialog>
  );
}
