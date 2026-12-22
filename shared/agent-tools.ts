/**
 * The tools the AI chat's agent can call, defined once for the server, which offers them to the model, and the
 * editor, which runs them on the live document. Reading tools look at the manuscript as it is now; acting tools
 * only ever propose: edits are suggestions the author accepts or ignores, and comments are signed by the AI.
 */

export interface ToolDefinition {
  name: string;
  description: string;
  /** JSON Schema for the tool's input: an object. */
  parameters: Record<string, unknown>;
}

const text = (description: string) => ({ type: "string", description });
const integer = (description: string) => ({ type: "integer", description });
const boolean = (description: string) => ({ type: "boolean", description });
const object = (properties: Record<string, unknown>, required = Object.keys(properties)) =>
  ({ type: "object", additionalProperties: false, required, properties });

const field = text("Optional: which part of the document: \"body\" for the main text (the default), or another field get_metadata lists, such as \"title\" or \"abstract\". Other fields are plain text: no Markdown, citations, cross-references or paragraph numbers.");

const paragraph = integer("Optional: the number of the paragraph (¶) the quote is in, from the text you read, to pick the right place when the words appear more than once. Use 0 when you don't know it.");

/** Most paragraphs read_paragraphs returns at once. */
export const maxParagraphsRead = 200;
/** Most references get_references lists at once. */
export const maxReferencesListed = 100;
/** Most abstracts get_abstracts reads at once. */
export const maxAbstractsRead = 10;
/** Most references suggest_references proposes at once. */
export const maxReferencesSuggested = 10;
/** Reads the reference notes: only offered when the author allows it. */
export const notesTool = "read_reference_notes";
/** Most places search_text lists. */
export const maxSearchMatches = 50;

