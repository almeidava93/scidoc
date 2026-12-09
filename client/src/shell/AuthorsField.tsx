import { autoUpdate, flip, FloatingPortal, offset, safePolygon, shift, useDismiss, useFloating, useFocus, useHover, useInteractions, useRole } from "@floating-ui/react";
import { type DragEvent, type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { affiliationMarks, type Author, authorSchema, numberAffiliations, orcidId, parseAuthors } from "../../../shared/manuscript.ts";
import { Icon } from "./Icon.tsx";

const serialize = (authors: Author[]) => JSON.stringify(authors);

/** Name with degrees, as on a title page: "Mira Chen, MD, PhD". */
export function authorLabel(author: Author) {
  return author.degrees ? `${author.name}, ${author.degrees}` : author.name;
}

function AuthorDialog({ author, index, count, knownAffiliations, onSave, onMove, onRemove, onClose }: {
  author: Author; index: number; count: number; knownAffiliations: string[];
  onSave: (author: Author) => void; onMove: (step: -1 | 1, author: Author) => void; onRemove: () => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const listId = useId();
  const [name, setName] = useState(author.name);
  const [degrees, setDegrees] = useState(author.degrees ?? "");
  const [email, setEmail] = useState(author.email ?? "");
  const [orcid, setOrcid] = useState(author.orcid ?? "");
  const [affiliations, setAffiliations] = useState(author.affiliations.length ? author.affiliations : [""]);
  const [corresponding, setCorresponding] = useState(Boolean(author.corresponding));
  const [error, setError] = useState("");

  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
    nameInput.current?.focus();
  }, []);

  /** The author as entered, or nothing (with an error shown) when a field is invalid. */
  function collect(): Author | undefined {
    // Accept ORCID iDs pasted as links, such as https://orcid.org/0000-0002-1825-0097.
    const orcidValue = orcid.trim().replace(/^https?:\/\/orcid\.org\//iu, "").toUpperCase();
    if (orcidValue && !orcidId.safeParse(orcidValue).success) { setError("Enter the ORCID iD as 0000-0000-0000-0000."); return undefined; }
    const candidate = {
      name: name.trim(),
      ...(degrees.trim() && { degrees: degrees.trim() }),
      ...(email.trim() && { email: email.trim() }),
      ...(orcidValue && { orcid: orcidValue }),
      affiliations: affiliations.map((affiliation) => affiliation.trim()).filter(Boolean),
      ...(corresponding && { corresponding: true }),
    };
    const parsed = authorSchema.safeParse(candidate);
    if (!parsed.success) {
      const field = parsed.error.issues[0]?.path[0];
      setError(field === "email" ? "Enter a valid email address." : field === "name" ? "Enter the author's name." : "Check the author's details.");
      return undefined;
    }
    return parsed.data;
  }

  function save() {
    const author = collect();
    if (!author) return;
    onSave(author);
    dialog.current?.close();
  }

  /** Moving keeps what was entered: the details are saved with the new position. */
  function move(step: -1 | 1) {
    const author = collect();
    if (author) onMove(step, author);
  }

  return (
    <dialog ref={dialog} className="small-dialog author-dialog" aria-labelledby={`${listId}-title`} onClose={onClose}>
      <form method="dialog" onSubmit={(event) => { event.preventDefault(); save(); }}>
        <header className="dialog-header">
          <h2 id={`${listId}-title`}>Author details</h2>
          <button type="button" onClick={() => dialog.current?.close()}>Cancel</button>
        </header>
        <div className="author-grid">
          <label>Name<input ref={nameInput} value={name} required maxLength={200} autoComplete="off" onChange={(event) => setName(event.target.value)} /></label>
          <label>Degrees or titles<input value={degrees} maxLength={100} placeholder="MD, PhD" onChange={(event) => setDegrees(event.target.value)} /></label>
          <label>Email<input type="email" value={email} maxLength={254} autoComplete="off" onChange={(event) => setEmail(event.target.value)} /></label>
          <label>ORCID iD<input value={orcid} placeholder="0000-0002-1825-0097" onChange={(event) => setOrcid(event.target.value)} /></label>
        </div>
        <fieldset className="author-affiliations">
          <legend>Affiliations</legend>
          {affiliations.map((affiliation, position) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: affiliations are edited in place and have no other identity.
            <div key={position} className="author-affiliation">
              <input aria-label={`Affiliation ${position + 1}`} value={affiliation} list={listId} maxLength={300}
                placeholder="Department, institution, city, country"
                onChange={(event) => setAffiliations((current) => current.map((value, at) => at === position ? event.target.value : value))} />
              <button type="button" className="affiliation-remove" aria-label={`Remove affiliation ${position + 1}`}
                onClick={() => setAffiliations((current) => current.length > 1 ? current.filter((_, at) => at !== position) : [""])}>
                <Icon name="close" size={12} />
              </button>
            </div>
          ))}
          <datalist id={listId}>{knownAffiliations.map((value) => <option key={value} value={value} />)}</datalist>
          <button type="button" className="add-affiliation" disabled={affiliations.length >= 10} onClick={() => setAffiliations((current) => [...current, ""])}>Add affiliation</button>
        </fieldset>
        <label className="author-corresponding">
          <input type="checkbox" checked={corresponding} onChange={(event) => setCorresponding(event.target.checked)} />
          Corresponding author
        </label>
        {error && <p role="alert" className="notice error">{error}</p>}
        <footer className="author-dialog-footer">
          <button type="button" disabled={index === 0} onClick={() => move(-1)}>Move earlier</button>
          <button type="button" disabled={index === count - 1} onClick={() => move(1)}>Move later</button>
          <button type="button" className="danger-button" onClick={() => { onRemove(); dialog.current?.close(); }}>Remove author</button>
          <span className="spacer" />
          <button type="submit" className="primary-button">Save</button>
        </footer>
      </form>
    </dialog>
  );
}

