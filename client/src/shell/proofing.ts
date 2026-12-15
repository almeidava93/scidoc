import { storage } from "../storage.ts";
import { Extension } from "@tiptap/core";
import type { Editor } from "@tiptap/react";
import type { Node as DocumentNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import type { Lint, WorkerLinter } from "harper.js";
import type { Reference } from "../../../shared/manuscript.ts";

/**
 * Spelling and grammar checking, on this computer only:
 * - LanguageTool (https://languagetool.org), bundled with SciDoc and run by its server, checks about
 *   30 languages and catches more grammar. It takes a few seconds to start.
 * - Harper (https://writewithharper.com) runs as WebAssembly in a browser worker. It checks English
 *   while LanguageTool starts, and whenever LanguageTool is not installed.
 * For a language neither covers, the browser's own spellcheck stays on.
 *
 * Issues are decorations only. They are never saved, shared with collaborators, or exported.
 */

export type IssueKind = "spelling" | "grammar";
export type Issue = { from: number; to: number; kind: IssueKind; message: string; problem: string; suggestions: string[] };
export type ProofingOptions = { enabled: boolean; language: string; words: string[] };

type Found = Omit<Issue, "from" | "to"> & { start: number; end: number };
type Segment = { text: string; offsets: number[] };
type ProofingState = { decorations: DecorationSet; active: boolean };

/** Stands in for citations, cross-references, maths, footnote markers and inline code; Harper skips it. */
const placeholder = "￼";
const skippedBlocks = new Set(["codeBlock", "equation"]);
/** Rules that do not suit scientific writing: long sentences are normal, and numbers are written as numerals. */
const disabledRules = ["LongSentences", "SpelledNumbers"];

/** The languages LanguageTool 6.6 checks, by their primary subtag. */
const languageToolLanguages = new Set(["ar", "ast", "be", "br", "ca", "crh", "da", "de", "el", "en", "eo", "es", "fa", "fr",
  "ga", "gl", "it", "ja", "km", "nl", "pl", "pt", "ro", "ru", "sk", "sl", "sv", "ta", "tl", "uk", "zh"]);
/** Regional variants LanguageTool knows; another region falls back to the language itself. */
const languageToolVariants = new Set(["en-us", "en-gb", "en-au", "en-ca", "en-nz", "en-za", "de-de", "de-at", "de-ch",
  "pt-pt", "pt-br", "pt-ao", "pt-mz", "ca-es", "nl-be"]);
type LanguageToolState = "unknown" | "missing" | "starting" | "ready" | "failed";
let languageTool: LanguageToolState = "unknown";

function languageToolLanguage(language: string) {
  const tag = language.toLowerCase();
  const primary = tag.split("-")[0] ?? tag;
  if (!languageToolLanguages.has(primary)) return null;
  return languageToolVariants.has(tag) ? `${primary}-${tag.split("-")[1]?.toUpperCase()}` : primary;
}

/** Whether SciDoc can check this language: with LanguageTool when installed, or Harper for English. */
export function proofingAvailable(language: string) {
  return proofingDialect(language) !== null || (languageToolLanguage(language) !== null && languageTool !== "missing" && languageTool !== "failed");
}

async function languageToolStatus(): Promise<LanguageToolState> {
  if (languageTool === "missing" || languageTool === "failed" || languageTool === "ready") return languageTool;
  try {
    const response = await fetch("/api/proofing/status");
    languageTool = response.ok ? ((await response.json()) as { state: LanguageToolState }).state : "missing";
  } catch {
    languageTool = "missing";
  }
  return languageTool;
}

type Match = { offset: number; length: number; message: string; kind: IssueKind; replacements: string[] };

/** Checks one piece of text with LanguageTool, or returns null when it cannot right now. */
async function checkWithLanguageTool(language: string, text: string): Promise<Found[] | null> {
  const response = await fetch("/api/proofing/check", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ language, text }),
  }).catch(() => null);
  if (!response) return null;
  const body = await response.json().catch(() => ({})) as { state?: LanguageToolState; matches?: Match[] };
  if (body.state) languageTool = body.state;
  if (!response.ok || !body.matches) return null;
  return body.matches.flatMap((match) => {
    const start = match.offset;
    const end = match.offset + match.length;
    const problem = text.slice(start, end);
    if (!problem.trim() || problem.includes(placeholder)) return [];
    return [{ start, end, kind: match.kind, message: match.message, problem, suggestions: match.replacements }];
  });
}

