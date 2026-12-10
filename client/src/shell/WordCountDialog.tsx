import { type Editor, useEditorState } from "@tiptap/react";
import { useEffect, useRef } from "react";
import { countWords, wordCounts } from "../wordCount.ts";

const format = new Intl.NumberFormat();

/** Tools → Word count: the main text that journals limit, and the parts left out of it. */
export function WordCountDialog({ editor, abstract, onClose }: { editor: Editor; abstract: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  const counts = useEditorState({ editor, selector: ({ editor }) => wordCounts(editor.state.doc) });
  const abstractWords = countWords(abstract);
  const excluded: [string, number][] = [
    ["Abstract", abstractWords],
    ["Section headings", counts.headings],
    ["Tables", counts.tables],
    ["Footnotes", counts.footnotes],
    ["Equations and code", counts.equations],
    ["Appendix", counts.appendix],
  ];

  return (
    <dialog ref={dialog} className="small-dialog word-count-dialog" aria-labelledby="word-count-title" onClose={onClose}>
      <header className="dialog-header">
        <h2 id="word-count-title">Word count</h2>
        <button type="button" onClick={() => dialog.current?.close()}>Close</button>
      </header>
      <dl>
        <div className="word-count-headline"><dt>Main text</dt><dd>{format.format(counts.main)} words</dd></div>
        <div><dt>Characters without spaces</dt><dd>{format.format(counts.mainCharacters)}</dd></div>
      </dl>
      <p className="word-count-note">
        The main text is the body's paragraphs, lists and quotes. It leaves out the title, abstract, section headings, tables,
        figure and table captions, footnotes, equations and code, citations, the reference list, and the appendix.
      </p>
      <h3>Not in the main text</h3>
      <dl aria-label="Not in the main text">
        {excluded.map(([part, words]) => <div key={part}><dt>{part}</dt><dd>{format.format(words)}</dd></div>)}
      </dl>
      <dl>
        <div className="word-count-total"><dt>Everything, with the abstract</dt><dd>{format.format(counts.total + abstractWords)}</dd></div>
      </dl>
    </dialog>
  );
}
