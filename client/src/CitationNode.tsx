import { autoUpdate, flip, FloatingFocusManager, FloatingPortal, offset, safePolygon, shift, useClick, useDismiss, useFloating, useFocus, useHover, useInteractions, useRole } from "@floating-ui/react";
import type { Node } from "@tiptap/pm/model";
import { type Editor, type NodeViewProps, NodeViewWrapper } from "@tiptap/react";
import { createContext, useContext, useState } from "react";
import DOMPurify from "dompurify";
import type { CitationItem, Reference } from "../../shared/manuscript.ts";
import { referenceInfo, webpageUrl } from "./references.ts";

export type CitationTarget = { getPos: () => number | undefined; node: Node };
export const CitationEdit = createContext<(target: CitationTarget) => void>(() => {});

export function changeCitation(editor: Editor, target: CitationTarget, items: CitationItem[]) {
  return editor.commands.command(({ tr }) => {
    const pos = target.getPos();
    if (pos === undefined || !editor.isEditable || !tr.doc.nodeAt(pos)?.eq(target.node)) return false;
    if (items.length) tr.setNodeMarkup(pos, undefined, { ...target.node.attrs, items });
    else tr.delete(pos, pos + target.node.nodeSize);
    return true;
  });
}

/** Opens the note on a reference, for those that have one. */
export const OpenNote = createContext<{ noted: ReadonlyMap<string, string>; open: (reference: Reference) => void } | null>(null);

/** How many citations cite each reference, by its ID. */
export function citationCounts(doc: Node) {
  const found: Record<string, number> = {};
  doc.descendants((node) => {
    if (node.type.name !== "citation") return;
    for (const { referenceId } of node.attrs.items as CitationItem[]) found[referenceId] = (found[referenceId] ?? 0) + 1;
  });
  return found;
}

/** How many citations in the manuscript cite a reference. */
export function citationCount(doc: Node, referenceId: string) {
  let count = 0;
  doc.descendants((node) => {
    if (node.type.name === "citation" && (node.attrs.items as CitationItem[]).some((item) => item.referenceId === referenceId)) count++;
  });
  return count;
}

/**
 * Takes a reference out of every citation in one step that undo reverses. A citation left with
 * no references is deleted.
 */
export function removeCitationsOf(editor: Editor, referenceId: string) {
  return editor.commands.command(({ tr }) => {
    const found: { pos: number; node: Node }[] = [];
    tr.doc.descendants((node, pos) => {
      if (node.type.name === "citation" && (node.attrs.items as CitationItem[]).some((item) => item.referenceId === referenceId)) found.push({ pos, node });
    });
    // From the end, so earlier positions stay valid.
    for (const { pos, node } of found.reverse()) {
      const items = (node.attrs.items as CitationItem[]).filter((item) => item.referenceId !== referenceId);
      if (items.length) tr.setNodeMarkup(pos, undefined, { ...node.attrs, items });
      else tr.delete(pos, pos + node.nodeSize);
    }
    return true;
  });
}

export function CitationNode({ node, decorations, getPos, editor }: NodeViewProps) {
  const edit = useContext(CitationEdit);
  const openNote = useContext(OpenNote);
  const [open, setOpen] = useState(false);
  const items: CitationItem[] = node.attrs.items;
  const preview = decorations.find(({ spec }) => spec.citationReferences)?.spec;
  const resolved: (Reference | undefined)[] = preview?.citationReferences ?? [];
  const missing = items.filter((_, index) => !resolved[index]).map(({ referenceId }) => referenceId);
  const html = preview?.citationHtml && DOMPurify.sanitize(preview.citationHtml, {
    ALLOWED_TAGS: ["i", "b", "em", "strong", "sub", "sup"],
    ALLOWED_ATTR: [],
  });
  const { refs, floatingStyles, context } = useFloating({
    open, onOpenChange: setOpen, strategy: "fixed", placement: "bottom-start",
    whileElementsMounted: autoUpdate, middleware: [offset(5), flip(), shift({ padding: 8 })],
  });
  const hover = useHover(context, { mouseOnly: true, move: false, handleClose: safePolygon({ requireIntent: false }) });
  const focus = useFocus(context);
  const click = useClick(context);
  const dismiss = useDismiss(context);
  const role = useRole(context, { role: "dialog" });
  const { getReferenceProps, getFloatingProps } = useInteractions([hover, focus, click, dismiss, role]);

  return (
    <NodeViewWrapper as="span" contentEditable={false} data-citation={JSON.stringify(items)}
      data-missing-citation={missing.length ? missing.join(" ") : undefined}>
      <button type="button" className="citation-trigger" ref={refs.setReference} {...getReferenceProps()}>
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: DOMPurify restricts citeproc output to inline formatting tags. */}
        {html && <span dangerouslySetInnerHTML={{ __html: html }} />}
        {html && missing.length > 0 && " "}
        {missing.length > 0 && `[Missing citation: ${missing.join(", ")}]`}
      </button>
      {open && <FloatingPortal>
        <FloatingFocusManager context={context} modal={false} initialFocus={-1} returnFocus={false}>
          <div ref={refs.setFloating} style={floatingStyles} {...getFloatingProps({ "aria-label": "Citation details", className: "citation-card" })}>
            <ol>
              {items.map(({ referenceId, locator, label: kind }, index) => {
                const reference = resolved[index];
                const info = reference && referenceInfo(reference);
                const website = reference && webpageUrl(reference);
                const publication = reference && [reference["container-title"] ?? reference.publisher, info?.year, reference.volume && `Vol. ${reference.volume}`, reference.issue && `No. ${reference.issue}`, reference.page && `pp. ${reference.page}`]
                  .filter((part) => typeof part === "string" && part).join(" · ");
                return <li key={referenceId}>
                  <strong>{info?.title ?? `Missing citation: ${referenceId}`}</strong>
                  {info?.authors && <div>{info.authors}</div>}
                  {publication && <div>{publication}</div>}
                  {typeof reference?.DOI === "string" && <div>DOI {reference.DOI}</div>}
                  {typeof reference?.PMID === "string" && <div>PMID {reference.PMID}</div>}
                  {website && <div><a href={website} target="_blank" rel="noreferrer">Open webpage</a></div>}
                  {locator && <div>Cited location: {kind ?? "page"} {locator}</div>}
                  {reference && openNote?.noted.has(reference.id) && <button type="button" className="link-button" onClick={() => {
                    setOpen(false);
                    openNote.open(reference);
                  }}>Open note</button>}
                </li>;
              })}
            </ol>
            <div className="citation-card-actions">
              <button type="button" disabled={!editor.isEditable} onClick={() => { setOpen(false); edit({ getPos, node }); }}>Edit citation</button>
              <button type="button" disabled={!editor.isEditable} onClick={() => { if (changeCitation(editor, { getPos, node }, [])) editor.commands.focus(); }}>Remove citation</button>
            </div>
          </div>
        </FloatingFocusManager>
      </FloatingPortal>}
    </NodeViewWrapper>
  );
}
