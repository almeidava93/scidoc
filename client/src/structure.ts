import { tableLabelSpec } from "./shell/tableView.ts";
import { Extension, type Editor } from "@tiptap/core";
import type { Node as DocumentNode } from "@tiptap/pm/model";
import { NodeSelection, Plugin, PluginKey, Selection, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

import { collectTargets, targetAnchor, targetHref, type Target } from "../../shared/structure.ts";

const slots = new WeakMap<EditorView, HTMLElement>();

/**
 * Where the bibliography shows when the manuscript has an appendix: just before it, as in the exports.
 * Each editor view has its own, since one element can only sit in one place.
 */
export function bibliographySlot(view: EditorView) {
  let slot = slots.get(view);
  if (!slot) {
    slot = globalThis.document.createElement("div");
    slot.className = "bibliography-slot";
    slot.contentEditable = "false";
    slots.set(view, slot);
  }
  return slot;
}

function crossReferenceLabel(node: DocumentNode, pos: number, target: Target | undefined) {
  return Decoration.node(pos, pos + node.nodeSize, {}, {
    label: target?.label ?? `Missing reference (${node.attrs.targetId})`,
    href: target && targetHref(target.id),
  });
}

function structure(doc: DocumentNode) {
  const targets = collectTargets(doc);
  const decorations: Decoration[] = [];
  const appendix = appendixPosition(doc);
  if (appendix >= 0) {
    decorations.push(Decoration.widget(appendix, bibliographySlot,
      { key: "bibliography", side: -1, ignoreSelection: true, stopEvent: () => true }));
  }
  for (const target of targets.values()) {
    const node = doc.nodeAt(target.pos);
    if (!node) continue;
    // A table draws its own number and caption line, from the label passed here.
    decorations.push(Decoration.node(target.pos, target.pos + node.nodeSize, { id: targetAnchor(target.id) },
      target.kind === "table" ? { [tableLabelSpec]: target.label } : undefined));
    if (target.kind === "table") continue;
    const section = target.kind === "heading";
    const text = section ? target.number : target.label;
    decorations.push(Decoration.widget(target.pos + (section ? 1 : 0), () => {
      const label = globalThis.document.createElement(section ? "span" : "div");
      label.className = section ? "section-number" : "target-number";
      label.textContent = section ? `${text} ` : text;
      return label;
    }, { key: `${target.id}:${text}`, side: -1, ignoreSelection: true }));
  }
  doc.descendants((node, pos) => {
    if (node.type.name !== "crossReference") return;
    decorations.push(crossReferenceLabel(node, pos, targets.get(node.attrs.targetId)));
  });
  return { targets: [...targets.values()], decorations: DecorationSet.create(doc, decorations) };
}

const structureKey = new PluginKey<ReturnType<typeof structure>>("manuscriptStructure");

export const ManuscriptStructure = Extension.create({
  name: "manuscriptStructure",
  addProseMirrorPlugins() {
    return [new Plugin({
      key: structureKey,
      state: {
        init: (_, state) => structure(state.doc),
        apply: (transaction, previous) => transaction.docChanged ? structure(transaction.doc) : previous,
      },
      props: {
        decorations: (state) => structureKey.getState(state)?.decorations,
      },
    })];
  },
});

type NoteState = { targets: Target[]; decorations: DecorationSet };

function noteReferences(doc: DocumentNode, targets: Target[]): NoteState {
  const byId = new Map(targets.map((target) => [target.id, target]));
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "crossReference") decorations.push(crossReferenceLabel(node, pos, byId.get(node.attrs.targetId)));
  });
  return { targets, decorations: DecorationSet.create(doc, decorations) };
}

/**
 * A reference note's cross-references point at the manuscript, whose targets setNoteTargets gives it. The note's own
 * headings, figures, tables and equations have no numbers, so its tables can't be mistaken for the manuscript's.
 */
