import { Fragment, type ReactNode } from "react";
import { htmlTableEnd, parseHtmlTable } from "./htmlTable.ts";

/**
 * The Markdown models write in their answers, shown as text: paragraphs, headings, bullet and numbered lists
 * (nested by indentation), quotes, code, rules, tables, and bold, italic, struck-through, code and link spans. It builds
 * React elements, never HTML, so nothing a model writes can run in the page. Links open only for http(s).
 */
export function Markdown({ text, className }: { text: string; className?: string }) {
  return <div className={className ? `markdown ${className}` : "markdown"}>{blocks(text.replace(/\r\n?/gu, "\n").split("\n"))}</div>;
}

const indentOf = (line: string) => line.length - line.trimStart().length;

type Item = { indent: number; ordered: boolean; start: number; lines: string[] };

const listMarker = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/u;
const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/u;
const rule = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/u;
const fence = /^\s*(```|~~~)/u;
/** A table's delimiter row, such as "| --- | :---: |", which follows its header row. */
const delimiter = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/u;

/** A table row's cells: split at pipes that are not escaped, without the outer pipes. */
function cells(line: string) {
  const parts = line.trim().replace(/^\|/u, "").replace(/(?<!\\)\|$/u, "").split(/(?<!\\)\|/u);
  return parts.map((cell) => cell.trim().replaceAll("\\|", "|"));
}

const startsTable = (lines: string[], index: number) =>
  lines[index].includes("|") && index + 1 < lines.length && delimiter.test(lines[index + 1]) && lines[index + 1].includes("-")
  && cells(lines[index]).length === cells(lines[index + 1]).length;

function table(lines: string[], key: number): ReactNode {
  const header = cells(lines[0]);
  const align = cells(lines[1]).map((cell): "left" | "center" | "right" | undefined =>
    cell.startsWith(":") && cell.endsWith(":") ? "center" : cell.endsWith(":") ? "right" : cell.startsWith(":") ? "left" : undefined);
  const rows = lines.slice(2).map(cells);
  const style = (column: number) => align[column] ? { textAlign: align[column] } : undefined;
  return (
    <div key={key} className="markdown-table">
      <table>
        {/* biome-ignore lint/suspicious/noArrayIndexKey: table cells have no identity beyond their place. */}
        <thead><tr>{header.map((cell, column) => <th key={column} style={style(column)}>{inline(cell, `h${column}`)}</th>)}</tr></thead>
        <tbody>
          {rows.map((row, at) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: table rows have no identity beyond their place.
            <tr key={at}>{header.map((_, column) => <td key={column} style={style(column)}>{inline(row[column] ?? "", `c${at}-${column}`)}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function blocks(lines: string[]): ReactNode[] {
  const nodes: ReactNode[] = [];
  let index = 0;
  let key = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) { index++; continue; }
    const open = fence.exec(line);
    if (open) {
      const code: string[] = [];
      index++;
      while (index < lines.length && !lines[index].trim().startsWith(open[1])) code.push(lines[index++]);
      index++;
      nodes.push(<pre key={key++}><code>{code.join("\n")}</code></pre>);
      continue;
    }
    const title = heading.exec(line);
    if (title) {
      // Inside a chat answer, headings stay small: h4 to h6.
      const level = Math.min(6, title[1].length + 3);
      const Tag = `h${level}` as "h4" | "h5" | "h6";
      nodes.push(<Tag key={key++}>{inline(title[2])}</Tag>);
      index++;
      continue;
    }
    if (startsTable(lines, index)) {
      const start = index;
      index += 2;
      while (index < lines.length && lines[index].trim() && lines[index].includes("|")) index++;
      nodes.push(table(lines.slice(start, index), key++));
      continue;
    }
    // An HTML table, for merged cells: drawn from its rows, cells, spans and text, never as HTML.
    const htmlEnd = htmlTableEnd(lines, index);
    if (htmlEnd >= 0) {
      const parsed = parseHtmlTable(lines.slice(index, htmlEnd).join("\n"));
      index = htmlEnd;
      if (parsed) nodes.push(
        <div key={key++} className="markdown-table">
          <table>
            {parsed.caption && <caption>{parsed.caption}</caption>}
            <tbody>
              {parsed.rows.map((row, at) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: table rows have no identity beyond their place.
                <tr key={at}>{row.map((cell, column) => {
                  const Cell = cell.header ? "th" : "td";
                  // biome-ignore lint/suspicious/noArrayIndexKey: table cells have no identity beyond their place.
                  return <Cell key={column} colSpan={cell.colspan} rowSpan={cell.rowspan}>{inline(cell.markdown.replace(/\n\s*\n/gu, " "), `t${at}-${column}`)}</Cell>;
                })}</tr>
              ))}
            </tbody>
          </table>
        </div>);
      continue;
    }
    if (rule.test(line)) { nodes.push(<hr key={key++} />); index++; continue; }
    if (/^\s*>/u.test(line)) {
      const quoted: string[] = [];
      while (index < lines.length && /^\s*>/u.test(lines[index])) quoted.push(lines[index++].replace(/^\s*>\s?/u, ""));
      nodes.push(<blockquote key={key++}>{blocks(quoted)}</blockquote>);
      continue;
    }
    if (listMarker.test(line)) {
      const start = index;
      // A bullet after numbers, or numbers after bullets, at the same depth starts a new list.
      const kind = (marker: RegExpExecArray | null) => marker && marker[1].length <= indentOf(line) + 1 ? /\d/u.test(marker[2]) : null;
      const first = kind(listMarker.exec(line));
      while (index < lines.length && (index === start || kind(listMarker.exec(lines[index])) !== !first) && (listMarker.test(lines[index]) || (lines[index].trim() && /^\s+/u.test(lines[index]))
        || (!lines[index].trim() && index + 1 < lines.length && (listMarker.test(lines[index + 1]) || /^\s+\S/u.test(lines[index + 1]))))) index++;
      nodes.push(<Fragment key={key++}>{list(lines.slice(start, index))}</Fragment>);
      continue;
    }
    const paragraph: string[] = [];
    while (index < lines.length && lines[index].trim() && !fence.test(lines[index]) && !heading.test(lines[index])
      && !rule.test(lines[index]) && !/^\s*>/u.test(lines[index]) && !listMarker.test(lines[index])
      && !(paragraph.length && startsTable(lines, index)) && !(paragraph.length && htmlTableEnd(lines, index) >= 0)) paragraph.push(lines[index++].trim());
    nodes.push(<p key={key++}>{paragraph.flatMap((part, at) => at
      // biome-ignore lint/suspicious/noArrayIndexKey: a line break has no identity beyond its place.
      ? [<br key={`b${at}`} />, ...inline(part, `l${at}`)] : inline(part, `l${at}`))}</p>);
  }
  return nodes;
}

/** A list and the lists nested in it: items indented more than the first belong to the item above them. */
function list(lines: string[]): ReactNode {
  const items: Item[] = [];
  const base = listMarker.exec(lines[0])?.[1].length ?? 0;
  for (const line of lines) {
    const marker = listMarker.exec(line);
    if (marker && marker[1].length <= base + 1) {
      const number = Number.parseInt(marker[2], 10);
      items.push({ indent: marker[1].length, ordered: !Number.isNaN(number), start: Number.isNaN(number) ? 1 : number, lines: [marker[3]] });
    } else {
      items.at(-1)?.lines.push(line.slice(Math.min(base + 2, line.length - line.trimStart().length)));
    }
  }
  const ordered = items[0]?.ordered ?? false;
  const children = items.map((item, at) => {
    const [first, ...rest] = item.lines;
    const nested = rest.filter((line) => line.trim());
    // biome-ignore lint/suspicious/noArrayIndexKey: list items have no identity beyond their place.
    return <li key={at}>{inline(first)}{nested.length > 0 && blocks(nested)}</li>;
  });
  return ordered ? <ol start={items[0].start === 1 ? undefined : items[0].start}>{children}</ol> : <ul>{children}</ul>;
}

/** Spans: `code`, **bold**, __bold__, *italic*, _italic_, ~~struck~~ and [links](https://…). */
const span = /(`+)([^`]+?)\1|\*\*(.+?)\*\*|__(.+?)__|~~(.+?)~~|(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?!\w)|(?<![\w_])_(?!\s)(.+?)(?<!\s)_(?![\w])|\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/gu;

function inline(text: string, prefix = "i"): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  let key = 0;
  for (const match of text.matchAll(span)) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    const id = `${prefix}${key++}`;
    const [, , code, bold, boldAlt, struck, italic, italicAlt, label, href] = match;
    if (code !== undefined) nodes.push(<code key={id}>{code}</code>);
    else if (bold !== undefined || boldAlt !== undefined) nodes.push(<strong key={id}>{inline(bold ?? boldAlt, id)}</strong>);
    else if (struck !== undefined) nodes.push(<s key={id}>{inline(struck, id)}</s>);
    else if (italic !== undefined || italicAlt !== undefined) nodes.push(<em key={id}>{inline(italic ?? italicAlt, id)}</em>);
    else if (label !== undefined) {
      nodes.push(/^https?:\/\//iu.test(href) ? <a key={id} href={href} target="_blank" rel="noreferrer noopener">{inline(label, id)}</a>
        : <Fragment key={id}>{inline(label, id)}</Fragment>);
    }
    last = match.index + match[0].length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}