/** Harper's English dialects, by its enum's values. Another language returns null. */
export function proofingDialect(language: string): number | null {
  const tag = language.toLowerCase();
  if (!/^en(?:-|$)/u.test(tag)) return null;
  if (/^en-(?:gb|uk|ie|nz)\b/u.test(tag)) return 1;
  if (tag.startsWith("en-au")) return 2;
  if (tag.startsWith("en-ca")) return 3;
  if (tag.startsWith("en-in")) return 4;
  return 0;
}

/** The text of every textblock and footnote, with the document position of each character. */
export function proofingSegments(doc: DocumentNode): Segment[] {
  const segments: Segment[] = [];
  function collect(node: DocumentNode, start: number) {
    let text = "";
    const offsets: number[] = [];
    node.forEach((child, offset) => {
      const position = start + offset;
      if (child.isText && !child.marks.some((mark) => mark.type.name === "code")) {
        const value = child.text ?? "";
        for (let index = 0; index < value.length; index++) offsets.push(position + index);
        text += value;
        return;
      }
      offsets.push(position);
      text += placeholder;
      if (child.type.name === "footnote") collect(child, position + 1);
    });
    if (/\p{L}/u.test(text)) segments.push({ text, offsets });
  }
  doc.descendants((node, position) => {
    if (!node.isTextblock) return true;
    if (!skippedBlocks.has(node.type.name)) collect(node, position + 1);
    return false;
  });
  return segments;
}

