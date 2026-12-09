import type { Editor } from "@tiptap/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { type AIConnectionSummary, AICheckError, defaultAIConnection, formatCost, planAICheck } from "./aiCheck.ts";

/**
 * Tools → Check manuscript with AI…: before sending the whole manuscript, says where it goes, how much
 * text that is, and roughly what it will use and cost, then asks to continue.
 */

type Connection = AIConnectionSummary & { inputPrice?: number | null; outputPrice?: number | null };
type Price = { input: number; output: number };
const number = new Intl.NumberFormat();

export function AICheckDialog({ editor, onStart, onNeedsConnection, onClose }: {
  editor: Editor;
  onStart: (level: "grammar" | "clarity") => void;
  onNeedsConnection: () => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const plan = useMemo(() => planAICheck(editor, "manuscript"), [editor]);
  const [connection, setConnection] = useState<Connection | null>(null);
  const [price, setPrice] = useState<Price | null | undefined>(undefined);
  const [level, setLevel] = useState<"grammar" | "clarity">("grammar");
  const [error, setError] = useState("");
  const needsConnection = useRef(onNeedsConnection);

  useEffect(() => { dialog.current?.showModal(); }, []);
  useEffect(() => {
    defaultAIConnection().then(async (found: Connection) => {
      setConnection(found);
      if (found.inputPrice != null && found.outputPrice != null) return setPrice({ input: found.inputPrice, output: found.outputPrice });
      if (found.local && found.provider === "ollama") return setPrice({ input: 0, output: 0 });
      const response = await fetch(`/api/ai/prices?${new URLSearchParams({ provider: found.provider, model: found.model })}`);
      const listed = response.ok ? (await response.json()).price as Price | null : null;
      setPrice(listed ?? (found.local ? { input: 0, output: 0 } : null));
    }).catch((failure: Error) => {
      if (failure instanceof AICheckError && failure.needsConnection) {
        dialog.current?.close();
        needsConnection.current();
      } else setError(failure.message);
    });
  }, []);

  const outputTokens = plan.outputTokens[level];
  const cost = price ? (plan.inputTokens * price.input + outputTokens * price.output) / 1_000_000 : null;

  return (
    <dialog ref={dialog} className="small-dialog ai-check-dialog" aria-labelledby="ai-check-title" onClose={onClose}>
      <header className="dialog-header">
        <h2 id="ai-check-title">Check manuscript with AI</h2>
        <button type="button" onClick={() => dialog.current?.close()}>Close</button>
      </header>
      {error && <p role="alert" className="field-error">{error}</p>}
      {!plan.batches.length && <p className="ai-note">The manuscript has no text to check yet.</p>}
      {plan.batches.length > 0 && (
        <form method="dialog" onSubmit={(event) => { event.preventDefault(); dialog.current?.close(); onStart(level); }}>
          <dl className="ai-check-facts">
            <div><dt>Sent to</dt><dd>{connection ? `${connection.name}, ${connection.model}, ${connection.local ? "on this computer" : `at ${connection.host}`}` : "…"}</dd></div>
            <div><dt>Text</dt><dd>{number.format(plan.words)} words in {number.format(plan.segments.length)} paragraphs, sent in {plan.batches.length === 1 ? "one part" : `${plan.batches.length} parts, two at a time`}</dd></div>
            <div><dt>Estimate</dt><dd>
              About {number.format(plan.inputTokens + outputTokens)} tokens
              {price === undefined ? "" : price === null ? "; cost unknown, since the model has no price"
                : cost === 0 ? ", free" : `, about ${formatCost(cost ?? 0)}`}
            </dd></div>
          </dl>
          <fieldset className="ai-check-level">
            <legend>Check for</legend>
            <label><input type="radio" name="level" checked={level === "grammar"} onChange={() => setLevel("grammar")} /> Grammar, spelling and punctuation</label>
            <label><input type="radio" name="level" checked={level === "clarity"} onChange={() => setLevel("clarity")} /> Also clarity: clearer wording for awkward sentences</label>
          </fieldset>
          <p className="ai-note">
            Only the body text is sent, with citations, maths and cross-references as placeholders. The title, abstract, references and comments
            are not. The estimate is rough: answers vary in length. Suggestions appear in View → AI suggestions as each part returns.
          </p>
          <div className="dialog-actions">
            <button type="button" onClick={() => dialog.current?.close()}>Cancel</button>
            <button type="submit" className="primary-button" disabled={!connection}>Check {plan.batches.length} part{plan.batches.length === 1 ? "" : "s"}</button>
          </div>
        </form>
      )}
    </dialog>
  );
}