export const NoteStructure = Extension.create({
  name: "noteStructure",
  addProseMirrorPlugins() {
    // The manuscript's key, so getTargets answers with what the note can refer to.
    return [new Plugin<NoteState>({
      key: structureKey,
      state: {
        init: (_, state) => noteReferences(state.doc, []),
        apply(transaction, previous) {
          const targets: Target[] | undefined = transaction.getMeta(structureKey);
          return targets || transaction.docChanged ? noteReferences(transaction.doc, targets ?? previous.targets) : previous;
        },
      },
      props: { decorations: (state) => structureKey.getState(state)?.decorations },
    })];
  },
});

export function setNoteTargets(editor: Editor, targets: Target[]) {
  editor.view.dispatch(editor.state.tr.setMeta(structureKey, targets).setMeta("addToHistory", false));
}

export function getTargets(editor: Editor) {
  return structureKey.getState(editor.state)?.targets ?? [];
}

type Direction = -1 | 1;

/** Where the appendix starts, or -1 without one. It can only sit at the top level. */
export function appendixPosition(doc: DocumentNode) {
  let position = -1;
  doc.forEach((node, offset) => { if (node.type.name === "appendix") position = offset; });
  return position;
}

/**
 * Starts the appendix after the block holding the cursor, with an empty first appendix heading to type in.
 * A manuscript has one appendix, so with one already there this selects it instead.
 */
export function insertAppendix(editor: Editor) {
  const { doc, schema, selection } = editor.state;
  const existing = appendixPosition(doc);
  if (existing >= 0) {
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(doc, existing)).scrollIntoView());
    editor.view.focus();
    return;
  }
  const position = selection.$from.depth === 0 ? selection.from : selection.$from.after(1);
  const tr = editor.state.tr.insert(position, [schema.nodes.appendix.create(), schema.nodes.heading.create({ level: 1 })]);
  tr.setSelection(TextSelection.near(tr.doc.resolve(position + 2))).scrollIntoView();
  editor.view.dispatch(tr);
  editor.view.focus();
}

function sibling(headings: Target[], index: number, direction: Direction) {
  const level = headings[index].level;
  for (let candidate = index + direction; headings[candidate]; candidate += direction) {
    // Sections move within the body or within the appendix, not across the start of the appendix.
    if (headings[candidate].appendix !== headings[index].appendix) return -1;
    const candidateLevel = headings[candidate].level;
    if (candidateLevel < level) return -1;
    if (candidateLevel === level) return candidate;
  }
  return -1;
}

export function sectionMoves(doc: DocumentNode, targets: Target[]) {
  const headings = targets.filter(({ kind, pos }) => kind === "heading" && doc.resolve(pos).depth === 0);
  return new Map(headings.map((heading, index) => [heading.id, {
    up: sibling(headings, index, -1) !== -1,
    down: sibling(headings, index, 1) !== -1,
  }]));
}

export function moveSection(editor: Editor, id: string, direction: Direction) {
  const { doc, tr } = editor.state;
  const headings = getTargets(editor).filter(({ kind, pos }) => kind === "heading" && doc.resolve(pos).depth === 0);
  const index = headings.findIndex((heading) => heading.id === id);
  if (index === -1) return;
  const neighbor = sibling(headings, index, direction);
  if (neighbor === -1) return;

  const first = headings[Math.min(index, neighbor)];
  const second = headings[Math.max(index, neighbor)];
  const appendix = appendixPosition(doc);
  const end = headings.find(({ pos, level }) => pos > second.pos && level <= second.level)?.pos
    ?? (appendix > second.pos ? appendix : doc.content.size);
  const firstSection = doc.slice(first.pos, second.pos).content;
  const secondSection = doc.slice(second.pos, end).content;
  tr.replaceWith(first.pos, end, secondSection.append(firstSection));
  const moved = direction === -1 ? first.pos : first.pos + secondSection.size;
  tr.setSelection(Selection.near(tr.doc.resolve(moved + 1))).scrollIntoView();
  editor.view.dispatch(tr);
}
