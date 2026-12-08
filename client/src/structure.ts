import { Extension, type Editor } from "@tiptap/core";
import type { Node as DocumentNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, Selection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

const targetNames = {
  heading: "Section",
  equation: "Equation",
  figure: "Figure",
  table: "Table",
} as const;

type TargetKind = keyof typeof targetNames;

export interface Target {
  id: string;
  kind: TargetKind;
  level: number;
  pos: number;
  number: string;
  title: string;
  label: string;
}

export function targetAnchor(id: string) {
  return `scidoc-target-${id}`;
}

export function targetHref(id: string) {
  return `#${encodeURIComponent(targetAnchor(id))}`;
}

function collectTargets(doc: DocumentNode) {
  const sections = [0, 0, 0];
  const numberedBlocks = { equation: 0, figure: 0, table: 0 };
  const targets = new Map<string, Target>();
  doc.descendants((node, pos) => {
    const kind = node.type.name as TargetKind;
    if (!Object.hasOwn(targetNames, kind)) return;
    const { id } = node.attrs;
    const level = kind === "heading" ? Math.max(1, Math.min(3, node.attrs.level)) : 0;
    let number: string;
    let title: string;
    if (kind === "heading") {
      for (let parent = 0; parent < level - 1; parent++) {
        sections[parent] ||= 1;
      }
      sections[level - 1]++;
      sections.fill(0, level);
      number = sections.slice(0, level).join(".");
      title = node.textContent.trim() || "Untitled section";
    } else {
      number = String(++numberedBlocks[kind]);
      title = kind === "figure" ? node.attrs.data.caption : node.attrs.caption ?? "";
    }
    if (typeof id === "string" && !targets.has(id)) {
      targets.set(id, { id, kind, level, pos, number, title, label: `${targetNames[kind]} ${number}` });
    }
  });
  return targets;
}

function structure(doc: DocumentNode) {
  const targets = collectTargets(doc);
  const decorations: Decoration[] = [];
  for (const target of targets.values()) {
    const node = doc.nodeAt(target.pos);
    if (!node) continue;
    decorations.push(Decoration.node(target.pos, target.pos + node.nodeSize, { id: targetAnchor(target.id) }));
    const section = target.kind === "heading";
    const text = section ? target.number
      : target.kind === "table" && target.title ? `${target.label}. ${target.title}` : target.label;
    decorations.push(Decoration.widget(target.pos + (section ? 1 : 0), () => {
      const label = globalThis.document.createElement(section ? "span" : "div");
      label.className = section ? "section-number" : "target-number";
      label.textContent = section ? `${text} ` : text;
      return label;
    }, { key: `${target.id}:${text}`, side: -1, ignoreSelection: true }));
  }
  doc.descendants((node, pos) => {
    if (node.type.name !== "crossReference") return;
    const target = targets.get(node.attrs.targetId);
    decorations.push(Decoration.node(pos, pos + node.nodeSize, {}, {
      label: target?.label ?? `Missing reference (${node.attrs.targetId})`,
      href: target && targetHref(target.id),
    }));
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

export function getTargets(editor: Editor) {
  return structureKey.getState(editor.state)?.targets ?? [];
}

type Direction = -1 | 1;

function sibling(headings: Target[], index: number, direction: Direction) {
  const level = headings[index].level;
  for (let candidate = index + direction; headings[candidate]; candidate += direction) {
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
  const end = headings.find(({ pos, level }) => pos > second.pos && level <= second.level)?.pos ?? doc.content.size;
  const firstSection = doc.slice(first.pos, second.pos).content;
  const secondSection = doc.slice(second.pos, end).content;
  tr.replaceWith(first.pos, end, secondSection.append(firstSection));
  const moved = direction === -1 ? first.pos : first.pos + secondSection.size;
  tr.setSelection(Selection.near(tr.doc.resolve(moved + 1))).scrollIntoView();
  editor.view.dispatch(tr);
}