/** Words to accept: names, journals and title words from the reference library and the author details. */
export function libraryWords(references: Reference[], authors: { name: string; affiliations?: string[] }[]) {
  const text: string[] = [];
  for (const reference of references) {
    const record = reference as Record<string, unknown>;
    for (const field of ["title", "container-title", "publisher"]) if (typeof record[field] === "string") text.push(record[field]);
    for (const person of Array.isArray(record.author) ? record.author as Record<string, unknown>[] : []) {
      for (const part of ["family", "given", "literal"]) if (typeof person[part] === "string") text.push(person[part]);
    }
  }
  for (const author of authors) text.push(author.name, ...(author.affiliations ?? []));
  return [...new Set(text.join(" ").match(/[\p{L}\p{M}][\p{L}\p{M}'’-]*/gu) ?? [])];
}

const dictionaryKey = "scidoc-dictionary";
/** The personal dictionary belongs to this browser, as Word's and Google Docs' do to the user. */
export function personalWords(): string[] {
  try {
    const words = JSON.parse(storage.getItem(dictionaryKey) ?? "[]") as unknown;
    return Array.isArray(words) ? words.filter((word): word is string => typeof word === "string") : [];
  } catch {
    return [];
  }
}

function savePersonalWord(word: string) {
  const words = new Set(personalWords());
  words.add(word);
  storage.setItem(dictionaryKey, JSON.stringify([...words].sort((a, b) => a.localeCompare(b))));
}

/** Acronyms, gene and drug codes, initials and units are not spelling mistakes in a manuscript. */
function acceptedSpelling(problem: string, words: Set<string>) {
  return /\d/u.test(problem) || /\p{Lu}.*\p{Lu}/u.test(problem) || problem.includes(".") || words.has(problem.toLowerCase());
}

let linter: Promise<WorkerLinter> | undefined;
let linterDialect = -1;

/** Loads Harper once, on first use, so a manuscript in another language never downloads it. */
async function harper(dialect: number) {
  linter ??= (async () => {
    const [{ WorkerLinter }, { binary }] = await Promise.all([import("harper.js"), import("harper.js/binary")]);
    const instance = new WorkerLinter({ binary, dialect });
    await instance.setup();
    const config = await instance.getLintConfig();
    for (const rule of disabledRules) config[rule] = false;
    await instance.setLintConfig(config);
    linterDialect = dialect;
    return instance;
  })();
  const instance = await linter;
  if (linterDialect !== dialect) {
    await instance.setDialect(dialect);
    linterDialect = dialect;
  }
  return instance;
}

function found(text: string, lints: Lint[]): Found[] {
  // Harper counts characters; JavaScript strings count UTF-16 units.
  const units: number[] = [];
  let unit = 0;
  for (const character of text) { units.push(unit); unit += character.length; }
  units.push(unit);
  return lints.flatMap((lint) => {
    const span = lint.span();
    const start = units[span.start] ?? unit;
    const end = units[span.end] ?? unit;
    const problem = text.slice(start, end);
    if (!problem || problem.includes(placeholder)) return [];
    const kind: IssueKind = ["Spelling", "Typo"].includes(lint.lint_kind()) ? "spelling" : "grammar";
    const suggestions = [...new Set(lint.suggestions().map((suggestion) => suggestion.get_replacement_text()))].slice(0, 5);
    // Harper marks words with backticks, as in Markdown; show them in quotation marks.
    return [{ start, end, kind, message: lint.message().replace(/`([^`]+)`/gu, "“$1”"), problem, suggestions }];
  });
}

export const proofingKey = new PluginKey<ProofingState>("proofing");
const issueKey = (issue: Pick<Issue, "kind" | "message" | "problem">) => `${issue.kind}\u0000${issue.message}\u0000${issue.problem}`;

type ProofingStorage = { options: ProofingOptions; ignored: Set<string>; refresh: () => void };

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    proofing: { setProofing: (options: ProofingOptions) => ReturnType };
  }
  interface Storage {
    proofing: ProofingStorage;
  }
}

export const Proofing = Extension.create<object, ProofingStorage>({
  name: "proofing",
  addStorage() {
    return { options: { enabled: false, language: "en-US", words: [] }, ignored: new Set(), refresh: () => {} };
  },
  addCommands() {
    return {
      setProofing: (options) => () => {
        const { options: current } = this.storage;
        const changed = current.enabled !== options.enabled || current.language !== options.language
          || current.words.length !== options.words.length || current.words.some((word, index) => word !== options.words[index]);
        this.storage.options = options;
        if (changed) this.storage.refresh();
        return true;
      },
    };
  },
  addProseMirrorPlugins() {
    const storage = this.storage;
    const cache = new Map<string, Found[]>();
    return [new Plugin<ProofingState>({
      key: proofingKey,
      state: {
        init: (_, state) => ({ decorations: DecorationSet.create(state.doc, []), active: false }),
        apply(transaction, previous) {
          const next = transaction.getMeta(proofingKey) as ProofingState | undefined;
          if (next) return next;
          return transaction.docChanged ? { ...previous, decorations: previous.decorations.map(transaction.mapping, transaction.doc) } : previous;
        },
      },
      props: {
        decorations: (state) => proofingKey.getState(state)?.decorations,
        // SciDoc's checker replaces the browser's spellcheck, so the two never underline the same word.
        attributes: (state): Record<string, string> => ({ spellcheck: proofingKey.getState(state)?.active ? "false" : "true" }),
      },
      view(view) {
        let timer = 0;
        let run = 0;
        const publish = (state: ProofingState) => {
          if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(proofingKey, state).setMeta("addToHistory", false));
        };
        let retry = 0;
        async function check() {
          const token = ++run;
          window.clearTimeout(retry);
          const { enabled, language, words } = storage.options;
          const dialect = proofingDialect(language);
          const ltLanguage = languageToolLanguage(language);
          // LanguageTool when it is ready; Harper for English while it starts or when it is not installed.
          const state = enabled && ltLanguage ? await languageToolStatus() : "missing";
          if (token !== run || view.isDestroyed) return;
          const engine = state === "ready" && ltLanguage ? "languagetool" : enabled && dialect !== null ? "harper" : null;
          if (state === "starting") retry = window.setTimeout(() => { languageTool = "unknown"; void check(); }, 2000);
          if (!engine) {
            publish({ decorations: DecorationSet.empty, active: false });
            return;
          }
          let instance: WorkerLinter | undefined;
          if (engine === "harper") {
            try {
              instance = await harper(dialect ?? 0);
            } catch (error) {
              console.warn("SciDoc could not start the spelling and grammar checker.", error);
              publish({ decorations: DecorationSet.empty, active: false });
              return;
            }
          }
          const prefix = engine === "languagetool" ? `lt\u0000${ltLanguage}` : `harper\u0000${dialect}`;
          for (const segment of proofingSegments(view.state.doc)) {
            const key = `${prefix}\u0000${segment.text}`;
            if (cache.has(key)) continue;
            const issues = instance
              ? found(segment.text, await instance.lint(segment.text, { language: "plaintext" }))
              : await checkWithLanguageTool(ltLanguage ?? language, segment.text);
            if (token !== run || view.isDestroyed) return;
            if (!issues) {
              // LanguageTool stopped or failed: check again, with Harper if it is English.
              languageTool = "unknown";
              schedule(1000);
              return;
            }
            if (cache.size > 5000) cache.clear();
            cache.set(key, issues);
          }
          const accepted = new Set(words.map((word) => word.toLowerCase()));
          const decorations: Decoration[] = [];
          // Build against the document as it is now: anything typed meanwhile gets its own check.
          for (const segment of proofingSegments(view.state.doc)) {
            for (const issue of cache.get(`${prefix}\u0000${segment.text}`) ?? []) {
              if (storage.ignored.has(issueKey(issue))) continue;
              if (issue.kind === "spelling" && acceptedSpelling(issue.problem, accepted)) continue;
              const from = segment.offsets[issue.start];
              const last = segment.offsets[issue.end - 1];
              if (from === undefined || last === undefined) continue;
              const { start: _start, end: _end, ...detail } = issue;
              decorations.push(Decoration.inline(from, last + 1,
                { class: `proofing-${issue.kind}`, title: issue.message }, { issue: detail }));
            }
          }
          publish({ decorations: DecorationSet.create(view.state.doc, decorations), active: true });
        }
        const schedule = (delay: number) => {
          window.clearTimeout(timer);
          timer = window.setTimeout(() => void check(), delay);
        };
        storage.refresh = () => schedule(0);
        schedule(0);
        return {
          update(updated: EditorView, previous: EditorState) { if (updated.state.doc !== previous.doc) schedule(500); },
          destroy() { window.clearTimeout(timer); window.clearTimeout(retry); run++; storage.refresh = () => {}; },
        };
      },
    })];
  },
});

/** The spelling or grammar issue at a document position, if any. */
export function issueAt(state: EditorState, position: number): Issue | undefined {
  const found = proofingKey.getState(state)?.decorations.find(position, position, (spec) => Boolean(spec.issue))[0];
  return found ? { from: found.from, to: found.to, ...(found.spec.issue as Omit<Issue, "from" | "to">) } : undefined;
}

export function applySuggestion(editor: Editor, issue: Issue, replacement: string) {
  const { state, view } = editor;
  if (state.doc.textBetween(issue.from, issue.to, "", placeholder) !== issue.problem) return;
  view.dispatch(replacement ? state.tr.insertText(replacement, issue.from, issue.to) : state.tr.delete(issue.from, issue.to));
  view.focus();
}

export function ignoreIssue(editor: Editor, issue: Issue) {
  editor.storage.proofing.ignored.add(issueKey(issue));
  editor.storage.proofing.refresh();
}

/** Adds a word to the personal dictionary; the caller passes the new word list back through setProofing. */
export function addToDictionary(editor: Editor, word: string) {
  savePersonalWord(word);
  const { options } = editor.storage.proofing;
  editor.commands.setProofing({ ...options, words: [...options.words, word] });
}
