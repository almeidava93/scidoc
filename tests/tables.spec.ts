import { spawnSync } from "node:child_process";
import { expect, type Page, test, type APIRequestContext } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { currentSchemaVersion, type ManuscriptSnapshot } from "../shared/manuscript.ts";
import { toolCommand } from "../server/tools.ts";

const pandocAvailable = spawnSync(toolCommand("pandoc"), ["--version"]).status === 0 || Boolean(process.env.SCIDOC_TEST_EXPORTS);
const tectonicAvailable = spawnSync(toolCommand("tectonic"), ["--version"]).status === 0;

const text = (value: string) => ({ type: "text", text: value });
const para = (...content: object[]) => ({ type: "paragraph", content });
const cell = (value: string, type = "tableCell") => ({ type, content: [para(text(value))] });
const row = (values: string[], type?: string) => ({ type: "tableRow", content: values.map((value) => cell(value, type)) });

function manuscript(): ManuscriptSnapshot {
  return {
    schemaVersion: currentSchemaVersion,
    citationStyle: "apa",
    metadata: { title: "Tables", authors: [], abstract: "", language: "en-US" },
    references: [],
    document: { type: "doc", content: [
      para(text("Readings follow.")),
      { type: "table", attrs: { id: "tbl-readings", caption: "Readings by site." }, content: [
        row(["Site", "Mean", "SD"], "tableHeader"),
        row(["North", "2.5", "0.4"]),
        row(["South", "3.1", "0.6"]),
        row(["East", "2.8", "0.5"]),
      ] },
      para(text("After the table.")),
    ] },
  };
}

async function open(page: Page, request: APIRequestContext, snapshot = manuscript()) {
  const current = await request.get("/api/manuscript");
  const saved = await request.put("/api/manuscript", { headers: { "If-Match": current.headers().etag }, data: snapshot });
  expect(saved.ok(), await saved.text()).toBe(true);
  // A recovery copy from another test would show a banner that moves the page as it opens.
  await request.delete("/api/recovery");
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto("/");
  return page.getByRole("textbox", { name: "Manuscript" });
}

/** The text of each row, cell by cell. */
async function rows(page: Page) {
  return page.locator(".ProseMirror table tr").evaluateAll((elements) =>
    elements.map((element) => [...element.querySelectorAll("td, th")].map((cell) => cell.textContent ?? "")));
}

test("moves, adds and deletes rows and columns from handles on the table", async ({ page, request }) => {
  const editor = await open(page, request);
  const table = editor.getByRole("table");

  // Hovering a cell shows a handle on its row's left edge and on its column's top edge.
  await table.getByRole("cell", { name: "South" }).hover();
  const rowHandle = page.getByRole("button", { name: "Row 3: drag to move, or click for options" });
  await expect(rowHandle).toBeVisible();
  await expect(page.getByRole("button", { name: "Column 1: drag to move, or click for options" })).toBeVisible();

  // Clicking the row handle selects the row and opens its options.
  await rowHandle.click();
  const rowMenu = page.getByRole("menu", { name: "Row 3 options" });
  await expect(rowMenu).toBeVisible();
  await expect(editor.locator(".selectedCell")).toHaveCount(3);
  await rowMenu.getByRole("menuitem", { name: "Move row up" }).click();
  expect((await rows(page)).map(([first]) => first)).toEqual(["Site", "South", "North", "East"]);

  // The header row stays first.
  await table.getByRole("cell", { name: "South" }).hover();
  await page.getByRole("button", { name: "Row 2: drag to move, or click for options" }).click();
  await expect(page.getByRole("menu", { name: "Row 2 options" }).getByRole("menuitem", { name: "Move row up" })).toHaveAttribute("aria-disabled", "true");
  await page.keyboard.press("Escape");

  // Dragging a row's handle moves it to where it is dropped, here below East.
  await table.getByRole("cell", { name: "North" }).hover();
  await page.getByRole("button", { name: "Row 3: drag to move, or click for options" }).hover();
  await page.mouse.down();
  await table.getByRole("cell", { name: "East" }).hover({ position: { x: 20, y: 30 } });
  await expect(page.locator(".table-drop")).toBeVisible();
  await page.mouse.up();
  expect((await rows(page)).map(([first]) => first)).toEqual(["Site", "South", "East", "North"]);

  // Dragging a column's handle moves the whole column.
  await table.getByRole("cell", { name: "2.5" }).hover();
  await page.getByRole("button", { name: "Column 2: drag to move, or click for options" }).hover();
  await page.mouse.down();
  await table.getByRole("columnheader", { name: "SD" }).hover({ position: { x: 150, y: 10 } });
  await page.mouse.up();
  expect((await rows(page))[0]).toEqual(["Site", "SD", "Mean"]);

  // A column's options insert and delete columns.
  await table.getByRole("cell", { name: "North" }).hover();
  await page.getByRole("button", { name: "Column 1: drag to move, or click for options" }).click();
  await page.getByRole("menu", { name: "Column 1 options" }).getByRole("menuitem", { name: "Insert column right" }).click();
  expect((await rows(page))[0]).toEqual(["Site", "", "SD", "Mean"]);
  await table.locator("tr").nth(1).locator("td").nth(1).hover();
  await page.getByRole("button", { name: "Column 2: drag to move, or click for options" }).click();
  await page.getByRole("menu", { name: "Column 2 options" }).getByRole("menuitem", { name: "Delete column" }).click();
  expect((await rows(page))[0]).toEqual(["Site", "SD", "Mean"]);

  // The bars below and beside the table add a row and a column.
  await table.getByRole("cell", { name: "North" }).hover();
  await page.getByRole("button", { name: "Add a row" }).click();
  await page.keyboard.insertText("West");
  expect((await rows(page)).map(([first]) => first)).toEqual(["Site", "South", "East", "North", "West"]);
  await table.getByRole("cell", { name: "West" }).hover();
  await page.getByRole("button", { name: "Add a column" }).click();
  await page.keyboard.insertText("n");
  expect((await rows(page))[0]).toEqual(["Site", "SD", "Mean", "n"]);
});

