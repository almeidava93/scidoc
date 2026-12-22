import { spawnSync } from "node:child_process";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { currentSchemaVersion, newManuscript } from "../shared/manuscript.ts";
import { toolCommand } from "../server/tools.ts";
import { moreTools, openMenu } from "./shell.ts";

const workspace = ".scidoc/test-workspace";
const pandocAvailable = spawnSync(toolCommand("pandoc"), ["--version"]).status === 0;
const tectonicAvailable = spawnSync(toolCommand("tectonic"), ["--version"]).status === 0;

test.beforeEach(async ({ request }) => {
  const response = await request.get("/api/manuscript");
  expect(response.ok()).toBe(true);
  const reset = await request.put("/api/manuscript", { headers: { "If-Match": response.headers().etag }, data: newManuscript() });
  expect(reset.ok()).toBe(true);
});

test("opens a manuscript saved with schema version 1 and upgrades it on save", async ({ page }) => {
  const v1 = {
    schemaVersion: 1,
    metadata: { title: "An older manuscript", authors: ["Mira Chen"], abstract: "" },
    document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Written before schema 2." }] }] },
    references: [],
  };
  await writeFile(`${workspace}/manuscript.json`, `${JSON.stringify(v1, null, 2)}\n`);

  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await expect(editor).toHaveText("Written before schema 2.");
  await expect(page.getByRole("textbox", { name: "Title", exact: true })).toHaveValue("An older manuscript");
  await expect(page.locator("article.page")).toHaveAttribute("lang", "en-US");

  await editor.press("End");
  await page.keyboard.type(" Edited later.");
  await expect(page.getByText("All changes saved", { exact: true })).toBeVisible();
  const saved = JSON.parse(await readFile(`${workspace}/manuscript.json`, "utf8"));
  expect(saved.schemaVersion).toBe(currentSchemaVersion);
  expect(saved.metadata).toEqual({ title: "An older manuscript", authors: [{ name: "Mira Chen", affiliations: [] }], abstract: "", language: "en-US" });
});

test("writes superscript, subscript, inline math, and footnotes", async ({ page, request }) => {
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await editor.click();
  await page.keyboard.type("Area in m");
  await page.keyboard.press("ControlOrMeta+.");
  await page.keyboard.type("2");
  await page.keyboard.press("ControlOrMeta+.");
  await page.keyboard.type(" and CO");
  await page.keyboard.press("ControlOrMeta+,");
  await page.keyboard.type("2");
  await page.keyboard.press("ControlOrMeta+,");
  await page.keyboard.type(" levels, with $x^2$");
  await expect(editor.locator("sup")).toHaveText("2");
  await expect(editor.locator("sub")).toHaveText("2");
  const math = editor.locator(".inline-math");
  await expect(math.locator(".katex")).toBeVisible();
  await expect(math).toHaveAttribute("data-inline-math", "x^2");

  await page.keyboard.type("more text");
  await page.keyboard.press("ControlOrMeta+Alt+f");
  await page.keyboard.type("Measured at noon.");
  await expect(editor.locator(".footnote")).toHaveText("Measured at noon.");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.type(" After the note.");
  await expect(editor).toContainText("After the note.");
  await expect(editor.locator(".footnote")).toHaveText("Measured at noon.");

  await math.locator(".katex-html").click();
  const dialog = page.getByRole("dialog", { name: "Edit inline math" });
  await dialog.getByLabel("LaTeX").fill("y_i");
  await expect(dialog.getByLabel("Preview").locator(".katex")).toBeVisible();
  await dialog.getByRole("button", { name: "Apply" }).click();
  await expect(math).toHaveAttribute("data-inline-math", "y_i");

  await openMenu(page, "Tools");
  await page.getByRole("menuitem", { name: "Document language…" }).click();
  await page.getByRole("dialog", { name: "Document language" }).getByRole("button", { name: /Portuguese \(Brazil\)/u }).click();
  await expect(page.locator("article.page")).toHaveAttribute("lang", "pt-BR");
  await expect(page.getByText("All changes saved", { exact: true })).toBeVisible();

  const saved = await (await request.get("/api/manuscript")).json();
  expect(saved.metadata.language).toBe("pt-BR");
  const json = JSON.stringify(saved.document);
  expect(json).toContain('"type":"superscript"');
  expect(json).toContain('"type":"subscript"');
  expect(json).toContain('"type":"inlineMath","attrs":{"latex":"y_i"}');
  expect(json).toContain('"type":"footnote","content":[{"type":"text","text":"Measured at noon."}]');
});

