import type { Node as DocumentNode } from "@tiptap/pm/model";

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

export function collectTargets(doc: DocumentNode) {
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