test("merges and splits cells from the cell button and the right-click menu", async ({ page, request }) => {
  const editor = await open(page, request);
  const table = editor.getByRole("table");

  // Select two cells by dragging across them, then merge them from the button in the corner of the cell.
  await table.getByRole("cell", { name: "North" }).hover({ position: { x: 40, y: 20 } });
  await page.mouse.down();
  await table.getByRole("cell", { name: "2.5" }).hover({ position: { x: 40, y: 20 } });
  await page.mouse.up();
  await expect(editor.locator(".selectedCell")).toHaveCount(2);
  await expect(page.getByRole("group", { name: "Table" }).getByRole("button", { name: "Merge cells" })).toBeEnabled();
  await page.getByRole("button", { name: "Cell options" }).click();
  await expect(editor.locator(".selectedCell")).toHaveCount(2);
  await expect(page.getByRole("menu", { name: "Cell options" }).getByRole("menuitem", { name: "Merge cells" })).not.toHaveAttribute("aria-disabled", "true");
  await page.getByRole("menu", { name: "Cell options" }).getByRole("menuitem", { name: "Merge cells" }).click();
  await expect(table.locator("td[colspan='2']")).toHaveText("North2.5");

  // The right-click menu splits it again.
  await table.locator("td[colspan='2']").click({ button: "right" });
  const menu = page.getByRole("menu", { name: "Editing actions" });
  await expect(menu.getByRole("menuitem", { name: "Merge cells" })).toHaveAttribute("aria-disabled", "true");
  await menu.getByRole("menuitem", { name: "Split cell" }).click();
  await expect(table.locator("td[colspan='2']")).toHaveCount(0);
  await expect(table.locator("tr").nth(1).locator("td")).toHaveCount(3);
});

test("edits the caption on the line above the table and keeps the toolbar on screen", async ({ page, request }) => {
  const editor = await open(page, request);
  const caption = editor.getByRole("textbox", { name: "Table 1 caption" });
  await expect(editor.locator(".table-label")).toHaveText("Table 1.");
  await expect(caption).toHaveValue("Readings by site.");
  await caption.fill("Mean readings by site, in millivolts.");
  // Enter goes to the first cell, since a caption is one line of text.
  await caption.press("Enter");
  await expect(editor).toBeFocused();
  await page.keyboard.insertText("Station ");
  await expect(editor.getByRole("table").getByRole("columnheader").first()).toHaveText("Station Site");
  await expect(editor.getByRole("table")).toHaveAttribute("data-caption", "Mean readings by site, in millivolts.");
  // Undo in the editor also undoes caption changes.
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByText("All changes saved", { exact: true })).toBeVisible();
  const saved = await (await request.get("/api/manuscript")).json();
  expect(saved.document.content[1].attrs.caption).toBe("Mean readings by site, in millivolts.");

  // The table toolbar fits on one line, even in a narrow window, without scrolling.
  for (const width of [1400, 900]) {
    await page.setViewportSize({ width, height: 900 });
    const toolbar = page.getByRole("group", { name: "Table" });
    await expect(toolbar).toBeVisible();
    const fits = await toolbar.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return box.right <= window.innerWidth && element.scrollWidth <= element.clientWidth + 1;
    });
    expect(fits).toBe(true);
    for (const name of ["Insert row above", "Merge cells", "Header row", "Delete table"]) {
      await expect(toolbar.getByRole("button", { name })).toBeInViewport();
      await expect(toolbar.getByRole("button", { name })).toHaveAttribute("title", name);
    }
  }
  await page.setViewportSize({ width: 1400, height: 900 });
  await editor.getByRole("table").getByRole("cell", { name: "North" }).hover();
  await page.screenshot({ path: "test-results/tables-editor.png" });
});

