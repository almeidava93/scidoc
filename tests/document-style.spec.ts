import { spawnSync } from "node:child_process";
import { rm } from "node:fs/promises";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { type DocumentStyle, documentStyleSchema, headingLooks, houseStyle, presetOf, stylePresets } from "../shared/document-style.ts";
import { newManuscript } from "../shared/manuscript.ts";
import { toolCommand } from "../server/tools.ts";
import { openMenu } from "./shell.ts";

const profiles = ".scidoc/test-workspace/profiles.json";
const pandocAvailable = spawnSync(toolCommand("pandoc"), ["--version"]).status === 0 || Boolean(process.env.SCIDOC_TEST_EXPORTS);
const tectonicAvailable = spawnSync(toolCommand("tectonic"), ["--version"]).status === 0;
const custom: DocumentStyle = { bodyFont: "times", headingFont: "arial", fontSize: 12, lineSpacing: 1.5, paper: "letter", margin: 3,
  headingColor: "#aa2200", subheadingColor: "#112233", linkColor: "#0044cc", tableHeaderColor: "#ffeecc" };
/** Close to a conference style: narrow text, centered small-caps headings, and italic subheadings. */
const conference: DocumentStyle = { ...custom, margin: { top: 2.5, bottom: 2, sides: 3.8 }, headings: [
  { size: 10.5, bold: false, italic: false, smallCaps: true, align: "center" },
  { size: 10, bold: false, italic: true, smallCaps: false, align: "left" },
  { bold: true, italic: false, smallCaps: false, align: "left" },
] };

async function saveManuscript(request: APIRequestContext) {
  const snapshot = newManuscript();
  snapshot.metadata.title = "Styled paper";
  snapshot.document = { type: "doc", content: [
    { type: "heading", attrs: { id: "sec-methods", level: 1 }, content: [{ type: "text", text: "Methods" }] },
    { type: "paragraph", content: [{ type: "text", text: "We measured twice." }] },
  ] };
  const current = await request.get("/api/manuscript");
  const saved = await request.put("/api/manuscript", { headers: { "If-Match": current.headers().etag }, data: snapshot });
  expect(saved.ok(), await saved.text()).toBe(true);
}

async function saveStyle(request: APIRequestContext, style: unknown) {
  const current = await request.get("/api/profiles");
  return request.put("/api/profiles", { headers: { "If-Match": current.headers().etag },
    data: { selected: "custom", profiles: [{ id: "default", name: "SciDoc default", settings: {} }, { id: "custom", name: "Custom", settings: { style } }] } });
}

async function openProfiles(page: Page) {
  await (await openMenu(page, "File")).getByRole("menuitem", { name: "Styles" }).click();
  return page.getByRole("dialog");
}

test.beforeEach(async ({ request }) => {
  await rm(profiles, { force: true });
  await saveManuscript(request);
});
test.afterEach(() => rm(profiles, { force: true }));

test("built-in styles are valid and recognized", () => {
  expect(documentStyleSchema.parse(houseStyle)).toEqual(houseStyle);
  for (const preset of stylePresets) {
    expect(documentStyleSchema.parse(preset.style)).toEqual(preset.style);
    expect(presetOf(preset.style)?.id).toBe(preset.id);
  }
  expect(presetOf(custom)).toBeUndefined();
  expect(documentStyleSchema.parse(conference)).toEqual(conference);
  // Writing out the usual margins and headings is still the same style.
  const { style, id } = stylePresets[0];
  const margin = style.margin as number;
  expect(presetOf({ ...style, margin: { top: margin, bottom: margin, sides: margin }, headings: headingLooks(style) })?.id).toBe(id);
  expect(presetOf({ ...style, headings: conference.headings })).toBeUndefined();
});

test("refuses styles that could not be exported", async ({ request }) => {
  for (const wrong of [{ fontSize: 13 }, { headingColor: "red" }, { headingColor: "#aa2200}\\input{x" }, { bodyFont: "Comic Sans" }, { margin: 0 }, { margin: { top: 2, bottom: 2 } }, { extra: 1 },
    { headings: conference.headings?.slice(1) }, { headings: headingLooks(custom).map((look) => ({ ...look, size: 10.2 })) }]) {
    expect((await saveStyle(request, { ...custom, ...wrong })).status(), JSON.stringify(wrong)).toBe(422);
  }
});

