import { useEffect, useRef } from "react";
import { mod } from "./MenuBar.tsx";

/** Also listed on the website (site/build.ts). */
export const groups: [string, [string, string][]][] = [
  ["Document", [["Save", `${mod}S`], ["Print", `${mod}P`], ["Main menu", "F10"], ["Command palette", `${mod}Shift+P`], ["Focus mode", `${mod}Shift+F`], ["Word count", `${mod}Shift+C`], ["Reference notes", `${mod}Alt+R`],
    ["Keyboard shortcuts", `${mod}/`]]],
  ["Editing", [["Undo", `${mod}Z`], ["Redo", `${mod}Y or ${mod}Shift+Z`], ["Insert link", `${mod}K`], ["Insert citation", `${mod}Alt+C`], ["Clear formatting", `${mod}\\`],
    ["Find", `${mod}F`], ["Find and replace", `${mod}H`], ["Insert block", "/ at the start of a word"],
    ["Paste without formatting", `${mod}Shift+V`]]],
  ["Text", [["Bold", `${mod}B`], ["Italic", `${mod}I`], ["Underline", `${mod}U`], ["Strikethrough", `${mod}Shift+S`], ["Inline code", `${mod}E`],
    ["Superscript", `${mod}.`], ["Subscript", `${mod},`], ["Footnote", `${mod}Alt+F`], ["Inline math", "$x^2$"], ["Comment", `${mod}Alt+M`]]],
  ["AI", [["Chat with AI", `${mod}Alt+J`], ["Start or stop dictating to the chat", `${mod}Alt+V`]]],
  ["Paragraphs", [["Body text", `${mod}Alt+0`], ["Heading 1–3", `${mod}Alt+1–3`], ["Bullets", `${mod}Shift+8`],
    ["Numbered list", `${mod}Shift+7`], ["Quote", `${mod}Shift+B`], ["Indent or outdent list item", "Tab / Shift+Tab"]]],
  ["Markdown", [["Heading", "# , ## , ### "], ["Bullets", "- "], ["Numbered list", "1. "], ["Quote", "> "],
    ["Bold, italic, code", "**text**, *text*, `text`"]]],
];

export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return (
    <dialog ref={dialog} className="small-dialog shortcuts-dialog" aria-labelledby="shortcuts-title" onClose={onClose}>
      <header className="dialog-header">
        <h2 id="shortcuts-title">Keyboard shortcuts</h2>
        <button type="button" onClick={() => dialog.current?.close()}>Close</button>
      </header>
      {groups.map(([name, shortcuts]) => (
        <section key={name}>
          <h3>{name}</h3>
          <dl>{shortcuts.map(([action, keys]) => <div key={action}><dt>{action}</dt><dd><kbd>{keys}</kbd></dd></div>)}</dl>
        </section>
      ))}
    </dialog>
  );
}
