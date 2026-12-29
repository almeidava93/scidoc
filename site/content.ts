/** How the website divides the documentation, and the text of its home page. */

export type Page = {
  slug: string;
  title: string;
  description: string;
  /** Shown instead of the text under the page's first heading. */
  intro?: string;
  /** The headings of a Markdown file the page shows, each with what is under it. */
  from?: { file: string; headings: string[] };
};
export type SideNote = { kind: "tip" | "see" | "ai"; title: string; text: string; link?: string };

const guide = (...headings: string[]) => ({ file: "docs/user-guide.md", headings });

export const chapters: { title: string; pages: Page[] }[] = [
  { title: "Start", pages: [
    { slug: "install", title: "Install SciDoc", description: "Download, verify, install and remove SciDoc on Windows and Linux.", from: { file: "docs/desktop.md", headings: ["Install"] } },
  ] },
  { title: "Write", pages: [
    { slug: "write", title: "Write and save", description: "Saving, formatting, the margin, and finding your way around a manuscript.", from: guide("Write and save") },
    { slug: "structure", title: "Authors and structure", description: "Authors and affiliations, the outline, cross-references and the appendix.",
      intro: "The title block, the order of the sections, and the links between them. SciDoc keeps every number up to date.", from: guide("Authors", "Outline and cross-references", "Appendix") },
    { slug: "tables-and-figures", title: "Tables and figures", description: "Insert, arrange and caption tables and figures.",
      intro: "Tables and figures are numbered as you add them, and cross-references follow when they move.", from: guide("Tables", "Figures") },
    { slug: "comments", title: "Comments", description: "Comment on passages, reply, and resolve threads.", from: guide("Comments") },
    { slug: "proofing", title: "Spelling and grammar", description: "Check spelling and grammar on your own computer.", from: guide("Check spelling and grammar") },
  ] },
  { title: "Cite", pages: [
    { slug: "references", title: "References", description: "Find, import, edit and cite references.", from: guide("References") },
    { slug: "reference-notes", title: "Reference notes", description: "Keep and search notes on what you read.", from: guide("Reference notes") },
  ] },
  { title: "Work with AI", pages: [
    { slug: "ai-models", title: "Connect a model", description: "Connect Claude, OpenAI, Gemini, a compatible endpoint or a local Ollama model.", from: guide("Connect an AI model") },
    { slug: "ai-chat", title: "Chat with AI", description: "What the chat can read, suggest and do, and what it sends.", from: guide("Chat with AI") },
    { slug: "dictation", title: "Dictation", description: "Dictate to the chat with a local or a provider's speech model.", from: guide("Dictation") },
    { slug: "ai-costs", title: "What AI costs", description: "How SciDoc estimates and logs the cost of AI requests.", from: guide("What AI costs") },
  ] },
  { title: "Review and share", pages: [
    { slug: "edit-together", title: "Edit in two windows", description: "Edit the same manuscript in two windows with a live draft.", from: guide("Edit in two windows") },
    { slug: "versions", title: "Versions", description: "Save, compare and restore named versions.", from: guide("Save and compare named versions") },
    { slug: "project-files", title: "Project files", description: "Keep a manuscript, its figures, references and history in one .scidoc file.", from: guide("Project files") },
  ] },
  { title: "Publish", pages: [
    { slug: "styles", title: "Styles", description: "Set the look of a manuscript, or import a journal's LaTeX files.", from: guide("Styles", "Set the look", "Import a journal or conference style", "Citations and templates") },
    { slug: "export", title: "Export", description: "Export to Word, LaTeX and PDF.", from: guide("Export a manuscript") },
  ] },
  { title: "Reference", pages: [
    { slug: "shortcuts", title: "Keyboard shortcuts", description: "Every keyboard shortcut in SciDoc.", intro: "On a Mac, use ⌘ in place of Ctrl. In SciDoc, press Ctrl+/ to see this list." },
    { slug: "your-work", title: "Where your work is kept", description: "Working copies, backups and updates in the desktop app.", from: { file: "docs/desktop.md", headings: ["Your work"] } },
    { slug: "privacy", title: "Privacy policy", description: "What stays on your computer and what SciDoc sends, and when.", from: { file: "PRIVACY.md", headings: ["SciDoc privacy policy"] } },
    { slug: "project-format", title: "Project file format", description: "The contents of a .scidoc file, for developers.", from: { file: "docs/project-format.md", headings: ["SciDoc project file format (v0.2)"] } },
  ] },
];

