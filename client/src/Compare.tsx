import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DiffRow, FieldDiff, ListDiff, Piece, SectionDiff } from "../../server/compare.ts";
import type { VersionComparison, VersionEntry } from "../../server/versions.ts";
import { Icon } from "./shell/Icon.tsx";

export const currentManuscript = "current";

type Layout = "split" | "unified";

const statusLabels: Record<SectionDiff["status"], string> = {
  unchanged: "Unchanged",
  added: "Added",
  removed: "Removed",
  moved: "Moved",
  edited: "Edited",
  "moved and edited": "Moved and edited",
};

function Pieces({ pieces }: { pieces: Piece[] }) {
  let offset = 0;
  return pieces.map((piece) => {
    const key = offset;
    offset += piece.text.length;
    return piece.change === "removed" ? <del key={key}>{piece.text}</del>
      : piece.change === "added" ? <ins key={key}>{piece.text}</ins>
      : <Fragment key={key}>{piece.text}</Fragment>;
  });
}

/** One side of a row: a +/− marker that does not rely on colour, then the text. */
function Cell({ side, kind, children, moved }: {
  side: "before" | "after"; kind: "same" | "added" | "removed" | "changed" | "empty"; children?: React.ReactNode; moved?: boolean;
}) {
  const marker = kind === "removed" || (kind === "changed" && side === "before") ? "−"
    : kind === "added" || (kind === "changed" && side === "after") ? "+" : "";
  const label = kind === "removed" ? "Removed" : kind === "added" ? "Added"
    : kind === "changed" ? side === "before" ? "Changed, before" : "Changed, after" : "";
  return (
    <div className={`diff-cell diff-${kind === "changed" ? side === "before" ? "removed" : "added" : kind}`}>
      <span className="diff-marker" aria-hidden="true">{marker}</span>
      <div className="diff-text">
        {label && <span className="visually-hidden">{label}{moved ? ", moved" : ""}: </span>}
        {moved && <span className="diff-badge" aria-hidden="true">Moved</span>}
        {children}
      </div>
    </div>
  );
}

function Row({ row, layout }: { row: DiffRow; layout: Layout }) {
  const heading = row.heading ? " diff-heading" : "";
  if (row.kind === "same") {
    return layout === "split"
      ? <div className={`diff-row${heading}`}><Cell side="before" kind="same">{row.text}</Cell><Cell side="after" kind="same">{row.text}</Cell></div>
      : <div className={`diff-row${heading}`}><Cell side="after" kind="same">{row.text}</Cell></div>;
  }
  if (row.kind === "changed") {
    const note = row.note && <p className="diff-note">{row.note}</p>;
    return (
      <div className={`diff-row diff-change${heading}`} data-change="" tabIndex={-1}>
        <Cell side="before" kind="changed"><Pieces pieces={row.before} /></Cell>
        <Cell side="after" kind="changed"><Pieces pieces={row.after} />{note}</Cell>
      </div>
    );
  }
  const cell = <Cell side={row.kind === "removed" ? "before" : "after"} kind={row.kind} moved={row.moved}>{row.text}</Cell>;
  const empty = <Cell side={row.kind === "removed" ? "after" : "before"} kind="empty" />;
  return (
    <div className={`diff-row diff-change${heading}`} data-change="" tabIndex={-1}>
      {layout === "unified" ? cell : row.kind === "removed" ? <>{cell}{empty}</> : <>{empty}{cell}</>}
    </div>
  );
}

/** Rows of a section, with runs of two or more unchanged paragraphs folded away until asked for. */
function SectionRows({ section, layout, collapse }: { section: SectionDiff; layout: Layout; collapse: boolean }) {
  const [opened, setOpened] = useState<Set<number>>(new Set());
  // The heading is in the section's title bar; only a changed heading needs a row.
  const rows = section.rows.filter((row) => !(row.heading && row.kind === "same"));
  const parts: React.ReactNode[] = [];
  for (let index = 0; index < rows.length;) {
    const start = index;
    if (rows[index].kind !== "same") {
      parts.push(<Row key={index} row={rows[index]} layout={layout} />);
      index++;
      continue;
    }
    while (index < rows.length && rows[index].kind === "same") index++;
    const length = index - start;
    if (!collapse || length < 2 || opened.has(start)) {
      for (let row = start; row < index; row++) parts.push(<Row key={row} row={rows[row]} layout={layout} />);
    } else {
      parts.push(
        <button key={start} type="button" className="diff-fold" onClick={() => setOpened(new Set(opened).add(start))}>
          <Icon name="chevronDown" size={14} /> Show {length} unchanged paragraphs
        </button>,
      );
    }
  }
  return parts;
}