test("previews a style in the editor, drops it on Cancel, and keeps it once saved", async ({ page }) => {
  await page.goto("/");
  const paper = page.locator("article.page");
  const body = page.locator(".paper .tiptap");
  const heading = body.locator("h1");
  await expect(heading).toContainText("Methods");
  await expect(paper).not.toHaveClass(/styled/u);
  const standard = await body.evaluate((element) => getComputedStyle(element).font);

  const dialog = await openProfiles(page);
  await dialog.getByRole("button", { name: "New style" }).click();
  await expect(dialog.getByLabel("Start from a preset")).toHaveValue("standard");
  await dialog.getByLabel("Start from a preset").selectOption({ label: "Double-spaced submission" });
  await expect(body).toHaveCSS("font-family", /Times New Roman/u);
  await expect(body).toHaveCSS("font-size", "16px");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(paper).not.toHaveClass(/styled/u);
  expect(await body.evaluate((element) => getComputedStyle(element).font)).toBe(standard);

  await dialog.getByRole("button", { name: "New style" }).click();
  await dialog.getByLabel("Body font").selectOption("arial");
  await dialog.getByLabel("Main headings").fill("#aa2200");
  await expect(dialog.getByLabel("Start from a preset")).toHaveValue("custom");
  await dialog.getByRole("button", { name: "Create style" }).click();
  await expect(dialog.getByRole("radio", { name: "New style" })).toBeChecked();
  await page.reload();
  await expect(body).toHaveCSS("font-family", /Arial/u);
  await expect(heading).toHaveCSS("color", "rgb(170, 34, 0)");
});

test("sets margins and each heading level from the panel", async ({ page }) => {
  await page.goto("/");
  const heading = page.locator(".paper .tiptap h1");
  await expect(heading).toContainText("Methods");
  const dialog = await openProfiles(page);
  await dialog.getByRole("button", { name: "New style" }).click();
  await dialog.getByLabel("Side margins").selectOption("3.81");
  await dialog.getByLabel("Level 1 size").selectOption("18");
  await dialog.getByLabel("Level 1 bold").uncheck();
  await dialog.getByLabel("Level 1 small caps").check();
  await dialog.getByLabel("Level 1 position").selectOption("center");
  await expect(dialog.getByLabel("Start from a preset")).toHaveValue("custom");
  const check = async () => {
    await expect(heading).toHaveCSS("font-size", "24px");
    await expect(heading).toHaveCSS("font-weight", "400");
    await expect(heading).toHaveCSS("font-variant-caps", "small-caps");
    await expect(heading).toHaveCSS("text-align", "center");
    await expect(page.locator("article.page")).toHaveCSS("padding-left", "144px");
    await expect(page.locator("article.page")).toHaveCSS("padding-top", "94.4882px");
  };
  await check();
  await dialog.getByRole("button", { name: "Create style" }).click();
  await expect(dialog.getByRole("radio", { name: "New style" })).toBeChecked();
  await page.reload();
  await check();
  await openProfiles(page);
  await dialog.getByRole("button", { name: "Edit New style" }).click();
  await expect(dialog.getByLabel("Level 1 size")).toHaveValue("18");
  await expect(dialog.getByLabel("Level 2 size")).toHaveValue("");
  await expect(dialog.getByLabel("Top margin")).toHaveValue("2.5");
});

test("applies separate margins and heading looks to Word, LaTeX, and PDF", async ({ request }) => {
  test.skip(!pandocAvailable, "Requires Pandoc.");
  test.setTimeout(120_000);
  expect((await saveStyle(request, conference)).ok()).toBe(true);
  const word = await request.post("/api/export?format=docx");
  expect(word.ok(), word.ok() ? undefined : await word.text()).toBe(true);
  const docx = unzipSync(await word.body());
  expect(strFromU8(docx["word/document.xml"])).toMatch(/<w:pgMar\b(?=[^>]*w:top="1417")(?=[^>]*w:bottom="1134")(?=[^>]*w:left="2154")(?=[^>]*w:right="2154")/u);
  const styles = strFromU8(docx["word/styles.xml"]);
  const wordStyle = (id: string) => new RegExp(`<w:style [^>]*w:styleId="${id}">[\\s\\S]*?</w:style>`, "u").exec(styles)?.[0] ?? "";
  expect(wordStyle("Heading1")).toContain('<w:jc w:val="center" />');
  expect(wordStyle("Heading1")).toContain("<w:smallCaps />");
  expect(wordStyle("Heading1")).toContain('<w:sz w:val="21" />');
  expect(wordStyle("Heading1")).not.toContain("<w:b />");
  expect(wordStyle("Heading2")).toContain("<w:i />");
  expect(wordStyle("Heading3")).toContain("<w:b />");
  expect(wordStyle("Heading3")).not.toContain("<w:i />");

  const latex = await request.post("/api/export?format=latex");
  expect(latex.ok(), latex.ok() ? undefined : await latex.text()).toBe(true);
  const source = strFromU8(unzipSync(await latex.body())["main.tex"]);
  for (const part of ["top=2.5cm", "bottom=2cm", "hmargin=3.8cm",
    "\\titleformat*{\\section}{\\filcenter\\sffamily\\mdseries\\scshape\\fontsize{10.5}{12.6}\\selectfont\\color{scidocaccent}}",
    "\\titleformat*{\\subsection}{\\sffamily\\mdseries\\itshape\\fontsize{10}{12}\\selectfont\\color{scidocink}}",
    "\\titleformat*{\\subsubsection}{\\sffamily\\bfseries\\normalsize\\color{scidocink}}"]) expect(source).toContain(part);

  if (!tectonicAvailable) return;
  const pdf = await request.post("/api/export?format=pdf");
  expect(pdf.ok(), pdf.ok() ? undefined : await pdf.text()).toBe(true);
  expect((await pdf.body()).subarray(0, 4).toString()).toBe("%PDF");
});