/** A chip that shows the author's details in a card on hover or focus, like a citation; click to edit. */
/** Drag and drop for one chip; the chip says which half of it a dragged author is over. */
type ChipDrag = {
  dragging: boolean;
  dropSide: "before" | "after" | null;
  onDragStart: (event: DragEvent<HTMLLIElement>) => void;
  onDragOver: (event: DragEvent<HTMLLIElement>, side: "before" | "after") => void;
  onDrop: (event: DragEvent<HTMLLIElement>, side: "before" | "after") => void;
  onDragEnd: () => void;
  /** Alt+← and Alt+→ move the author one place. */
  onMove: (step: -1 | 1) => void;
};

/** Which half of the chip the pointer is over: dropping there puts the author before or after it. */
const sideOf = (event: DragEvent<HTMLElement>) => {
  const box = event.currentTarget.getBoundingClientRect();
  return event.clientX < box.left + box.width / 2 ? "before" : "after";
};

function AuthorChip({ author, marks, numbers, disabled, open, setOpen, onEdit, onRemove, drag }: {
  author: Author; marks: string; numbers: Map<string, number>; disabled?: boolean;
  /** Whether this chip's card is the one open: moving to another author closes the previous card. */
  open: boolean; setOpen: (open: boolean) => void; onEdit: () => void; onRemove: () => void; drag: ChipDrag;
}) {
  const { refs, floatingStyles, context } = useFloating({
    open, onOpenChange: setOpen, strategy: "fixed", placement: "bottom-start",
    whileElementsMounted: autoUpdate, middleware: [offset(6), flip(), shift({ padding: 8 })],
  });
  const hover = useHover(context, { mouseOnly: true, move: false, delay: { open: 250 }, handleClose: safePolygon({ requireIntent: false }) });
  const { getReferenceProps, getFloatingProps } = useInteractions([
    hover, useFocus(context, { visibleOnly: true }), useDismiss(context), useRole(context, { role: "tooltip" }),
  ]);
  const edit = () => { setOpen(false); onEdit(); };
  const empty = !author.degrees && !author.email && !author.orcid && !author.affiliations.length;

  return (
    <li className={`author-chip${drag.dragging ? " is-dragging" : ""}${drag.dropSide ? ` drop-${drag.dropSide}` : ""}`}
      draggable={!disabled} title={disabled ? undefined : "Drag to reorder, or press Alt+← or Alt+→"}
      onDragStart={(event) => { setOpen(false); drag.onDragStart(event); }}
      onDragOver={(event) => drag.onDragOver(event, sideOf(event))}
      onDrop={(event) => drag.onDrop(event, sideOf(event))} onDragEnd={drag.onDragEnd}>
      <button type="button" ref={refs.setReference} className="author-name" disabled={disabled} aria-label={`Edit ${author.name}'s details`}
        aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
        {...getReferenceProps({ onClick: edit, onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
          if (!event.altKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
          event.preventDefault();
          drag.onMove(event.key === "ArrowLeft" ? -1 : 1);
        } })}>
        {authorLabel(author)}
        {(marks || author.corresponding) && <sup>{marks}{author.corresponding ? "*" : ""}</sup>}
      </button>
      <button type="button" aria-label={`Remove ${author.name}`} disabled={disabled} onClick={onRemove}>
        <Icon name="close" size={12} />
      </button>
      {open && <FloatingPortal>
        <div ref={refs.setFloating} style={floatingStyles} {...getFloatingProps({ className: "citation-card author-card", "aria-label": `${author.name}'s details` })}>
          <strong className="author-card-name">{authorLabel(author)}</strong>
          {author.corresponding && <span className="author-card-badge">Corresponding author</span>}
          {author.affiliations.length > 0 && <ol className="author-card-affiliations">
            {[...author.affiliations].sort((a, b) => (numbers.get(a) ?? 0) - (numbers.get(b) ?? 0)).map((affiliation) => (
              <li key={affiliation}><sup>{numbers.get(affiliation)}</sup> {affiliation}</li>
            ))}
          </ol>}
          {author.email && <div><a href={`mailto:${author.email}`}>{author.email}</a></div>}
          {author.orcid && <div>ORCID <a href={`https://orcid.org/${author.orcid}`} target="_blank" rel="noreferrer">{author.orcid}</a></div>}
          {empty && <p className="author-card-empty">No details yet. Add degrees, email, ORCID iD, and affiliations.</p>}
          <div className="citation-card-actions">
            <button type="button" disabled={disabled} onClick={edit}>Edit details</button>
          </div>
        </div>
      </FloatingPortal>}
    </li>
  );
}