function sectionName(section: SectionDiff) {
  const side = section.after ?? section.before;
  return [side?.number, side?.title].filter(Boolean).join(" ") || "Untitled section";
}

function FieldRows({ fields }: { fields: FieldDiff[] }) {
  return fields.map(({ field, before, after }) => (
    <div key={field} className="diff-field">
      <h4 className="diff-subtitle">{field}</h4>
      <div className="diff-row diff-change" data-change="" tabIndex={-1}>
        <Cell side="before" kind="changed"><Pieces pieces={before} /></Cell>
        <Cell side="after" kind="changed"><Pieces pieces={after} /></Cell>
      </div>
    </div>
  ));
}

function ListChanges({ list, noun }: { list: ListDiff; noun: string }) {
  return <>
    {list.added.length > 0 && <div className="diff-list diff-change" data-change="" tabIndex={-1}>
      <h4 className="diff-subtitle">{list.added.length} {noun}{list.added.length === 1 ? "" : "s"} added</h4>
      <ul className="diff-items">{list.added.map((label) => <li key={label} className="diff-item"><span className="diff-marker" aria-hidden="true">+</span><ins>{label}</ins></li>)}</ul>
    </div>}
    {list.removed.length > 0 && <div className="diff-list diff-change" data-change="" tabIndex={-1}>
      <h4 className="diff-subtitle">{list.removed.length} {noun}{list.removed.length === 1 ? "" : "s"} removed</h4>
      <ul className="diff-items">{list.removed.map((label) => <li key={label} className="diff-item"><span className="diff-marker" aria-hidden="true">−</span><del>{label}</del></li>)}</ul>
    </div>}
    {list.edited.map(({ label, fields }) => <div key={label} className="diff-edited">
      <h4 className="diff-subtitle">{label} · edited</h4>
      <FieldRows fields={fields} />
    </div>)}
  </>;
}

function listChanged(list: ListDiff) {
  return list.added.length + list.removed.length + list.edited.length > 0;
}

function versionLabel(entry: { name: string; date: string | null }) {
  return entry.date ? `${entry.name} · ${new Date(entry.date).toLocaleString()}` : entry.name;
}

/**
 * A full-screen comparison of two versions, like a code review: side by side or in one column, with changed
 * words marked, unchanged parts folded, an outline of what changed and keys to step from change to change.
 */