test("applies the style to Word, LaTeX, and PDF", async ({ request }) => {
  test.skip(!pandocAvailable, "Requires Pandoc.");
  test.setTimeout(120_000);
  expect((await saveStyle(request, custom)).ok()).toBe(true);
  const word = await request.post("/api/export?format=docx");
  expect(word.ok(), word.ok() ? undefined : await word.text()).toBe(true);
  const docx = unzipSync(await word.body());
  const document = strFromU8(docx["word/document.xml"]);
  expect(document).toMatch(/<w:pgSz\b(?=[^>]*w:w="12240")(?=[^>]*w:h="15840")/u);
  expect(document).toMatch(/<w:pgMar\b(?=[^>]*w:left="1701")(?=[^>]*w:top="1701")/u);
  const styles = strFromU8(docx["word/styles.xml"]);
  expect(styles).toMatch(/<w:rPrDefault>[\s\S]*?w:ascii="Times New Roman"[\s\S]*?<w:sz w:val="24" \/>[\s\S]*?<\/w:rPrDefault>/u);
  expect(styles).toContain('w:line="360"');
  expect(styles).toMatch(/w:styleId="Heading1">[\s\S]*?w:ascii="Arial"[\s\S]*?<w:sz w:val="28" \/>[\s\S]*?<w:color w:val="AA2200" \/>/u);
  expect(styles).toMatch(/w:styleId="Hyperlink">[\s\S]*?<w:color w:val="0044CC" \/>/u);
  expect(styles).toContain('w:fill="FFEECC"');

  const latex = await request.post("/api/export?format=latex");
  expect(latex.ok(), latex.ok() ? undefined : await latex.text()).toBe(true);
  const source = strFromU8(unzipSync(await latex.body())["main.tex"]);
  for (const part of ["12pt", "letterpaper", "margin=3cm", "\\setstretch{1.5}", "\\setmainfont{texgyretermes}", "\\setsansfont{texgyreheros}",
    "\\definecolor{scidocaccent}{HTML}{AA2200}", "\\definecolor{scidoclink}{HTML}{0044CC}"]) expect(source).toContain(part);

  if (!tectonicAvailable) return;
  const pdf = await request.post("/api/export?format=pdf");
  expect(pdf.ok(), pdf.ok() ? undefined : await pdf.text()).toBe(true);
  expect((await pdf.body()).subarray(0, 4).toString()).toBe("%PDF");
});

test("marks project files that hold a style, so older builds ask for an update", async ({ request }) => {
  const version = async () => {
    const archive = await request.post("/api/project?save=1");
    expect(archive.ok(), archive.ok() ? undefined : await archive.text()).toBe(true);
    return JSON.parse(strFromU8(unzipSync(await archive.body())["manifest.json"])).version;
  };
  expect(await version()).toBeLessThan(3);
  expect((await saveStyle(request, custom)).ok()).toBe(true);
  expect(await version()).toBe(3);
});

test("a styled page keeps its paper's width beside the margin, which moves out of its way", async ({ page, request }) => {
  expect((await saveStyle(request, custom)).ok()).toBe(true);
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.goto("/");
  const paper = page.locator("article.page.styled");
  const margin = page.getByRole("button", { name: /^Margin: Comments/u });
  await expect(margin).toBeVisible();
  // US Letter, 215.9 mm, with 3 cm margins.
  await expect.poll(async () => Math.round((await paper.boundingBox())?.width ?? 0)).toBe(816);
  await expect(paper).toHaveCSS("padding-left", /^113\./u);
  const [sheet, rail] = [await paper.boundingBox(), await margin.boundingBox()];
  expect(rail?.x).toBeGreaterThanOrEqual((sheet?.x ?? 0) + (sheet?.width ?? 0));
  expect(await page.locator(".canvas").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  // Room for the standard page and the margin, but not for this one.
  await page.setViewportSize({ width: 1300, height: 900 });
  await expect(margin).toBeHidden();
  await expect(paper).toHaveCSS("width", /^81[56]/u);
});
