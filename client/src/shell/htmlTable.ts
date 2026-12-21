/**
 * Tables a model writes in HTML, for what pipe tables can't hold: merged cells (colspan and rowspan) and header
 * cells down the side. Only the table's structure and text are read, never its HTML: each cell becomes Markdown
 * (bold, italic, code, struck, superscript, subscript and links), which the chat and the insert tool already read.
 */

export type HtmlTableCell = { header: boolean; colspan: number; rowspan: number; markdown: string };
export type HtmlTable = { caption: string; rows: HtmlTableCell[][] };

const maxSpan = 50;
const span = (value: string | null) => {
  const number = Number.parseInt(value ?? "1", 10);
  return Number.isFinite(number) && number > 1 ? Math.min(number, maxSpan) : 1;
};

/** A cell's content as Markdown; paragraphs and line breaks become blank lines. */
function markdownOf(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return (node.textContent ?? "").replace(/\s+/gu, " ").replace(/([\\`*_~^[\]|])/gu, "\\$1");
  if (!(node instanceof Element)) return "";
  const inner = () => [...node.childNodes].map(markdownOf).join("");
  const wrap = (mark: string) => {
    const text = inner().trim();
    return text ? `${mark}${text}${mark}` : "";
  };
  switch (node.tagName.toLowerCase()) {
    case "b": case "strong": return wrap("**");
    case "i": case "em": return wrap("*");
    case "s": case "del": case "strike": return wrap("~~");
    case "sup": return wrap("^");
    case "sub": return wrap("~");
    case "code": {
      const text = (node.textContent ?? "").replace(/`/gu, "");
      return text ? `\`${text}\`` : "";
    }
    case "a": {
      const href = node.getAttribute("href") ?? "";
      return /^(?:https?:|mailto:)/iu.test(href) ? `[${inner().trim()}](${href.replace(/[()\s]/gu, encodeURIComponent)})` : inner();
    }
    case "br": return "\n\n";
    case "p": case "div": case "li": return `\n\n${inner()}\n\n`;
    case "script": case "style": return "";
    default: return inner();
  }
}

const tidy = (markdown: string) => markdown.split(/\n\s*\n/u).map((part) => part.replace(/\s+/gu, " ").trim()).filter(Boolean).join("\n\n");

/** The first <table> in the HTML, or null when there is none or it has no cells. */
export function parseHtmlTable(html: string): HtmlTable | null {
  const table = new DOMParser().parseFromString(html, "text/html").querySelector("table");
  if (!table) return null;
  const rows: HtmlTableCell[][] = [];
  for (const row of table.querySelectorAll("tr")) {
    // Only this table's rows and cells, not those of a table inside a cell.
    if (row.closest("table") !== table) continue;
    const cells = [...row.children].filter((cell) => /^t[hd]$/iu.test(cell.tagName)).map((cell): HtmlTableCell => ({
      header: cell.tagName.toLowerCase() === "th" || cell.closest("thead") !== null,
      colspan: span(cell.getAttribute("colspan")),
      rowspan: span(cell.getAttribute("rowspan")),
      markdown: tidy(markdownOf(cell)),
    }));
    if (cells.length) rows.push(cells);
  }
  if (!rows.length) return null;
  const caption = table.querySelector(":scope > caption")?.textContent?.replace(/\s+/gu, " ").trim() ?? "";
  return { caption, rows };
}

/** Where an HTML table starts and ends among Markdown lines, from a line starting with <table. */
export function htmlTableEnd(lines: string[], start: number) {
  if (!/^\s*<table[\s>]/iu.test(lines[start])) return -1;
  for (let index = start; index < lines.length; index++) if (/<\/table>/iu.test(lines[index])) return index + 1;
  return -1;
}