test("exports the schema 2 content to Word and LaTeX", async ({ request }) => {
  test.skip(!pandocAvailable && !process.env.SCIDOC_TEST_EXPORTS, "Requires Pandoc.");
  await mkdir(`${workspace}/figures`, { recursive: true });
  await copyFile("fixtures/export/figures/calibration.png", `${workspace}/figures/calibration.png`);
  const snapshot = newManuscript();
  snapshot.metadata = { title: "Schema two", authors: [], abstract: "", language: "pt-BR" };
  const text = (value: string, marks?: { type: string }[]) => ({ type: "text", text: value, ...(marks && { marks }) });
  snapshot.document = { type: "doc", content: [
    { type: "paragraph", content: [
      text("Area in m"), text("2", [{ type: "superscript" }]), text(" of CO"), text("2", [{ type: "subscript" }]),
      text(" where "), { type: "inlineMath", attrs: { latex: "x^2 + 1" } }, text(" holds."),
      { type: "footnote", content: [text("Measured at noon.")] },
    ] },
    { type: "figure", attrs: { id: "fig-half", data: { asset: "figures/calibration.png", alt: "Calibration", caption: "Half width", width: 50 } } },
  ] };
  const current = await request.get("/api/manuscript");
  expect((await request.put("/api/manuscript", { headers: { "If-Match": current.headers().etag }, data: snapshot })).ok()).toBe(true);

  const word = await request.post("/api/export?format=docx");
  expect(word.ok(), word.ok() ? undefined : await word.text()).toBe(true);
  const docx = unzipSync(await word.body());
  const body = strFromU8(docx["word/document.xml"]);
  expect(body).toContain('<w:vertAlign w:val="superscript" />');
  expect(body).toContain('<w:vertAlign w:val="subscript" />');
  expect(body).toContain("<m:oMath>");
  expect(body).toContain("w:footnoteReference");
  expect(strFromU8(docx["word/footnotes.xml"])).toContain("Measured at noon.");
  expect(strFromU8(docx["word/styles.xml"])).toContain('w:val="pt-BR"');

  const latex = await request.post("/api/export?format=latex");
  expect(latex.ok(), latex.ok() ? undefined : await latex.text()).toBe(true);
  const tex = strFromU8(unzipSync(await latex.body())["main.tex"]);
  expect(tex).toContain("\\textsuperscript{2}");
  expect(tex).toContain("\\textsubscript{2}");
  expect(tex).toContain("\\(x^2 + 1\\)");
  expect(tex).toMatch(/\\footnote\{\s*Measured at noon\.\s*\}/u);
  expect(tex).toMatch(/width=0\.5\\(?:linewidth|textwidth)/u);
  expect(tex).toMatch(/brazil/u);

  if (tectonicAvailable || process.env.SCIDOC_TEST_EXPORTS) {
    const pdf = await request.post("/api/export?format=pdf", { timeout: 125_000 });
    expect(pdf.ok(), pdf.ok() ? undefined : await pdf.text()).toBe(true);
    expect((await pdf.body()).subarray(0, 5).toString()).toBe("%PDF-");
  }
});

test("keeps footnote text inside the note when it is inserted in one piece", async ({ page }) => {
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await editor.fill("Results");
  await editor.press("End");
  await moreTools(page);
  await page.getByRole("button", { name: "Footnote", exact: true }).click();
  await expect(editor.locator(".footnote")).toHaveText("Footnote text");
  // Autocorrect, dictation, and some keyboards replace the selected placeholder in a single input.
  await page.keyboard.insertText("Draft note");
  await expect(editor.locator(".footnote")).toHaveText("Draft note");
  // Deleting all of a footnote's text removes the footnote.
  for (let index = 0; index < "Draft note".length; index++) await page.keyboard.press("Backspace");
  await expect(editor.locator(".footnote")).toHaveCount(0);
  await expect(editor.locator("p")).toHaveText("Results");

  await moreTools(page);
  await page.getByRole("button", { name: "Footnote", exact: true }).click();
  await page.keyboard.insertText("Paired samples.");
  await page.keyboard.press("Escape");
  await page.keyboard.insertText(" Continued.");
  await expect(editor.locator(".footnote")).toHaveText("Paired samples.");
  await expect(editor.locator("p")).toHaveText("ResultsPaired samples. Continued.");
});