export function CompareView({ versions, initialBase, initialHead = currentManuscript, unsaved, onClose }: {
  versions: VersionEntry[]; initialBase: string; initialHead?: string; unsaved: boolean; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLElement>(null);
  const [base, setBase] = useState(initialBase);
  const [head, setHead] = useState(initialHead);
  const [layout, setLayout] = useState<Layout>(() => window.innerWidth < 900 ? "unified" : "split");
  const [comparison, setComparison] = useState<VersionComparison>();
  const [error, setError] = useState("");
  const [showUnchanged, setShowUnchanged] = useState(false);
  const [current, setCurrent] = useState(-1);
  const [changeCount, setChangeCount] = useState(0);

  useEffect(() => { dialog.current?.showModal(); }, []);

  useEffect(() => {
    setError("");
    setComparison(undefined);
    if (base === head) return;
    const controller = new AbortController();
    fetch(`/api/versions?${new URLSearchParams({ base, head })}`, { signal: controller.signal })
      .then(async (response) => {
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload.error ?? "Could not compare the versions.");
        setComparison(payload);
        setCurrent(-1);
      })
      .catch((error: Error) => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [base, head]);

  const changes = useCallback(() => [...body.current?.querySelectorAll<HTMLElement>("[data-change]") ?? []], []);
  useLayoutEffect(() => { setChangeCount(changes().length); });

  const go = useCallback((step: number) => {
    const list = changes();
    if (!list.length) return;
    const next = current < 0 ? step > 0 ? 0 : list.length - 1 : Math.min(list.length - 1, Math.max(0, current + step));
    for (const element of list) element.classList.remove("diff-current");
    list[next].classList.add("diff-current");
    list[next].scrollIntoView({ block: "center", behavior: "smooth" });
    list[next].focus({ preventScroll: true });
    setCurrent(next);
  }, [changes, current]);

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === "Escape") {
      event.stopPropagation();
      return;
    }
    if ((event.target as HTMLElement).closest("select, input")) return;
    const next = event.key === "n" || event.key === "j" || (event.altKey && event.key === "ArrowDown");
    const previous = event.key === "p" || event.key === "k" || (event.altKey && event.key === "ArrowUp");
    if ((next || previous) && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      go(next ? 1 : -1);
    }
  }

  function jump(id: string) {
    document.getElementById(id)?.scrollIntoView({ block: "start", behavior: "smooth" });
  }

  const options = [
    { id: currentManuscript, label: "Current manuscript (saved)" },
    ...versions.map((version) => ({ id: version.id, label: versionLabel(version) })),
  ];
  const sections = comparison?.sections ?? [];
  const changed = sections.filter((section) => section.status !== "unchanged");
  const metadataChanged = comparison && (comparison.metadata.fields.length > 0 || listChanged(comparison.metadata.authors));
  const referencesChanged = comparison && listChanged(comparison.references);
  const nothing = comparison && !changed.length && !metadataChanged && !referencesChanged && !comparison.citationStyle;

  // Consecutive unchanged sections fold into one line unless the reader asks to see them.
  const blocks: React.ReactNode[] = [];
  for (let index = 0; index < sections.length;) {
    const section = sections[index];
    if (section.status === "unchanged" && !showUnchanged) {
      const start = index;
      while (index < sections.length && sections[index].status === "unchanged") index++;
      const count = index - start;
      blocks.push(<button key={`fold-${start}`} type="button" className="diff-fold diff-section-fold" onClick={() => setShowUnchanged(true)}>
        <Icon name="chevronDown" size={14} /> {count} unchanged section{count === 1 ? "" : "s"}: {sections.slice(start, index).map(sectionName).join(", ")}
      </button>);
      continue;
    }
    const moved = section.before && section.after && section.before.number !== section.after.number;
    blocks.push(
      <section key={section.key} id={`compare-section-${index}`} className={`diff-section diff-status-${section.status.replaceAll(" ", "-")}`}
        aria-label={`${sectionName(section)}, ${statusLabels[section.status].toLowerCase()}`}>
        <header className="diff-section-header" {...(section.status === "added" || section.status === "removed" || section.status === "moved" ? { "data-change": "", tabIndex: -1 } : {})}>
          <h3 className="diff-section-title">{sectionName(section)}</h3>
          <span className="diff-status">{statusLabels[section.status]}</span>
          {moved && <span className="diff-moved">Was section {section.before?.number || "(unnumbered)"}, now {section.after?.number || "(unnumbered)"}</span>}
        </header>
        <SectionRows section={section} layout={layout} collapse={section.status !== "unchanged"} />
      </section>,
    );
    index++;
  }

  return (
    <dialog ref={dialog} className="compare-view" aria-labelledby="compare-title" onClose={onClose} onKeyDown={onKeyDown}>
      <header className="compare-header">
        <h2 id="compare-title" className="compare-title">Compare versions</h2>
        <div className="compare-pick">
          <label className="compare-pick-label">From<select className="compare-pick-select" value={base} onChange={(event) => setBase(event.target.value)}>
            {options.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </select></label>
          <button type="button" className="icon-button" aria-label="Swap the two versions" title="Swap the two versions"
            onClick={() => { setBase(head); setHead(base); }}><Icon name="swap" /></button>
          <label className="compare-pick-label">To<select className="compare-pick-select" value={head} onChange={(event) => setHead(event.target.value)}>
            {options.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </select></label>
        </div>
        <fieldset className="segmented">
          <legend className="visually-hidden">Layout</legend>
          <button type="button" aria-pressed={layout === "split"} onClick={() => setLayout("split")}>Side by side</button>
          <button type="button" aria-pressed={layout === "unified"} onClick={() => setLayout("unified")}>One column</button>
        </fieldset>
        <div className="compare-nav">
          <button type="button" className="icon-button" aria-label="Previous change" title="Previous change (P)"
            disabled={!changeCount} onClick={() => go(-1)}><Icon name="chevronUp" /></button>
          <span aria-live="polite">{changeCount ? current < 0 ? `${changeCount} change${changeCount === 1 ? "" : "s"}` : `Change ${current + 1} of ${changeCount}` : ""}</span>
          <button type="button" className="icon-button" aria-label="Next change" title="Next change (N)"
            disabled={!changeCount} onClick={() => go(1)}><Icon name="chevronDown" /></button>
        </div>
        <button type="button" className="icon-button" aria-label="Close comparison" title="Close" onClick={() => dialog.current?.close()}>
          <Icon name="close" />
        </button>
      </header>
      {unsaved && (base === currentManuscript || head === currentManuscript)
        && <p className="compare-notice">The current manuscript has unsaved edits. This compares the last saved copy.</p>}
      <div className="compare-main">
        {comparison && !nothing && <nav className="compare-outline" aria-label="Changes">
          <h3 className="compare-outline-title">What changed</h3>
          <ul className="compare-outline-list">
            {metadataChanged && <li><button type="button" className="compare-outline-link" onClick={() => jump("compare-metadata")}>Title, authors and abstract</button></li>}
            {sections.map((section, index) => section.status !== "unchanged" && <li key={section.key} style={{ paddingLeft: `${Math.max(0, section.level - 1) * 0.75}rem` }}>
              <button type="button" className="compare-outline-link" onClick={() => jump(`compare-section-${index}`)}>
                <span>{sectionName(section)}</span>
                <span className={`diff-status diff-status-${section.status.replaceAll(" ", "-")}`}>{statusLabels[section.status]}</span>
              </button>
            </li>)}
            {referencesChanged && <li><button type="button" className="compare-outline-link" onClick={() => jump("compare-references")}>Reference library</button></li>}
            {comparison.citationStyle && <li><button type="button" className="compare-outline-link" onClick={() => jump("compare-style")}>Citation style</button></li>}
          </ul>
          <label className="compare-unchanged"><input type="checkbox" checked={showUnchanged} onChange={(event) => setShowUnchanged(event.target.checked)} /> Show unchanged sections</label>
          <p className="compare-keys">Press N and P to step through the changes.</p>
        </nav>}
        <section ref={body} className={`compare-body compare-${layout}`} aria-label="Version comparison">
          {base === head && <p className="compare-empty">Pick two different versions to compare.</p>}
          {error && <p role="alert" className="workspace-error">{error}</p>}
          {base !== head && !comparison && !error && <p aria-live="polite">Comparing…</p>}
          {comparison && <>
            {layout === "split" && <div className="diff-columns" aria-hidden="true">
              <span>{versionLabel(comparison.base)}</span><span>{versionLabel(comparison.head)}</span>
            </div>}
            {nothing && <p className="compare-empty">These two versions are the same.</p>}
            {metadataChanged && <section id="compare-metadata" className="diff-section" aria-label="Title, authors and abstract">
              <header className="diff-section-header"><h3 className="diff-section-title">Title, authors and abstract</h3></header>
              <FieldRows fields={comparison.metadata.fields} />
              <ListChanges list={comparison.metadata.authors} noun="author" />
            </section>}
            {blocks}
            {referencesChanged && <section id="compare-references" className="diff-section" aria-label="Reference library">
              <header className="diff-section-header"><h3 className="diff-section-title">Reference library</h3></header>
              <ListChanges list={comparison.references} noun="reference" />
            </section>}
            {comparison.citationStyle && <section id="compare-style" className="diff-section" aria-label="Citation style">
              <header className="diff-section-header"><h3 className="diff-section-title">Citation style</h3></header>
              <div className="diff-row diff-change" data-change="" tabIndex={-1}>
                <Cell side="before" kind="changed"><del>{comparison.citationStyle.before}</del></Cell>
                <Cell side="after" kind="changed"><ins>{comparison.citationStyle.after}</ins></Cell>
              </div>
            </section>}
          </>}
        </section>
      </div>
    </dialog>
  );
}
