import { manuscriptFields } from "../../../shared/document-fields.ts";
import type { BlockText } from "./agentTools.ts";

/**
 * What changed in the manuscript between the author's last message and the next, also while the model answered: the
 * author's own edits, and the model's edits they accepted. The model is told, so it doesn't rely on what it read or
 * quoted before, and proposes edits to the text as it is now.
 */

/** Detailed changes listed in full; the rest are named by number. */
const detailed = 12;
const clip = (text: string, length: number) => text.length > length ? `${text.slice(0, length - 1)}…` : text;
const oneLine = (text: string) => text.replace(/\s+/gu, " ").trim();

type Change =
  | { kind: "changed"; label: string; was: string; now: string }
  | { kind: "added"; label: string; now: string }
  | { kind: "removed"; after: string | null; was: string };

/** The blocks' differences, in document order: matched by their text, then the unmatched paired up as changes. */
export function blockChanges(before: BlockText[], after: BlockText[]): Change[] {
  let start = 0;
  while (start < before.length && start < after.length && before[start].text === after[start].text) start++;
  let endBefore = before.length;
  let endAfter = after.length;
  while (endBefore > start && endAfter > start && before[endBefore - 1].text === after[endAfter - 1].text) { endBefore--; endAfter--; }
  const old = before.slice(start, endBefore);
  const now = after.slice(start, endAfter);
  // Which of the blocks in between still match, by their longest common run; too many to compare, none do.
  const matches: [number, number][] = [];
  if (old.length && now.length && old.length * now.length <= 4_000_000) {
    const width = now.length + 1;
    const table = new Uint32Array((old.length + 1) * width);
    for (let i = old.length - 1; i >= 0; i--) {
      for (let j = now.length - 1; j >= 0; j--) {
        table[i * width + j] = old[i].text === now[j].text ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
      }
    }
    for (let i = 0, j = 0; i < old.length && j < now.length;) {
      if (old[i].text === now[j].text) { matches.push([i, j]); i++; j++; }
      else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) i++;
      else j++;
    }
  }
  const changes: Change[] = [];
  let i = 0;
  let j = 0;
  for (const [mi, mj] of [...matches, [old.length, now.length] as [number, number]]) {
    const gone = old.slice(i, mi);
    const added = now.slice(j, mj);
    const paired = Math.min(gone.length, added.length);
    for (let k = 0; k < paired; k++) changes.push({ kind: "changed", label: added[k].label, was: gone[k].text, now: added[k].text });
    for (const block of added.slice(paired)) changes.push({ kind: "added", label: block.label, now: block.text });
    // A removed block is placed after the block now before where it was.
    const previous = start + j + added.length - 1;
    for (const block of gone.slice(paired)) changes.push({ kind: "removed", after: previous >= 0 ? after[previous].label : null, was: block.text });
    i = mi + 1;
    j = mj + 1;
  }
  return changes;
}

const shown = (text: string) => {
  if (text.startsWith("[table] ")) return "a table (read it again with get_table)";
  if (text.startsWith("[figure] ")) return `its caption: “${clip(oneLine(text.slice(9)), 300)}”`;
  return `“${clip(oneLine(text.replace(/^\[appendix\] /u, "")), 400)}”`;
};

/** The plain-text fields beside the main text, such as the title and the abstract, by id. */
export type FieldValues = Record<string, string>;

/** The fields that differ from what the model last saw of them, as it is told, or "" when none do. */
export function describeFieldChanges(before: FieldValues, after: FieldValues) {
  return manuscriptFields.flatMap(({ id, name, kind }) => {
    const now = after[id] ?? "";
    if (kind !== "plain" || (before[id] ?? "") === now) return [];
    return [`The ${name.toLowerCase()} changed since you last saw it (the author's edit, or an edit of yours they accepted). ${
      now.trim() ? `Now: “${clip(oneLine(now), 400)}” Read it again with get_metadata before proposing edits to it.` : "It is now empty."}`];
  }).join("\n");
}

/** The changes as the model is told them, or "" when the text is as it left it. */
export function describeChanges(before: BlockText[], after: BlockText[]) {
  const changes = blockChanges(before, after);
  if (!changes.length) return "";
  const lines = changes.slice(0, detailed).map((change) => {
    if (change.kind === "changed") return change.now.startsWith("[table] ") ? `- ${change.label} changed: ${shown(change.now)}.` : `- ${change.label} changed. Now: ${shown(change.now)}`;
    if (change.kind === "added") return `- ${change.label} is new: ${shown(change.now)}`;
    return `- Removed ${change.after ? `after ${change.after}` : "at the start"}: ${shown(change.was)}`;
  });
  const rest = changes.slice(detailed);
  if (rest.length) {
    const named = rest.flatMap((change) => change.kind === "removed" ? [] : [change.label]);
    lines.push(`- And ${rest.length} more change${rest.length === 1 ? "" : "s"}${named.length ? `, in ${named.slice(0, 40).join(", ")}${named.length > 40 ? " and others" : ""}` : ""}. Read the outline again.`);
  }
  return [
    "The manuscript changed since your last answer, or while you worked on it (the author's edits, and any of your edits they accepted). Paragraph numbers are as they are now. What you read or quoted earlier may be out of date here: read these parts again before proposing edits to them.",
    ...lines,
  ].join("\n");
}