test("resizes columns by dragging their borders and keeps the widths in the exports", async ({ page, request }) => {
  test.setTimeout(120_000);
  const editor = await open(page, request);
  const table = editor.getByRole("table");
  const widths = () => table.locator("tr").first().locator("th").evaluateAll((cells) => cells.map((cell) => cell.getBoundingClientRect().width));
  const tableWidth = async () => (await table.boundingBox())?.width ?? 0;
  await expect(table.locator("tr").first().locator("th")).toHaveCount(3);
  const before = await widths();
  const fullWidth = await tableWidth();
  // The columns start equal.
  expect(Math.abs(before[0] - before[1])).toBeLessThan(2);

  // Drag the border between the first two columns to the right.
  const site = await table.getByRole("columnheader", { name: "Site" }).boundingBox();
  if (!site) throw new Error("The table has no layout.");
  const y = site.y + site.height / 2;
  await page.mouse.move(site.x + site.width - 2, y);
  await expect(editor).toHaveClass(/resize-cursor/u);
  await page.mouse.down();
  await page.mouse.move(site.x + site.width + 80, y, { steps: 8 });
  await page.mouse.up();
  const after = await widths();
  expect(after[0]).toBeGreaterThan(before[0] + 50);
  // The column to its right gives up the room, the last keeps its width, and the table still spans the page.
  expect(after[1]).toBeLessThan(before[1] - 50);
  expect(Math.abs(after[2] - before[2])).toBeLessThan(3);
  expect(Math.abs(await tableWidth() - fullWidth)).toBeLessThan(3);

  // A column added afterwards takes the average width, and the table still fits the page.
  await table.getByRole("cell", { name: "North" }).hover();
  await page.getByRole("button", { name: "Add a column" }).click();
  await expect(table.locator("tr").first().locator("th")).toHaveCount(4);
  expect(Math.abs(await tableWidth() - fullWidth)).toBeLessThan(3);
  const added = await widths();
  expect(Math.abs(added[3] - (added[0] + added[1] + added[2]) / 3)).toBeLessThan(3);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(table.locator("tr").first().locator("th")).toHaveCount(3);

  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByText("All changes saved", { exact: true })).toBeVisible();
  const saved = await (await request.get("/api/manuscript")).json();
  const header = saved.document.content[1].content[0].content.map((cell: { attrs: { colwidth: number[] } }) => cell.attrs.colwidth[0]);
  const total = header.reduce((sum: number, width: number) => sum + width, 0);
  const shares = header.map((width: number) => width / total);
  expect(shares[0]).toBeGreaterThan(0.4);

  // The exports give each column the same share of the text width.
  test.skip(!pandocAvailable, "Requires Pandoc.");
  const latex = await request.post("/api/export?format=latex");
  const tex = strFromU8(unzipSync(await latex.body())["main.tex"]);
  expect(tex).toContain(`\\real{${shares[0].toFixed(4)}}`);
  const word = strFromU8(unzipSync(await (await request.post("/api/export?format=docx")).body())["word/document.xml"]);
  const grid = [...(/<w:tblGrid>([\s\S]*?)<\/w:tblGrid>/u.exec(word)?.[1] ?? "").matchAll(/w:w="(\d+)"/gu)].map((match) => Number(match[1]));
  const gridTotal = grid.reduce((sum, width) => sum + width, 0);
  expect(Math.abs(grid[0] / gridTotal - shares[0])).toBeLessThan(0.01);
});

