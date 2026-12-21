/**
 * Quotes from the AI's answers, with the author's comment on each, as in Claude: the author selects part of an
 * answer, quotes it, and says what they think of it. They travel in the message as Markdown quotes ("> "), each
 * followed by its comment, then the rest of the message; the model is told to answer each one.
 */
export type ChatQuote = { id: string; text: string; comment: string };

/** The longest a quote may be: enough for a few paragraphs. */
export const maxQuote = 4000;

/** The message the author sends: each quote with its comment, then what they wrote in the box. */
export function composeMessage(quotes: ChatQuote[], text: string) {
  const parts = quotes.map(({ text: quoted, comment }) => {
    const lines = quoted.trim().split(/\r?\n/u).map((line) => (line.trim() ? `> ${line}` : ">")).join("\n");
    return comment.trim() ? `${lines}\n\n${comment.trim()}` : lines;
  });
  if (text.trim()) parts.push(text.trim());
  return parts.join("\n\n");
}

/** A message split into quotes and the author's own text, to show each as it is. */
export function splitQuotes(content: string) {
  const blocks: { quote: boolean; text: string }[] = [];
  for (const line of content.split("\n")) {
    const quote = /^>( |$)/u.test(line);
    const text = quote ? line.replace(/^> ?/u, "") : line;
    const last = blocks.at(-1);
    if (last && last.quote === quote) last.text += `\n${text}`;
    else blocks.push({ quote, text });
  }
  return blocks.map((block) => ({ ...block, text: block.text.trim() })).filter(({ text }) => text);
}