/**
 * Authors as chips with their affiliation numbers. Click a chip to add degrees, email, ORCID, and
 * affiliations. The value is the authors as JSON text, as a live draft stores them.
 */
export function AuthorsField({ value, onChange, disabled }: { value: string; onChange: (value: string) => void; disabled?: boolean }) {
  const authors = parseAuthors(value);
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState<number | null>(null);
  const [card, setCard] = useState<number | null>(null);
  const [dragged, setDragged] = useState<number | null>(null);
  const [drop, setDrop] = useState<{ index: number; side: "before" | "after" } | null>(null);
  const chips = useRef<HTMLUListElement>(null);
  const numbers = numberAffiliations(authors);

  /** Moves an author so it ends up before the author now at `to` (or last when `to` is the count). */
  function move(from: number, to: number) {
    const target = to > from ? to - 1 : to;
    if (target === from) return from;
    const reordered = [...authors];
    const [author] = reordered.splice(from, 1);
    reordered.splice(target, 0, author);
    onChange(serialize(reordered));
    return target;
  }

  const dragType = "application/x-scidoc-author";
  const chipDrag = (index: number): ChipDrag => ({
    dragging: dragged === index,
    dropSide: drop?.index === index && dragged !== null && dragged !== index ? drop.side : null,
    onDragStart: (event) => {
      setDragged(index);
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData(dragType, String(index));
      event.dataTransfer.setData("text/plain", authors[index].name);
    },
    onDragOver: (event, side) => {
      if (dragged === null) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      if (drop?.index !== index || drop.side !== side) setDrop({ index, side });
    },
    onDrop: (event, side) => {
      if (dragged === null) return;
      event.preventDefault();
      move(dragged, side === "before" ? index : index + 1);
      setDragged(null);
      setDrop(null);
    },
    onDragEnd: () => { setDragged(null); setDrop(null); },
    onMove: (step) => {
      const target = index + step;
      if (target < 0 || target >= authors.length) return;
      move(index, step < 0 ? target : target + 1);
      // Keep the keyboard on the author that moved.
      requestAnimationFrame(() => chips.current?.querySelectorAll<HTMLElement>(".author-name")[target]?.focus());
    },
  });

  function commit(text = draft) {
    const added = text.split(/[\n;]/u).map((name) => name.trim()).filter(Boolean).map((name) => ({ name, affiliations: [] }));
    if (added.length) onChange(serialize([...authors, ...added]));
    setDraft("");
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter" || event.key === ";") {
      event.preventDefault();
      commit();
    } else if (event.key === "Backspace" && !draft && authors.length) {
      event.preventDefault();
      setDraft(authors.at(-1)?.name ?? "");
      onChange(serialize(authors.slice(0, -1)));
    }
  }

  const current = editing === null ? undefined : authors[editing];
  return (
    <fieldset className="authors-field">
      <legend className="field-label">Authors</legend>
      <ul ref={chips} className="author-chips" aria-label="Authors">
        {authors.map((author, index) => (
          <AuthorChip key={`${author.name}#${authors.slice(0, index).filter((other) => other.name === author.name).length}`}
            author={author} marks={affiliationMarks(author, numbers)} numbers={numbers} disabled={disabled}
            open={card === index} setOpen={(open) => setCard((current) => open ? index : current === index ? null : current)}
            onEdit={() => setEditing(index)} drag={chipDrag(index)}
            onRemove={() => onChange(serialize(authors.filter((_, position) => position !== index)))} />
        ))}
        <li className="author-input">
          <input aria-label="Add author" placeholder={authors.length ? "Add author" : "Add authors, press Enter after each"}
            value={draft} disabled={disabled} onKeyDown={onKeyDown} onBlur={() => commit()}
            onChange={(event) => setDraft(event.target.value)}
            onPaste={(event) => {
              const text = event.clipboardData.getData("text");
              if (/[\n;]/u.test(text)) { event.preventDefault(); commit(`${draft}${text}`); }
            }} />
        </li>
      </ul>
      {numbers.size > 0 && <ol className="affiliation-list" aria-label="Affiliations">
        {[...numbers.keys()].map((affiliation) => <li key={affiliation}>{affiliation}</li>)}
      </ol>}
      {current && editing !== null && <AuthorDialog key={editing} author={current} index={editing} count={authors.length}
        knownAffiliations={[...numbers.keys()]}
        onSave={(author) => onChange(serialize(authors.map((entry, position) => position === editing ? author : entry)))}
        onMove={(step, author) => {
          const target = editing + step;
          const reordered = [...authors];
          [reordered[editing], reordered[target]] = [reordered[target], author];
          onChange(serialize(reordered));
          setEditing(target);
        }}
        onRemove={() => onChange(serialize(authors.filter((_, position) => position !== editing)))}
        onClose={() => setEditing(null)} />}
    </fieldset>
  );
}
