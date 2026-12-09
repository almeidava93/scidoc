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
  /** In the appendix: sections are lettered A, B, C and figures, tables and equations numbered A1, A2. */
  appendix: boolean;
}

/** 1 → A, 26 → Z, 27 → AA. */
export function appendixLetter(index: number) {
  let letters = "";
  for (let rest = index; rest > 0; rest = Math.floor((rest - 1) / 26)) letters = String.fromCharCode(65 + (rest - 1) % 26) + letters;
  return letters;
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
  let appendix = false;
  let appendixSections = 0;
  doc.descendants((node, pos) => {
    if (node.type.name === "appendix") {
      // The appendix starts its own numbering. Figures before its first section belong to appendix A.
      appendix = true;
      sections.fill(0);
      numberedBlocks.equation = numberedBlocks.figure = numberedBlocks.table = 0;
      return false;
    }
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
      if (appendix && level === 1 && ++appendixSections > 1) {
        numberedBlocks.equation = numberedBlocks.figure = numberedBlocks.table = 0;
      }
      const parts = sections.slice(0, level).map(String);
      if (appendix) parts[0] = appendixLetter(sections[0]);
      number = parts.join(".");
      title = node.textContent.trim() || "Untitled section";
    } else {
      const count = ++numberedBlocks[kind];
      number = appendix ? `${appendixLetter(sections[0] || 1)}${count}` : String(count);
      title = kind === "figure" ? node.attrs.data.caption : node.attrs.caption ?? "";
    }
    if (typeof id === "string" && !targets.has(id)) {
      const name = appendix && kind === "heading" && level === 1 ? "Appendix" : targetNames[kind];
      targets.set(id, { id, kind, level, pos, number, title, label: `${name} ${number}`, appendix });
    }
  });
  return targets;
}