export const agentTools: ToolDefinition[] = [
  // Reading and finding your way around.
  { name: "get_outline", description: "The manuscript's structure as it is now: every section heading with its number and the paragraphs (¶) it spans, and every figure, table and equation with its label, caption and paragraph. Start here to find your way around a long manuscript.",
    parameters: object({}) },
  { name: "get_metadata", description: "The title, abstract, authors' names in order, language, citation style, and word counts of the manuscript as it is now, and the fields you can edit besides the main text, with their ids.",
    parameters: object({}) },
  { name: "read_section", description: "Read one section's text as it is now, with each paragraph numbered (¶), tables as rows and figures as their captions. Leave the section empty to read the whole manuscript.",
    parameters: object({ section: text("The section's title or number, as in the outline, such as \"Methods\" or \"2.1\". Leave empty for the whole manuscript.") }, []) },
  { name: "read_paragraphs", description: `Read specific paragraphs by number (¶), as get_outline, read_section and search_text give them, to look closely at a passage without rereading its section. At most ${maxParagraphsRead} at once.`,
    parameters: object({ from: integer("The first paragraph's number."), to: integer("The last paragraph's number; the same as from for one paragraph.") }) },
  { name: "search_text", description: `Find every place a word or phrase appears in the text as it is now, with each place's paragraph (¶), section and the words around it. Use it to check how a term is used throughout, or to find a passage. At most ${maxSearchMatches} places.`,
    parameters: object({
      query: text("The words to find. Matching ignores case unless case_sensitive is true."),
      case_sensitive: boolean("Match upper and lower case exactly."),
      whole_words: boolean("Match only whole words, so \"cell\" does not match \"cells\"."),
    }, ["query"]) },
  { name: "get_table", description: "Read one table as rows and columns, with its caption and whether its first row is a header.",
    parameters: object({ table: text("The table's label or number, such as \"Table 2\" or \"2\", as in the outline.") }) },
  { name: "view_figure", description: "Look at a figure's image, with its caption, alt text and width. Only models that accept images can see it; others get the caption and alt text.",
    parameters: object({ figure: text("The figure's label or number, such as \"Figure 1\" or \"1\", as in the outline.") }) },
  { name: "get_references", description: "The reference library: each reference's key, authors, year, title, journal and DOI, how it appears when cited in the text, and how many times it is cited. Also lists references never cited. Give a query to search instead of listing everything: it finds references with at least one of the words, best match first, so a few telling words work better than a sentence.",
    parameters: object({
      query: text("Words to find in the title, authors, year, journal, key and any stored abstract, such as \"smith 2024\" or \"sleep older adults memory\"; or a DOI or PMID. Leave empty for the whole library."),
      from: integer(`Optional: the number of the first reference to show, when there are more than the ${maxReferencesListed} listed at once. 1 when left out.`),
    }, []) },
  { name: "get_abstracts", description: `Read the abstracts of references in the library, or of papers search_pubmed found, looked up in PubMed or by DOI when the library has none. Use it to check whether a reference supports what the text says of it. An abstract is a summary: when it does not settle a claim, say that the full paper must be checked. At most ${maxAbstractsRead} at once.`,
    parameters: object({ ids: { type: "array", items: { type: "string" }, minItems: 1, maxItems: maxAbstractsRead, description: "The ids, as get_references and search_pubmed give them in brackets, such as pmid:12345678." } }) },
  { name: "search_pubmed", description: "Search PubMed for papers, such as to find evidence for a claim that has no citation. Gives the ten most relevant with authors, year, title and journal, and says which are already in the library. PubMed covers medicine and the life sciences, not every field. The query goes to PubMed, so use topic words, never sentences from the manuscript or its unpublished results.",
    parameters: object({ query: text("Topic words, with PubMed's syntax if useful, such as \"sleep duration AND cognitive decline AND cohort\" or \"smith a[au] 2021[dp] sleep\"; or a PMID.") }) },
  { name: "suggest_references", description: `Suggest papers from PubMed for the author to add to the reference library. They show as cards the author adds or ignores; nothing is added until then, and a paper cannot be cited before it is in the library. Read a paper's abstract before suggesting it. At most ${maxReferencesSuggested} at once.`,
    parameters: object({ references: { type: "array", minItems: 1, maxItems: maxReferencesSuggested, items: object({
      id: text("The paper's id from search_pubmed, such as pmid:12345678."),
      reason: text("Why it belongs in this paper, in a short sentence: which claim or section it is for."),
      note: text("Optional, for when the author wants notes: a reference note to add with the paper, in Markdown, written as suggest_note says."),
    }, ["id", "reason"]) } }) },
  { name: "suggest_note", description: "Suggest a reference note on a paper in the library, or an addition to the note it has: the author's working notes on each reference, apart from the manuscript, for later use. Only when the author asks for notes, or asks you to explore the literature and keep what you find. It shows as a card the author adds or ignores. Added text goes at the end of an existing note and is marked as from AI. For a paper not in the library yet, use the note of suggest_references instead.",
    parameters: object({
      id: text("The reference's id, as get_references gives it in brackets."),
      text: text("The note, in Markdown as in insert_text, without a title: the note already shows the reference. A few short paragraphs or bullets: what the paper found, why it may matter for this manuscript and where it could be used, and what to check in the full paper. Say when you only read the abstract. Write as yourself, never as the author's opinion."),
      original: text(`Optional: to change a passage of the existing note instead of adding to it, its exact text within one paragraph, as ${notesTool} gives it; text then replaces it, in one paragraph, or removes it when empty. Only when the author lets you read their notes.`),
    }, ["id", "text"]) },
  { name: notesTool, description: "Read the author's own notes on their references: what they thought of each paper and what it is for. The notes are private working notes, never part of the manuscript: don't quote them as findings, and check a claim against the abstract or the paper.",
    parameters: object({ query: text("Words to find in the notes and their references, best match first. Leave empty to read every note, the most recently edited first.") }, []) },
  { name: "list_comments", description: "The comment threads on the manuscript as they are now: each thread's id, the passage it is on, and its comments and replies.",
    parameters: object({ include_resolved: boolean("Also list resolved threads.") }, []) },
  // Acting: everything is a proposal for the author.
  { name: "propose_edit", description: "Propose one change to the text: the main text, or with field another part of the document, such as the title or abstract. It appears as a suggestion the author accepts or ignores. The result says whether it was placed; if its text was not found, read the text again and retry with an exact quote. In the main text, the replacement can add formatting, citations, cross-references, maths and footnotes, written as in insert_text.",
    parameters: object({
      original: text("The exact text to replace, copied character for character from the text as it is now, without paragraph numbers, long enough to appear only once."),
      replacement: text([
        "The text to put in its place; empty to delete it.",
        "Keep the citation and cross-reference labels the original has, such as (Silva, 2021) or Table 2, exactly as written and in the same order, so they stay linked.",
        "To add new ones, write them as in insert_text: a cross-reference as [[Table 2]], [[Section 2.1]] or [[Appendix B]] with a label from get_outline, a citation as [@id] with an id from get_references, never as plain words.",
        "Also **bold**, *italic*, ^superscript^, ~subscript~, $maths$ and ^[a footnote].",
      ].join(" ")),
      reason: text("Why, in a short sentence."),
      paragraph,
      field,
    }, ["original", "replacement", "reason"]) },
  { name: "insert_text", description: "Add new text: paragraphs, sections and subsections with their headings, lists, tables, equations, with formatting, citations and cross-references. Use it to write text that is not there yet, such as a first draft in an empty manuscript or a missing section. It appears in the manuscript as a suggested addition the author accepts or ignores; nothing is added until they accept it. To change text that is already there, use propose_edit. With field, it fills an empty field such as the title or abstract, as plain text.",
    parameters: object({
      text: text([
        "The text to add, in Markdown. Separate paragraphs with a blank line.",
        "Headings: # for a section, ## for a subsection, ### below that, without a number: SciDoc numbers sections.",
        "Formatting: **bold**, *italic*, ~~struck~~, `code`, ^superscript^, ~subscript~, [text](https://link).",
        "Blocks: bullet (-) and numbered (1.) lists, nested by indenting, > quotes, ``` code blocks, and --- rules.",
        "Tables: a pipe table with a header row and a | --- | row, and a line \"Table: the caption\" just before it.",
        "For merged cells, write the table in HTML instead: <table> with <caption>, <tr>, <th> for header cells (across the top or down the side) and <td>, with colspan and rowspan; only these tags and <b>, <i>, <sup>, <sub>, <code> and <br> inside cells are read.",
        "Maths: $x^2$ inline, or an equation on its own between $$ lines.",
        "Citations: [@id] or [@id, p. 4; @other-id], with ids from get_references; never invent one.",
        "Cross-references: [[Figure 1]], [[Table 2]], [[Section 2.1]] or [[Appendix B]], with labels from get_outline. Footnotes: ^[the note].",
      ].join(" ")),
      field,
      after: integer("Optional: in the main text, the number of the paragraph (¶) to add the text after, from your latest reading; after a section's heading puts it at the start of that section, after its last paragraph at the end. 0 adds it at the very start. Leave it out to add it at the end of the main text, before any appendix."),
      reason: text("Why, in a short sentence."),
    }, ["text", "reason"]) },
  { name: "add_comment", description: "Add a comment on a passage, for the author and co-authors, such as a question to answer or a problem to fix later. Use it when the author asks for comments, or for a point that belongs beside the text rather than in the chat.",
    parameters: object({
      quote: text("The exact passage the comment is about, a few words to a sentence, copied from the text as it is now."),
      comment: text("The comment."),
      paragraph,
    }, ["quote", "comment"]) },
  { name: "reply_to_comment", description: "Reply in one of the open comment threads, such as to answer a co-author's question or say how a point was addressed.",
    parameters: object({ thread: text("The thread's id, as given in brackets in the comment threads."), reply: text("The reply.") }) },
];
