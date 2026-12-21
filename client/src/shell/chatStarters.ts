import type { IconName } from "./Icon.tsx";

/**
 * Ready-made requests a new chat offers, so the author sees what the AI can do and starts in one click. One that
 * needs more from the author, such as their notes, goes into the box to finish instead of being sent.
 */
export type ChatStarter = { title: string; description: string; icon: IconName; prompt: string; fill?: true };

/** For a manuscript with text. */
export const manuscriptStarters: ChatStarter[] = [
  { title: "Proofread", description: "Spelling, grammar and punctuation", icon: "check",
    prompt: "Proofread the manuscript for spelling, grammar and punctuation. Propose each fix as a suggested edit, keeping my meaning and style." },
  { title: "Improve clarity", description: "Clearer, more concise sentences", icon: "pencil",
    prompt: "Review the manuscript for clarity and concision. Propose edits to sentences that are unclear, wordy or ambiguous, without changing what they say." },
  { title: "Review as a peer reviewer", description: "Major and minor concerns, as a journal would", icon: "comment",
    prompt: "Act as a critical peer reviewer for a scientific journal. Assess the question, methods, results, discussion and conclusions. Give me your major and minor concerns, and leave a comment on each passage a concern is about." },
  { title: "Check consistency", description: "Numbers, terms and abstract agree", icon: "table",
    prompt: "Check that numbers, abbreviations and terms are consistent across the text, tables and figures, and that the abstract matches the results. Comment on every mismatch you find." },
  { title: "Check citations", description: "Claims that need a source, unused references", icon: "references",
    prompt: "Check the citations: claims that need a citation, references that are never cited, and citations that may not support the sentence they are in. Comment where something needs attention." },
  { title: "Summarize", description: "Aim, methods, findings, in brief", icon: "paragraph",
    prompt: "Summarize the manuscript's aim, methods, main findings and conclusions in a few bullet points." },
];

/** For a manuscript with no text yet. */
export const emptyStarters: ChatStarter[] = [
  { title: "Outline a manuscript", description: "Plan its sections with you", icon: "outline",
    prompt: "Help me outline a new manuscript. Ask me what the study is about, then propose a section structure with a short note on what goes in each." },
  { title: "Draft from my notes", description: "Turn notes into a first draft", icon: "pencil",
    prompt: "I'll paste my notes below. Turn them into a first draft with headings and paragraphs, added as a suggestion.\n\nNotes:\n", fill: true },
  { title: "Write an abstract", description: "Structured, from what you tell it", icon: "paragraph",
    prompt: "Help me write a structured abstract (background, methods, results, conclusions). Ask me for the key facts first." },
  { title: "Choose a reporting guideline", description: "CONSORT, STROBE, PRISMA and others", icon: "check",
    prompt: "Which reporting guideline fits my study, and which sections and items should the manuscript include? Ask me about the study design first." },
];

/** For a selection: what to do with the selected text. */
export const selectionStarters: ChatStarter[] = [
  { title: "Improve the selection", description: "Clearer, tighter wording", icon: "pencil",
    prompt: "Improve the selected text: make it clearer and more concise, as a suggested edit." },
  { title: "Explain the selection", description: "What it says, and any problems", icon: "comment",
    prompt: "Explain the selected text in plain words, and point out anything unclear or unsupported." },
];