test("writes between two tables from the arrow keys or a click", async ({ page, request }) => {
  const table = (id: string, first: string) => ({ type: "table", attrs: { id, caption: `Caption ${id}.` }, content: [row(["A", "B"], "tableHeader"), row([first, "2"])] });
  const snapshot = manuscript();
  snapshot.document = { type: "doc", content: [para(text("Before.")), table("one", "Last"), table("two", "First"), para(text("After."))] };
  const editor = await open(page, request, snapshot);
  const tables = editor.getByRole("table");
  await expect(tables).toHaveCount(2);
  const blocks = () => editor.evaluate((element) => [...element.children].filter((child) => !child.classList.contains("ProseMirror-gapcursor"))
    .map((child) => child.matches(".tableWrapper") ? "table" : child.textContent));
  const gapCursor = editor.locator(".ProseMirror-gapcursor");
  // The cursor is a line drawn by an empty element, which Playwright never counts as visible.
  const showsGap = async () => {
    await expect(gapCursor).toHaveCount(1);
    expect(await gapCursor.evaluate((element) => getComputedStyle(element).display)).toBe("block");
  };

  // Down from the first table's last row stops between the tables, shown as a line across the page.
  await tables.nth(0).getByRole("cell", { name: "Last" }).click();
  await page.keyboard.press("ArrowDown");
  await showsGap();
  const line = await gapCursor.evaluate((element) => getComputedStyle(element, "::after").width);
  expect(Number.parseFloat(line)).toBeGreaterThan(300);
  await page.keyboard.type("Between.");
  await expect.poll(blocks).toEqual(["Before.", "table", "Between.", "table", "After."]);

  // Up from the second table's first row stops above it; Enter starts an empty paragraph there.
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(blocks).toEqual(["Before.", "table", "table", "After."]);
  await tables.nth(1).getByRole("columnheader", { name: "A" }).click();
  await page.keyboard.press("ArrowUp");
  await showsGap();
  await page.keyboard.press("Enter");
  await page.keyboard.type("Typed after Enter.");
  await expect.poll(blocks).toEqual(["Before.", "table", "Typed after Enter.", "table", "After."]);

  // A click in the space between the tables puts the cursor there.
  await page.keyboard.press("ControlOrMeta+z");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(blocks).toEqual(["Before.", "table", "table", "After."]);
  const first = await tables.nth(0).boundingBox();
  const caption = await editor.locator(".table-caption").nth(1).boundingBox();
  if (!first || !caption) throw new Error("The tables have no layout.");
  await page.mouse.click(first.x + first.width / 2, (first.y + first.height + caption.y) / 2 + 6);
  await showsGap();
  await page.keyboard.type("Clicked.");
  await expect.poll(blocks).toEqual(["Before.", "table", "Clicked.", "table", "After."]);

  // Moving within a table, and from a table to the paragraph after it, works as before.
  await tables.nth(1).getByRole("columnheader", { name: "A" }).click();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.type("!");
  await expect(editor.getByText("!After.")).toBeVisible();
  await expect(gapCursor).toHaveCount(0);
});

const merged = (content: object[], attrs: object = {}, type = "tableCell") => ({ type, attrs, content: [para(...content)] });

/** A table with merged cells, a citation, maths and bold text, and one with a list in a cell. */
function exportManuscript(): ManuscriptSnapshot {
  const snapshot = manuscript();
  snapshot.references = [{ id: "chen2021", type: "article-journal", title: "Sampling Strategies for Bench Calibration", author: [{ given: "Mira", family: "Chen" }], issued: { "date-parts": [[2021]] } }];
  snapshot.document.content?.push(
    { type: "table", attrs: { id: "tbl-offsets", caption: "Calibration offsets by protocol." }, content: [
      row(["Protocol", "Site", "Offset", "Source"], "tableHeader"),
      { type: "tableRow", content: [merged([text("Reference")], { rowspan: 2 }), merged([text("North")]),
        merged([{ type: "inlineMath", attrs: { latex: String.raw`0.12 \pm 0.03` } }]), merged([{ type: "citation", attrs: { items: [{ referenceId: "chen2021" }] } }], { rowspan: 2 })] },
      { type: "tableRow", content: [merged([text("South")]), merged([text("0.18")])] },
      { type: "tableRow", content: [merged([{ type: "text", text: "Cross-check", marks: [{ type: "bold" }] }]), merged([text("All sites pooled")], { colspan: 2 }), merged([text("This study")])] },
    ] },
    { type: "table", attrs: { id: "tbl-steps", caption: "Steps." }, content: [
      row(["Step"], "tableHeader"),
      { type: "tableRow", content: [{ type: "tableCell", content: [{ type: "bulletList", content: [
        { type: "listItem", content: [para(text("Warm up"))] }, { type: "listItem", content: [para(text("Zero"))] },
      ] }] }] },
    ] },
  );
  return snapshot;
}