/** Notes beside a page, coloured as in the editor's margin: comments, references and AI. */
export const sideNotes: Record<string, SideNote[]> = {
  install: [
    { kind: "tip", title: "Keep a backup", text: "SciDoc is an unsigned beta. Work on a copy of your manuscript." },
    { kind: "see", title: "Where your work is kept", text: "Working copies, project files and backups.", link: "your-work" },
  ],
  write: [
    { kind: "tip", title: "Worth learning first", text: "Type `/` to insert anything. Press Ctrl+Shift+P to find any command." },
    { kind: "see", title: "Keyboard shortcuts", text: "The full list.", link: "shortcuts" },
  ],
  structure: [{ kind: "see", title: "Tables and figures", text: "Things to cross-reference.", link: "tables-and-figures" }],
  "tables-and-figures": [{ kind: "see", title: "Export", text: "How tables and figures look in Word, LaTeX and PDF.", link: "export" }],
  comments: [{ kind: "ai", title: "Ask in a comment", text: "Mention `@ai` in a comment, and the model answers in the thread.", link: "ai-chat" }],
  proofing: [{ kind: "tip", title: "Works offline", text: "Your text is checked on this computer, unless you choose your own LanguageTool server." }],
  references: [
    { kind: "tip", title: "Cite as you write", text: "Press Ctrl+Alt+C, type a name or a year, and tick the reference." },
    { kind: "see", title: "Reference notes", text: "Keep what you learned beside the reference.", link: "reference-notes" },
    { kind: "ai", title: "Search PubMed from the chat", text: "Ask for papers that support a claim.", link: "ai-chat" },
  ],
  "reference-notes": [{ kind: "tip", title: "Notes travel with the project", text: "Anyone you send a `.scidoc` file to can read them." }],
  "ai-models": [{ kind: "tip", title: "Keep it local", text: "With Ollama, the model runs on your computer and your text stays there." }],
  "ai-chat": [
    { kind: "ai", title: "Nothing changes by itself", text: "Edits, new text, references and notes wait for you to accept them. Comments and replies are posted at once, marked **AI**." },
    { kind: "see", title: "What AI costs", text: "Estimates before you send, and a log after.", link: "ai-costs" },
  ],
  versions: [{ kind: "see", title: "Project files", text: "A `.scidoc` file carries the versions with it.", link: "project-files" }],
  "project-files": [{ kind: "see", title: "Project file format", text: "What is inside, for developers.", link: "project-format" }],
  styles: [{ kind: "tip", title: "Import the whole ZIP", text: "The journal's example paper tells SciDoc which fonts and options to use." }],
  export: [{ kind: "see", title: "Styles", text: "Fonts, spacing, margins and journal templates.", link: "styles" }],
};

type Feature = { slug: string; title: string; body: string; image?: string; alt?: string; link: string; linkText: string; note?: SideNote };
export const features: Feature[] = [
  { slug: "write", title: "Write", image: "table", alt: "Editing a table, with handles to move rows and columns",
    body: "Number headings, equations, tables and figures without counting them. Cross-references follow when you move a section. Footnotes, an appendix with its own numbering, and a word count that covers only what journals count are built in.\n\nSpelling and grammar are checked on your computer, in about 30 languages.",
    link: "write", linkText: "Writing in SciDoc", note: { kind: "tip", title: "Comments in the margin", text: "Comments sit beside the text they are about, and are never exported." } },
  { slug: "cite", title: "Cite", image: "references", alt: "Building a citation from the reference library",
    body: "Search PubMed, arXiv, bioRxiv and medRxiv, look up a DOI, or import BibTeX, RIS, EndNote and other files. Switch among nine citation styles, or bring your own CSL file, and every citation and the bibliography update.",
    link: "references", linkText: "Managing references", note: { kind: "see", title: "Reference notes", text: "Keep a note on each paper you read, and search them all at once." } },
  { slug: "ask", title: "Ask an AI model", image: "chat", alt: "The chat suggests an edit, which you accept or ignore",
    body: "Connect Claude, OpenAI, Gemini, any OpenAI-compatible service, or a model on your own computer with Ollama. The chat reads the manuscript and suggests edits in place. It can check whether a citation supports a claim, find papers in PubMed, and draft new sections.",
    link: "ai-chat", linkText: "Working with the AI chat", note: { kind: "ai", title: "You decide", text: "Suggested edits wait until you accept them, and each answer shows about what it cost." } },
  { slug: "compare", title: "Compare versions", image: "compare", alt: "A first draft compared with the current manuscript",
    body: "Save a named version before you send a draft. Later, compare any two side by side, down to the word, the authors and the reference library, and restore the one you need.",
    link: "versions", linkText: "Saving and comparing versions" },
  { slug: "export-your-paper", title: "Match the journal", image: "styles", alt: "Creating a style for the manuscript",
    body: "Export to Word with live numbering, to a LaTeX archive ready for Overleaf, or to PDF. Set fonts, spacing and margins once for all three, or import the LaTeX files a journal or conference gives its authors.",
    link: "styles", linkText: "Setting a style", note: { kind: "see", title: "Tried with", text: "NeurIPS 2026, IEEE conference (IEEEtran) and Elsevier (elsarticle)." } },
  { slug: "private", title: "Keep it on your computer",
    body: "Your manuscript is a file on your computer. SciDoc has no account and no server of its own. Text leaves only when you send it to an AI, speech or proofreading service you set up yourself, and reference lookups send only what you search for.",
    link: "privacy", linkText: "Read the privacy policy" },
];
