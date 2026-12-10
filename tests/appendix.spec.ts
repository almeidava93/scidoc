import { spawnSync } from "node:child_process";
import { copyFile, mkdir, rm } from "node:fs/promises";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { currentSchemaVersion, type ManuscriptSnapshot } from "../shared/manuscript.ts";
import { bibliographyBeforeAppendix } from "../server/export.ts";
import { latexBibliographyMarker } from "../server/pandoc.ts";
import { toolCommand } from "../server/tools.ts";

const workspace = ".scidoc/test-workspace";
const pandocAvailable = spawnSync(toolCommand("pandoc"), ["--version"]).status === 0;
const tectonicAvailable = spawnSync(toolCommand("tectonic"), ["--version"]).status === 0;

const text = (value: string) => ({ type: "text", text: value });
const para = (...content: object[]) => ({ type: "paragraph", content });
const heading = (id: string, level: number, value: string) => ({ type: "heading", attrs: { id, level }, content: [text(value)] });
const link = (targetId: string) => ({ type: "crossReference", attrs: { targetId } });
const cite = (referenceId: string) => ({ type: "citation", attrs: { items: [{ referenceId }] } });
const table = (id: string, caption: string) => ({ type: "table", attrs: { id, caption }, content: [
  { type: "tableRow", content: [{ type: "tableHeader", content: [para(text("Site"))] }, { type: "tableHeader", content: [para(text("Mean"))] }] },
  { type: "tableRow", content: [{ type: "tableCell", content: [para(text("North"))] }, { type: "tableCell", content: [para(text("2.5"))] }] },
] });
const figure = (id: string, caption: string) => ({ type: "figure", attrs: { id, data: { asset: "figures/calibration.png", alt: caption, caption } } });
const equation = (id: string, latex: string) => ({ type: "equation", attrs: { id }, content: [text(latex)] });

function manuscript(): ManuscriptSnapshot {
  return {
    schemaVersion: currentSchemaVersion,
    citationStyle: "vancouver",
    metadata: { title: "Appendix study", authors: [], abstract: "", language: "en-US" },
    references: [
      { id: "chen2021", type: "article-journal", title: "Sampling Strategies for Bench Calibration", author: [{ given: "Mira", family: "Chen" }], issued: { "date-parts": [[2021]] } },
      { id: "silva2023", type: "article-journal", title: "Comparing Repeated Measurements Across Protocols", author: [{ given: "Rafael", family: "Silva" }], issued: { "date-parts": [[2023]] } },
    ],
    document: { type: "doc", content: [
      heading("sec-methods", 1, "Methods"),
      para(text("We follow "), cite("chen2021"), text(". Details are in "), link("app-sensitivity"), text(", "), link("app-sites"),
        text(", "), link("tbl-sites"), text(", "), link("fig-extra"), text(" and "), link("eq-extra"), text(".")),
      table("tbl-main", "Main results."),
      figure("fig-main", "Main figure"),
      equation("eq-main", "y = a + b x"),
      { type: "appendix", attrs: { title: "Supplementary material" } },
      heading("app-sensitivity", 1, "Sensitivity analysis"),
      para(text("The sensitivity analysis repeats the model "), cite("silva2023"), text(" and refers back to "), link("tbl-main"), text(".")),
      heading("app-sites", 2, "Sites"),
      table("tbl-sites", "Readings by site."),
      figure("fig-extra", "Extra readings"),
      heading("app-code", 1, "Code"),
      equation("eq-extra", "z = \\frac{x - \\mu}{\\sigma}"),
      table("tbl-code", "Software versions."),
    ] },
  };
}

async function save(request: APIRequestContext, snapshot: ManuscriptSnapshot) {
  const current = await request.get("/api/manuscript");
  const response = await request.put("/api/manuscript", { headers: { "If-Match": current.headers().etag }, data: snapshot });
  expect(response.ok(), await response.text()).toBe(true);
}

