import type { Editor } from "@tiptap/react";
import { useEffect, useRef, useState } from "react";

type SymbolEntry = [character: string, name: string];

const groups: [string, SymbolEntry[]][] = [
  ["Greek", [
    ["α", "alpha"], ["β", "beta"], ["γ", "gamma"], ["δ", "delta"], ["ε", "epsilon"], ["ζ", "zeta"], ["η", "eta"], ["θ", "theta"],
    ["ι", "iota"], ["κ", "kappa"], ["λ", "lambda"], ["μ", "mu"], ["ν", "nu"], ["ξ", "xi"], ["π", "pi"], ["ρ", "rho"],
    ["σ", "sigma"], ["τ", "tau"], ["υ", "upsilon"], ["φ", "phi"], ["χ", "chi"], ["ψ", "psi"], ["ω", "omega"],
    ["Γ", "capital gamma"], ["Δ", "capital delta"], ["Θ", "capital theta"], ["Λ", "capital lambda"], ["Ξ", "capital xi"],
    ["Π", "capital pi"], ["Σ", "capital sigma"], ["Φ", "capital phi"], ["Ψ", "capital psi"], ["Ω", "capital omega"],
  ]],
  ["Math", [
    ["±", "plus-minus"], ["∓", "minus-plus"], ["×", "multiplication times"], ["÷", "division"], ["−", "minus"], ["≈", "approximately equal"],
    ["≠", "not equal"], ["≤", "less than or equal"], ["≥", "greater than or equal"], ["≪", "much less than"], ["≫", "much greater than"],
    ["∝", "proportional to"], ["∞", "infinity"], ["√", "square root"], ["∑", "summation sum"], ["∏", "product"], ["∫", "integral"],
    ["∂", "partial derivative"], ["∇", "nabla gradient"], ["∈", "element of"], ["∉", "not element of"], ["⊂", "subset"],
    ["∪", "union"], ["∩", "intersection"], ["∀", "for all"], ["∃", "exists"], ["¬", "not"], ["∧", "and"], ["∨", "or"],
    ["′", "prime"], ["″", "double prime"], ["‰", "per mille"],
  ]],
  ["Arrows", [["→", "right arrow"], ["←", "left arrow"], ["↑", "up arrow"], ["↓", "down arrow"], ["↔", "left right arrow"],
    ["⇒", "implies double arrow"], ["⇔", "if and only if"], ["⇌", "equilibrium"]]],
  ["Units and typography", [
    ["°", "degree"], ["℃", "degree celsius"], ["Å", "angstrom"], ["µ", "micro"], ["Ω", "ohm"], ["²", "superscript two squared"],
    ["³", "superscript three cubed"], ["⁻¹", "superscript minus one inverse"], ["₂", "subscript two"], ["–", "en dash range"],
    ["—", "em dash"], ["…", "ellipsis"], ["§", "section"], ["¶", "pilcrow paragraph"], ["†", "dagger"], ["‡", "double dagger"],
    ["©", "copyright"], ["®", "registered"], ["™", "trademark"], [" ", "non-breaking space"], [" ", "thin space"],
  ]],
];

/** Insert → Special character: Greek letters, math operators, arrows, and units, searchable by name. */
export function SymbolsDialog({ editor, onClose }: { editor: Editor; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  useEffect(() => { dialog.current?.showModal(); }, []);
  const term = query.trim().toLowerCase();
  const visible = groups.map(([name, symbols]) => [name, term
    ? symbols.filter(([character, label]) => label.includes(term) || character === query.trim()) : symbols] as const)
    .filter(([, symbols]) => symbols.length);

  return (
    <dialog ref={dialog} className="small-dialog symbols-dialog" aria-labelledby="symbols-title"
      onClose={() => { onClose(); editor.commands.focus(); }}>
      <header className="dialog-header">
        <h2 id="symbols-title">Special characters</h2>
        <button type="button" onClick={() => dialog.current?.close()}>Close</button>
      </header>
      <label className="symbols-search">Search characters<input type="search" value={query} placeholder="alpha, degree, arrow…"
        onChange={(event) => setQuery(event.target.value)} /></label>
      {visible.length === 0 && <p>No matching characters.</p>}
      {visible.map(([name, symbols]) => (
        <section key={name}>
          <h3>{name}</h3>
          <div className="symbol-grid">
            {symbols.map(([character, label]) => (
              <button key={label} type="button" aria-label={`Insert ${label}`} title={label}
                onClick={() => { editor.chain().focus().insertContent(character).run(); dialog.current?.close(); }}>
                {character.trim() ? character : "␣"}
              </button>
            ))}
          </div>
        </section>
      ))}
    </dialog>
  );
}