test("exports tables with a clear grid, a bold header row and bold numbered captions", async ({ request }) => {
  test.skip(!pandocAvailable, "Requires Pandoc.");
  test.setTimeout(180_000);
  const current = await request.get("/api/manuscript");
  expect((await request.put("/api/manuscript", { headers: { "If-Match": current.headers().etag }, data: exportManuscript() })).ok()).toBe(true);

  // LaTeX: full-width columns with rules around every cell, a bold and shaded header row repeated on each
  // page, and merged cells, with the cells' citations and maths kept.
  const latex = await request.post("/api/export?format=latex");
  expect(latex.ok(), latex.ok() ? undefined : await latex.text()).toBe(true);
  const tex = strFromU8(unzipSync(await latex.body())["main.tex"]);
  expect(tex).toContain(String.raw`\usepackage{multirow}`);
  expect(tex).toContain(String.raw`\usepackage{colortbl}`);
  expect(tex).toContain(String.raw`\begin{longtable}{|>{\raggedright\arraybackslash}p{(\linewidth - 6\tabcolsep - 4\arrayrulewidth) * \real{0.3333}}|`);
  // Pandoc wraps long lines, so words may be split by a line break.
  expect(tex).toMatch(/\\caption\{Readings\s+by\s+site\.\}\\label\{scidoc-target-tbl-readings\}\\tabularnewline\s+\\hline/u);
  expect(tex).toMatch(/\\ifdefined\\scidoctableheader\\scidoctableheader\\fi\s+\\bfseries\s+Site\s+&\s+\\bfseries\s+Mean\s+&\s+\\bfseries\s+SD\s+\\tabularnewline\s+\\hline\s+\\endfirsthead/u);
  expect(tex).toContain(String.raw`\multirow{2}{=}{Reference}`);
  expect(tex).toContain(String.raw`\multirow{2}{=}{\autocite{chen2021}}`);
  expect(tex).toContain(String.raw`\(0.12 \pm 0.03\)`);
  expect(tex).toMatch(/\\tabularnewline \\cline\{2-3\}/u);
  expect(tex).toMatch(/\\multicolumn\{2\}\{>\{\\raggedright\\arraybackslash\}p\{[^\n]*\+ 2\\tabcolsep \+ 1\\arrayrulewidth\}\|\}\{All\s+sites pooled\}/u);
  expect(tex).toContain(String.raw`\textbf{Cross-check}`);
  // A cell holding a list keeps Pandoc's own table, which can hold blocks.
  expect(tex).toMatch(/\\caption\{Steps\.\}/u);
  expect(tex).toContain("Warm up");

  // Word: the house table style draws every border and shades the header row; cells use compact table text;
  // the caption's "Table 1." is bold, and the table spans the text width.
  const word = await request.post("/api/export?format=docx");
  expect(word.ok(), word.ok() ? undefined : await word.text()).toBe(true);
  const members = unzipSync(await word.body());
  const styles = strFromU8(members["word/styles.xml"]);
  const tableStyle = /<w:style\b[^>]*w:styleId="Table"[^>]*>[\s\S]*?<\/w:style>/u.exec(styles)?.[0] ?? "";
  for (const side of ["top", "left", "bottom", "right", "insideH", "insideV"]) expect(tableStyle).toContain(`<w:${side} w:val="single"`);
  expect(tableStyle).toMatch(/<w:tblStylePr w:type="firstRow"><w:rPr><w:b \/>[\s\S]*<w:shd /u);
  const xml = strFromU8(members["word/document.xml"]);
  expect(xml).toContain('<w:tblW w:type="pct" w:w="5000" />');
  expect(xml).toContain('<w:pStyle w:val="TableText" />');
  expect(xml).not.toMatch(/<w:tbl>(?:(?!<\/w:tbl>)[\s\S])*w:val="BodyText"/u);
  expect(xml).toMatch(/<w:pStyle w:val="TableCaption" \/><\/w:pPr><w:r><w:rPr><w:b \/><w:bCs \/><\/w:rPr><w:t xml:space="preserve">Table <\/w:t><\/w:r>/u);
  expect(xml).toMatch(/<w:r><w:rPr><w:b \/><w:bCs \/><\/w:rPr><w:t>\.<\/w:t><\/w:r><w:r><w:t xml:space="preserve"> Readings by site\./u);
  expect(xml).toContain('<w:gridSpan w:val="2" />');
  expect(xml).toContain('<w:vMerge w:val="restart" />');

  if (tectonicAvailable) {
    const pdf = await request.post("/api/export?format=pdf", { timeout: 150_000 });
    expect(pdf.ok(), pdf.ok() ? undefined : await pdf.text()).toBe(true);
  }
});