test("starts an appendix with lettered sections and numbers", async ({ page, request }) => {
  const snapshot = manuscript();
  // Without the appendix: the body ends with its table, figure and equation.
  snapshot.document.content = snapshot.document.content?.slice(0, 5);
  snapshot.document.content?.splice(1, 1, para(text("See the body.")));
  await save(request, snapshot);
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  const outline = page.getByRole("navigation", { name: "Manuscript outline" });

  // Insert → Appendix starts it after the paragraph holding the cursor, with a first appendix heading to type in.
  await editor.getByText("See the body.").click();
  await page.getByRole("menuitem", { name: "Insert", exact: true }).click();
  await page.getByRole("menuitem", { name: "Appendix" }).click();
  await page.keyboard.insertText("Sensitivity analysis");
  await expect(editor.getByRole("heading", { name: "A Sensitivity analysis" })).toBeVisible();
  await expect(editor.locator(".appendix-break")).toContainText("Sections below are lettered A, B, C.");
  // The body's table now follows the appendix, so it is numbered A1.
  await expect(editor.getByRole("textbox", { name: "Table A1 caption" })).toHaveValue("Main results.");
  await expect(editor.getByText("Figure A1", { exact: true })).toBeVisible();
  await expect(editor.getByText("Equation A1", { exact: true })).toBeVisible();
  await expect(outline.locator(".outline-appendix")).toHaveText("Appendix");
  await expect(outline.getByRole("link", { name: "A Sensitivity analysis" })).toBeVisible();
  await expect(outline.getByRole("link", { name: "1 Methods" })).toBeVisible();
  // Sections don't move across the start of the appendix (disabled move buttons are hidden).
  await expect(outline.locator("button[aria-label='Move Methods down']")).toBeDisabled();
  await expect(outline.locator("button[aria-label='Move Sensitivity analysis up']")).toBeDisabled();

  // One appendix per manuscript: Insert → Appendix selects the existing one.
  await expect(page.getByRole("menuitem", { name: "Insert", exact: true })).toBeVisible();
  await page.getByRole("menuitem", { name: "Insert", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Appendix" })).toHaveAccessibleDescription("Already in this manuscript: go to it");
  await page.getByRole("menuitem", { name: "Appendix" }).click();
  await expect(editor.locator(".appendix-break")).toHaveClass(/ProseMirror-selectednode/u);
  await expect(editor.locator(".appendix-break")).toHaveCount(1);

  // The title is editable, and saved.
  const title = editor.getByRole("textbox", { name: "Appendix title" });
  await expect(title).toHaveValue("Appendix");
  await title.fill("Supplementary material");
  await title.press("Enter");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("All changes saved", { exact: true })).toBeVisible();
  const saved = await (await request.get("/api/manuscript")).json();
  expect(saved.document.content.map((block: { type: string }) => block.type))
    .toEqual(["heading", "paragraph", "appendix", "heading", "table", "figure", "equation", "paragraph"]);
  expect(saved.document.content[2].attrs.title).toBe("Supplementary material");
  await page.reload();
  await expect(editor.getByRole("textbox", { name: "Appendix title" })).toHaveValue("Supplementary material");
  await expect(editor.getByRole("heading", { name: "A Sensitivity analysis" })).toBeVisible();
});

test("shows the bibliography before the appendix, as the exports do", async ({ page, request }) => {
  await save(request, manuscript());
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  const bibliography = page.getByRole("region", { name: "Bibliography" });
  await expect(bibliography).toContainText("Sampling Strategies for Bench Calibration");
  const before = await bibliography.evaluate((section) => {
    const divider = document.querySelector(".appendix-break");
    return Boolean(divider && section.compareDocumentPosition(divider) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  expect(before).toBe(true);
  // The outline takes you to the appendix heading, not the bibliography.
  await page.getByRole("navigation", { name: "Manuscript outline" }).getByRole("link", { name: "B Code" }).click();
  await expect(editor.getByRole("heading", { name: "B Code" })).toBeInViewport();
  // Removing the appendix puts the bibliography back at the end.
  await editor.locator(".appendix-break").click({ position: { x: 5, y: 60 } });
  await page.keyboard.press("Delete");
  await expect(editor.locator(".appendix-break")).toHaveCount(0);
  await expect(bibliography).toBeVisible();
  expect(await bibliography.evaluate((section) => section.closest(".ProseMirror") === null)).toBe(true);
});

test("rejects a second appendix or one inside other content", async ({ request }) => {
  const current = await request.get("/api/manuscript");
  for (const content of [
    [para(text("Body.")), { type: "appendix" }, para(text("A.")), { type: "appendix" }, para(text("B."))],
    [{ type: "blockquote", content: [para(text("Quote.")), { type: "appendix" }] }],
    [{ type: "appendix" }, para(text("Appendix first."))],
  ]) {
    const snapshot = manuscript();
    snapshot.document = { type: "doc", content };
    const response = await request.put("/api/manuscript", { headers: { "If-Match": current.headers().etag }, data: snapshot });
    expect(response.status()).toBe(422);
  }
});

test("moves the LaTeX bibliography to the start of the appendix", () => {
  const latex = [
    "\\section{Methods}", latexBibliographyMarker, "\\clearpage", "\\section*{Appendix}", "Text.", "",
    "\\renewcommand\\refname{References}", "  \\bibliography{references}", "\\printbibliography[title=References]", "", "\\end{document}", "",
  ].join("\n");
  const moved = bibliographyBeforeAppendix(latex);
  expect(moved).toBe([
    "\\section{Methods}", "\\renewcommand\\refname{References}", "\\bibliography{references}", "\\printbibliography[title=References]",
    "\\clearpage", "\\section*{Appendix}", "Text.", "", "", "\\end{document}", "",
  ].join("\n"));
  expect(bibliographyBeforeAppendix("\\section{Methods}\n\\printbibliography\n")).toBe("\\section{Methods}\n\\printbibliography\n");
});

test("exports an appendix with lettered sections, tables, figures, equations and citations", async ({ request }) => {
  test.skip(!pandocAvailable && !process.env.SCIDOC_TEST_EXPORTS, "Requires Pandoc.");
  test.setTimeout(150_000);
  await mkdir(`${workspace}/figures`, { recursive: true });
  await copyFile("fixtures/export/figures/calibration.png", `${workspace}/figures/calibration.png`);
  try {
    await save(request, manuscript());

    const docxResponse = await request.post("/api/export?format=docx");
    expect(docxResponse.ok(), docxResponse.ok() ? undefined : await docxResponse.text()).toBe(true);
    const xml = strFromU8(unzipSync(await docxResponse.body())["word/document.xml"]);
    const plain = xml.replace(/<w:instrText[^>]*>[^<]*<\/w:instrText>/gu, "").replace(/<[^>]+>/gu, "");
    // References, then a page break, then the appendix with its own title.
    const references = plain.indexOf("Sampling Strategies for Bench Calibration");
    const appendix = plain.indexOf("Supplementary material");
    expect(references).toBeGreaterThan(plain.indexOf("Main figure"));
    expect(plain.slice(plain.indexOf("Main figure"), references)).toContain("References");
    expect(plain.match(/References/gu)).toHaveLength(1);
    expect(appendix).toBeGreaterThan(references);
    expect(plain.indexOf("Comparing Repeated Measurements Across Protocols")).toBeLessThan(appendix);
    expect(xml.slice(xml.indexOf("Sampling Strategies"), xml.indexOf("Supplementary material"))).toContain('<w:br w:type="page" />');
    // Lettered appendices and A1-style numbers, as Word fields.
    expect(xml).toContain("SEQ Appendix \\* ALPHABETIC");
    expect(xml).toContain("SEQ TableA");
    expect(xml).toContain("SEQ FigureA");
    expect(xml).toContain("SEQ EquationB");
    expect(xml).toContain("SEQ TableB");
    expect(plain).toMatch(/A\s*Sensitivity analysis/u);
    expect(plain).toMatch(/A\.1\s*Sites/u);
    expect(plain).toMatch(/B\s*Code/u);
    expect(plain).toContain("Table A1. Readings by site.");
    expect(plain).toContain("Figure A1. Extra readings");
    expect(plain).toContain("Equation B1");
    expect(plain).toContain("Table B1. Software versions.");
    expect(plain).toContain("Table 1. Main results.");
    // Cross-references into and out of the appendix.
    expect(plain).toContain("Details are in Appendix A, Section A.1, Table A1, Figure A1 and Equation B1.");
    expect(plain).toContain("refers back to Table 1.");

    const latexResponse = await request.post("/api/export?format=latex");
    expect(latexResponse.ok(), latexResponse.ok() ? undefined : await latexResponse.text()).toBe(true);
    const source = strFromU8(unzipSync(await latexResponse.body())["main.tex"]);
    const bibliography = source.indexOf("\\printbibliography");
    const start = source.indexOf("Supplementary material");
    expect(bibliography).toBeGreaterThan(0);
    expect(bibliography).toBeLessThan(start);
    expect(source.match(/\\printbibliography/gu)).toHaveLength(1);
    expect(source.slice(bibliography, start)).toContain("\\clearpage");
    expect(source).toContain("\\section*{Supplementary material}");
    expect(source).toContain("A Sensitivity analysis");
    expect(source).toContain("A.1 Sites");
    expect(source).toContain("B Code");
    expect(source).toContain("\\setcounter{table}{0}\\renewcommand{\\thetable}{A\\arabic{table}}\\def\\theHtable{appendix.A.\\arabic{table}}");
    expect(source).toContain("\\setcounter{figure}{0}\\renewcommand{\\thefigure}{A\\arabic{figure}}");
    expect(source).toContain("\\renewcommand{\\thetable}{B\\arabic{table}}");
    expect(source).toContain("Equation B1");
    expect(source).toContain("\\autocite{silva2023}");

    if (tectonicAvailable || process.env.SCIDOC_TEST_EXPORTS) {
      const pdfResponse = await request.post("/api/export?format=pdf", { timeout: 125_000 });
      expect(pdfResponse.ok(), pdfResponse.ok() ? undefined : await pdfResponse.text()).toBe(true);
      expect((await pdfResponse.body()).subarray(0, 5).toString()).toBe("%PDF-");
    }
  } finally {
    await rm(`${workspace}/figures/calibration.png`, { force: true });
  }
});
