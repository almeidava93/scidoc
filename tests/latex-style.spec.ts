import { spawnSync } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { type APIRequestContext, expect, test } from "@playwright/test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { approximateStyle, compareProbes, inspectStyleFiles, logProblems, placeStyleFiles, readProbes, readStyleFiles } from "../server/latex-style.ts";
import { toolCommand } from "../server/tools.ts";
import type { LatexStyleReport } from "../shared/latex-style.ts";
import { newManuscript } from "../shared/manuscript.ts";
import { openMenu } from "./shell.ts";

const profiles = ".scidoc/test-workspace/profiles.json";
const tools = (["pandoc", "tectonic"] as const).every((name) => spawnSync(toolCommand(name), ["--version"]).status === 0);
const folder = "fixtures/export/conference";
const files = async () => ({ "kit/testconf2026.sty": await readFile(`${folder}/testconf2026.sty`), "kit/example.tex": await readFile(`${folder}/example.tex`) });
const kit = async () => Buffer.from(zipSync(await files()));

async function saveManuscript(request: APIRequestContext) {
  const text = (value: string) => ({ type: "text", text: value });
  const snapshot = newManuscript();
  snapshot.metadata.title = "Measured twice";
  snapshot.metadata.abstract = "We measured twice.";
  snapshot.metadata.authors = [{ name: "Ana Souza", affiliations: ["Example University"] }];
  snapshot.references = [{ id: "chen2021", type: "article-journal", title: "Sampling strategies", author: [{ given: "Mira", family: "Chen" }], issued: { "date-parts": [[2021]] } }];
  snapshot.document = { type: "doc", content: [
    { type: "heading", attrs: { id: "sec-methods", level: 1 }, content: [text("Methods")] },
    { type: "paragraph", content: [text("As in "), { type: "crossReference", attrs: { targetId: "sec-methods" } }, text(" and "), { type: "citation", attrs: { items: [{ referenceId: "chen2021" }] } }, text(".")] },
    { type: "equation", attrs: { id: "eq-mean" }, content: [text("a = b")] },
  ] };
  const current = await request.get("/api/manuscript");
  const saved = await request.put("/api/manuscript", { headers: { "If-Match": current.headers().etag }, data: snapshot });
  expect(saved.ok(), await saved.text()).toBe(true);
}

async function importStyle(request: APIRequestContext) {
  const uploaded = await request.post("/api/profiles/file?field=latexStyle&name=style.zip", { data: await kit() });
  expect(uploaded.status(), await uploaded.text()).toBe(201);
  const { path, kit: found } = await uploaded.json();
  const settings = { latexStyle: path, latexStyleSettings: found.styles[0].settings };
  const current = await request.get("/api/profiles");
  const saved = await request.put("/api/profiles", { headers: { "If-Match": current.headers().etag }, data: { selected: "custom", profiles: [{ id: "default", name: "SciDoc default", settings: {} }, { id: "custom", name: "Custom", settings }] } });
  expect(saved.ok(), await saved.text()).toBe(true);
  return settings;
}

test.beforeEach(async ({ request }) => {
  await rm(profiles, { force: true });
  await saveManuscript(request);
});
test.afterEach(() => rm(profiles, { force: true }));

test("finds the style and how the kit's example loads it", async () => {
  const found = inspectStyleFiles(readStyleFiles(zipSync({ ...await files(), "kit/fancyhdr.sty": strToU8("\\ProvidesPackage{fancyhdr}"), "kit/checklist.tex": strToU8("Checklist") })));
  expect(found.styles[0]).toEqual({ settings: { main: "testconf2026.sty", options: "final", documentClass: "article", classOptions: "", frontMatter: "article", twoColumn: false }, options: ["final"], oneOf: [], takesOptions: true });
  expect(found.notes[0]).toContain("checklist");
  const [ieee] = inspectStyleFiles(readStyleFiles(zipSync({ "IEEEtran.cls": strToU8("\\DeclareOption{conference}{}"), "paper.tex": strToU8("\\documentclass[conference]{IEEEtran}") }))).styles;
  expect(ieee.settings).toMatchObject({ main: "IEEEtran.cls", options: "conference", frontMatter: "ieee" });
});

test("finds options of which the style needs exactly one", () => {
  const inspect = (extra = "") => inspectStyleFiles(readStyleFiles(zipSync({ "tracks.sty": strToU8(String.raw`
\newif\iffinal \DeclareOption{final}{\finaltrue}
\DeclareOption{main}{\newcommand{\@track}{Main \textbf{track}}}
\DeclareOption{demo}{\finalfalse
  \newcommand{\@track}{Demo}}
\DeclareOption{big}{\newcommand{\@size}{1}} \DeclareOption{small}{\newcommand{\@size}{2}}
${extra}\ProcessOptions\relax
\providecommand{\@size}{0} \@size \iffinal\@track\fi`) }))).styles[0];
  expect(inspect()).toMatchObject({ options: ["final", "main", "demo", "big", "small"], oneOf: [["main", "demo"]], settings: { options: "main" } });
  expect(inspect("\\ExecuteOptions{demo}")).toMatchObject({ oneOf: [], settings: { options: "" } });
});

test("offers options that go one at a time as one choice, and adds one that is missing", async ({ page, request }) => {
  const style = String.raw`\newif\iffinal \DeclareOption{final}{\finaltrue} \DeclareOption{main}{\newcommand{\@track}{Main}} \DeclareOption{demo}{\newcommand{\@track}{Demo}} \ProcessOptions \iffinal\@track\fi`;
  const uploaded = await request.post("/api/profiles/file?field=latexStyle&name=style.zip", { data: Buffer.from(zipSync({ "tracks.sty": strToU8(style) })) });
  const { path, kit: found } = await uploaded.json();
  const current = await request.get("/api/profiles");
  const saved = await request.put("/api/profiles", { headers: { "If-Match": current.headers().etag }, data: { selected: "custom", profiles: [{ id: "default", name: "SciDoc default", settings: {} },
    { id: "custom", name: "Tracks", settings: { latexStyle: path, latexStyleSettings: { ...found.styles[0].settings, options: "final" } } }] } });
  expect(saved.ok(), await saved.text()).toBe(true);
  // The export adds it too, without anyone opening the style.
  if (tools) {
    const latex = await request.post("/api/export?format=latex");
    expect(latex.ok(), latex.ok() ? undefined : await latex.text()).toBe(true);
    expect(strFromU8(unzipSync(await latex.body())["main.tex"])).toContain("\\usepackage[final,main]{tracks}");
  }
  await page.goto("/");
  await openMenu(page, "File");
  await page.getByRole("menuitem", { name: "Styles" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Edit Tracks" }).click();
  const tracks = dialog.getByRole("group", { name: "Which track?" });
  await expect(tracks.getByRole("radio", { name: "Main track" })).toBeChecked();
  await tracks.getByRole("radio", { name: "demo" }).check();
  await expect(tracks.getByRole("radio", { name: "Main track" })).not.toBeChecked();
  await expect(dialog.getByRole("checkbox", { name: "Final version" })).toBeChecked();
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(dialog.getByRole("status")).toContainText("Saved");
  expect((await (await request.get("/api/profiles")).json()).profiles[1].settings.latexStyleSettings.options).toBe("final,demo");
});

// Like NIPS until 2015, and ICLR: no options, a command for the final version, and fonts loaded by the example.
const olderStyle = `% \\documentclass{article} \\usepackage{older_conf,times}
\\ProvidesPackage{older_conf}
\\newif\\ifolderfinal \\def\\olderfinalcopy{\\olderfinaltrue}
\\makeatletter
\\renewcommand{\\maketitle}{\\begin{center}{\\LARGE\\@title\\par}\\ifolderfinal\\@author\\else Anonymous\\fi\\end{center}}
\\makeatother
`;

test("finds a final version that is a command, and fonts the example loads", async () => {
  const inspect = (example?: string) => inspectStyleFiles(readStyleFiles(zipSync({ "older_conf.sty": strToU8(olderStyle), ...(example && { "paper.tex": strToU8(example) }) })));
  const [alone] = inspect().styles;
  expect(alone).toMatchObject({ options: [], takesOptions: false, finalCommand: "olderfinalcopy", settings: { options: "", fonts: ["times"] } });
  expect(alone.settings.finalCommand).toBeUndefined();
  expect(inspect().notes[0]).toContain("example paper");
  const example = (final: string) => `\\documentclass{article}\n\\usepackage{older_conf,palatino}\n${final}\n\\begin{document}`;
  expect(inspect(example("% \\olderfinalcopy")).styles[0].settings).toMatchObject({ fonts: ["palatino"] });
  expect(inspect(example("% \\olderfinalcopy")).styles[0].settings.finalCommand).toBeUndefined();
  expect(inspect(example("\\olderfinalcopy")).styles[0].settings.finalCommand).toBe("olderfinalcopy");
});

test("exports the final version of a style that marks it with a command", async ({ page, request }) => {
  test.skip(!tools || process.env.SCIDOC_OFFLINE_TEST === "1", "Requires Pandoc, Tectonic, and a connection for TeX packages.");
  test.setTimeout(240_000);
  await page.goto("/");
  await openMenu(page, "File");
  await page.getByRole("menuitem", { name: "Styles" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Journal style files").setInputFiles([{ name: "older_conf.sty", mimeType: "text/plain", buffer: Buffer.from(olderStyle) }]);
  await expect(dialog.getByText("With these options, the style hides the authors.")).toBeVisible({ timeout: 180_000 });
  // It reads no options, so there is no box to type one in.
  await expect(dialog.getByLabel("Options for these files")).toHaveCount(0);
  await dialog.getByRole("checkbox", { name: "Final version" }).check();
  await dialog.getByRole("button", { name: "Check exports" }).click();
  await expect(dialog.getByText("PDF and LaTeX match this style.")).toBeVisible({ timeout: 180_000 });
  await expect(dialog.getByText("the style hides the authors")).toBeHidden();
  await dialog.getByRole("button", { name: "Create style" }).click();
  await expect(dialog.getByRole("radio", { name: "older conf" })).toBeChecked();
  const latex = await request.post("/api/export?format=latex");
  expect(latex.ok(), latex.ok() ? undefined : await latex.text()).toBe(true);
  expect(strFromU8(unzipSync(await latex.body())["main.tex"]).replaceAll("\r\n", "\n")).toContain("\\usepackage{older_conf}\n\\usepackage{times}\n\\olderfinalcopy\n");

  // A wrong option is named, with where to fix it. The panel drops it.
  const current = await request.get("/api/profiles");
  const set = await current.json();
  set.profiles[1].settings.latexStyleSettings.options = "final";
  expect((await request.put("/api/profiles", { headers: { "If-Match": current.headers().etag }, data: set })).ok()).toBe(true);
  const failed = await request.post("/api/export?format=pdf");
  expect(failed.ok()).toBe(false);
  expect((await failed.json()).error).toContain("have no option called “final”");
  await page.reload();
  await openMenu(page, "File");
  await page.getByRole("menuitem", { name: "Styles" }).click();
  await dialog.getByRole("button", { name: "Edit older conf" }).click();
  await expect(dialog.getByRole("checkbox", { name: "Final version" })).toBeChecked();
  await dialog.getByRole("button", { name: "Save changes" }).click();
  await expect(dialog.getByRole("status")).toContainText("Saved");
  const stored = (await (await request.get("/api/profiles")).json()).profiles[1].settings.latexStyleSettings;
  expect(stored).toMatchObject({ options: "", finalCommand: "olderfinalcopy" });
});

test("refuses unsafe archives, and never replaces the export's own files", async ({ request }) => {
  const style = strToU8("\\ProvidesPackage{x}");
  for (const wrong of [zipSync({ "../x.sty": style }), zipSync({ "/x.sty": style }), zipSync({ "notes.txt": style }), strToU8("not a ZIP")]) {
    expect((await request.post("/api/profiles/file?field=latexStyle&name=style.zip", { data: Buffer.from(wrong) })).status()).toBe(422);
  }
  const placed = placeStyleFiles(readStyleFiles(zipSync({ "a/x.sty": style, "a/main.tex": style, "a/references.bst": style, "a/figures/image-1.png": style, "b/y.bst": style })), "x.sty");
  expect([...placed.keys()].sort()).toEqual(["x.sty", "y.bst"]);
});

test("reports anything that differs from the style on its own", () => {
  const alone = readProbes("SCIDOCPROBE h1.size=12\nSCIDOCPROBE parskip=5.5pt\nSCIDOCPROBE body.family=ptm\n");
  expect(compareProbes(alone, readProbes("SCIDOCPROBE h1.size=12\nSCIDOCPROBE parskip=5.5pt\nSCIDOCPROBE body.family=ptm\n"))).toEqual([]);
  expect(compareProbes(alone, readProbes("SCIDOCPROBE h1.size=14.4\nSCIDOCPROBE body.family=ptm\n")))
    .toEqual(["The size of level 1 headings is 14.4 instead of 12.", "\\parskip is missing instead of 5.5pt."]);
  expect(logProblems("LaTeX Font Warning: Font shape `TU/ptm/m/n' undefined\n")).toEqual(["Fonts replaced by another: TU/ptm/m/n."]);
  expect(logProblems("LaTeX Warning: Float too large for page by 177.0pt on input line 4.\nOverfull \\hbox (2032.5pt too wide) in paragraph at lines 1--1\nOverfull \\hbox (6.5pt too wide) in paragraph at lines 2--2\n"))
    .toEqual(["A table or figure is taller than the page, so part of it is cut off.", "Some text or a table runs 71.4 cm past the margin."]);
  expect(approximateStyle(readProbes("SCIDOCPROBE body.size=10\nSCIDOCPROBE body.family=phv\n")).bodyFont).toBe("arial");
});

test("exports with the untouched style, and proves that it matches", async ({ request }) => {
  test.skip(!tools || process.env.SCIDOC_OFFLINE_TEST === "1", "Requires Pandoc, Tectonic, and a connection for TeX packages.");
  test.setTimeout(240_000);
  const settings = await importStyle(request);
  const checked = await request.post("/api/profiles/latex-style", { data: settings });
  expect(checked.ok(), await checked.text()).toBe(true);
  const report: LatexStyleReport = await checked.json();
  expect(report.problems).toEqual([]);
  expect(report.matches).toBe(true);
  expect(report.compared).toBeGreaterThan(90);
  expect(report.style).toMatchObject({ bodyFont: "times", fontSize: 10, paper: "letter", margin: { top: 2.54, bottom: 2.54, sides: 3.81 } });
  expect(report.style.headings?.[0]).toMatchObject({ size: 12, bold: false, smallCaps: true, align: "center" });
  // Without "final", the style itself hides the authors.
  const anonymous = await (await request.post("/api/profiles/latex-style", { data: { ...settings, latexStyleSettings: { ...settings.latexStyleSettings, options: "" } } })).json();
  expect(anonymous.matches).toBe(true);
  expect(anonymous.notes).toContain("With these options, the style hides the authors.");

  const latex = await request.post("/api/export?format=latex");
  expect(latex.ok(), latex.ok() ? undefined : await latex.text()).toBe(true);
  const members = unzipSync(await latex.body());
  expect(Buffer.from(members["testconf2026.sty"]).equals(await readFile(`${folder}/testconf2026.sty`))).toBe(true);
  const source = strFromU8(members["main.tex"]).replaceAll("\r\n", "\n");
  for (const part of ["\\documentclass{article}\n\\usepackage[final]{testconf2026}", "\\title{Measured twice}", "\\section{Methods}", "Section~\\ref*{scidoc-target-sec-methods}",
    "\\begin{equation}\\label{scidoc-target-eq-mean}", "\\citep{chen2021}", "\\bibliography{references}"]) expect(source).toContain(part);
  for (const part of ["titlesec", "{parskip}", "scidoctitle", "pdfauthor"]) expect(source).not.toContain(part);

  const pdf = await request.post("/api/export?format=pdf");
  expect(pdf.ok(), pdf.ok() ? undefined : await pdf.text()).toBe(true);
  expect((await pdf.body()).subarray(0, 4).toString()).toBe("%PDF");
  expect(pdf.headers()["x-scidoc-warnings"]).toBeUndefined();
});

test("wraps many authors, and continues tables too tall for a page", async ({ request }) => {
  test.skip(!tools || process.env.SCIDOC_OFFLINE_TEST === "1", "Requires Pandoc, Tectonic, and a connection for TeX packages.");
  test.setTimeout(240_000);
  const text = (value: string) => ({ type: "text", text: value });
  const cell = (type: string, value: string) => ({ type, content: [{ type: "paragraph", content: [text(value)] }] });
  const snapshot = newManuscript();
  snapshot.metadata.title = "Many hands";
  snapshot.metadata.authors = Array.from({ length: 20 }, (_, index) => ({ name: `Contributor Number${index + 1}`, affiliations: [`Department ${index + 1}, Example University`] }));
  snapshot.document = { type: "doc", content: [
    { type: "paragraph", content: [text("Before the table.")] },
    { type: "table", attrs: { id: "tab-long", caption: "All projects." }, content: [
      { type: "tableRow", content: [cell("tableHeader", "Project"), cell("tableHeader", "Description")] },
      ...Array.from({ length: 16 }, (_, index) => ({ type: "tableRow", content: [cell("tableCell", `Row${index + 1}.`), cell("tableCell", "A long description that wraps over several lines. ".repeat(8).trim())] })),
    ] },
    { type: "appendix", attrs: { title: "Appendix" } },
    { type: "heading", attrs: { id: "sec-questions", level: 1 }, content: [text("Questionnaire")] },
    { type: "paragraph", content: [text("After the table.")] },
  ] };
  const current = await request.get("/api/manuscript");
  expect((await request.put("/api/manuscript", { headers: { "If-Match": current.headers().etag }, data: snapshot })).ok()).toBe(true);
  const { latexStyle, latexStyleSettings } = await importStyle(request);
  const exported = async (part: object) => {
    const before = await request.get("/api/profiles");
    const set = await before.json();
    set.profiles[1].settings = { latexStyle, latexStyleSettings: { ...latexStyleSettings, ...part } };
    expect((await request.put("/api/profiles", { headers: { "If-Match": before.headers().etag }, data: set })).ok()).toBe(true);
    const latex = await request.post("/api/export?format=latex");
    expect(latex.ok(), latex.ok() ? undefined : await latex.text()).toBe(true);
    const source = strFromU8(unzipSync(await latex.body())["main.tex"]);
    for (let row = 1; row <= 16; row++) expect(source.split(`Row${row}.`)).toHaveLength(2);
    // These commands need IEEE's own class.
    if ("frontMatter" in part) return source;
    // Nothing past the margin, and no table taller than its page.
    const pdf = await request.post("/api/export?format=pdf");
    expect(pdf.ok(), pdf.ok() ? undefined : await pdf.text()).toBe(true);
    expect(decodeURIComponent(pdf.headers()["x-scidoc-warnings"] ?? "")).toBe("");
    return source;
  };
  const single = await exported({});
  expect(single).toContain("\\begin{longtable}");
  expect(single).toContain("\\appendix");
  // IEEE's class titles each appendix after \appendices, and drops their titles after \appendix.
  const ieee = await exported({ frontMatter: "ieee" });
  expect(ieee).toContain("\\appendices");
  expect(ieee).not.toContain("\\section*{Appendix}");
  expect(ieee).toContain("\\section{Questionnaire}");
  const columns = await exported({ classOptions: "twocolumn", twoColumn: true });
  expect(columns).not.toContain("\\begin{longtable}");
  expect(columns).toContain("\\caption{(continued)}");
});

test("keeps the style files in project files", async ({ request }) => {
  const { latexStyle } = await importStyle(request);
  const archive = await request.post("/api/project?save=1");
  expect(archive.ok(), archive.ok() ? undefined : await archive.text()).toBe(true);
  const members = unzipSync(await archive.body());
  expect(JSON.parse(strFromU8(members["manifest.json"])).version).toBe(4);
  const saved = readStyleFiles(members[`workspace/${latexStyle}`]);
  expect(Buffer.from(saved.get("kit/testconf2026.sty") ?? []).equals(await readFile(`${folder}/testconf2026.sty`))).toBe(true);
});

test("restores the style with a named version", async ({ request }) => {
  await importStyle(request);
  const { etag } = (await request.get("/api/manuscript")).headers();
  const version = await request.post("/api/versions?name=Conference", { headers: { "If-Match": etag } });
  expect(version.ok(), await version.text()).toBe(true);
  await rm(profiles, { force: true });
  const restored = await request.post(`/api/versions?restore=${(await version.json()).id}`, { headers: { "If-Match": etag } });
  expect(restored.ok(), await restored.text()).toBe(true);
  const { settings } = (await (await request.get("/api/profiles")).json()).profiles[1];
  expect(settings.latexStyle).toBe("profile/custom/latexStyle.zip");
  const found = await request.get(`/api/profiles/latex-style?path=${encodeURIComponent(settings.latexStyle)}`);
  expect((await found.json()).styles[0].settings.main).toBe("testconf2026.sty");
});

test("imports, checks, and saves a style from the panel", async ({ page }) => {
  test.skip(!tools || process.env.SCIDOC_OFFLINE_TEST === "1", "Requires Pandoc, Tectonic, and a connection for TeX packages.");
  test.setTimeout(240_000);
  await page.goto("/");
  await openMenu(page, "File");
  await page.getByRole("menuitem", { name: "Styles" }).click();
  const dialog = page.getByRole("dialog");
  const matches = dialog.getByText("PDF and LaTeX match this style.");
  await dialog.getByLabel("Journal style files").setInputFiles([`${folder}/testconf2026.sty`]);
  // The new style is named after its files, and can't be stored before its look is known.
  await expect(dialog.getByRole("heading", { name: "New style" })).toBeVisible();
  await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue("testconf2026");
  await expect(matches).toBeVisible({ timeout: 180_000 });
  const heading = page.locator(".paper .tiptap h1");
  await expect(heading).toHaveCSS("text-align", "center");
  // Options say what they do. A changed one needs a new check.
  const final = dialog.getByRole("checkbox", { name: "Final version" });
  await expect(dialog.getByText("For an accepted paper. Usually shows the authors.")).toBeVisible();
  await final.check();
  await expect(matches).toBeHidden();
  await dialog.getByRole("button", { name: "Check exports" }).click();
  await expect(dialog.getByRole("button", { name: "Create style" })).toBeDisabled();
  await expect(matches).toBeVisible({ timeout: 180_000 });
  await dialog.getByRole("button", { name: "Create style" }).click();
  await expect(dialog.getByRole("radio")).toHaveCount(2);
  await expect(dialog.getByRole("radio", { name: "testconf2026" })).toBeChecked();
  await dialog.getByRole("button", { name: "Close" }).click();
  // The Export menu says which style is in use, and switches back to the default.
  const choose = async (name: string) => {
    await page.getByRole("button", { name: "Export", exact: true }).click();
    await page.getByRole("menu", { name: "Export" }).getByRole("menuitemcheckbox", { name }).click();
  };
  const paper = page.locator("article.page");
  await choose("SciDoc default");
  await expect(paper).not.toHaveClass(/styled/u);
  await page.reload();
  await expect(heading).toContainText("Methods");
  await expect(paper).not.toHaveClass(/styled/u);
  await choose("testconf2026");
  await expect(heading).toHaveCSS("text-align", "center");
  await openMenu(page, "File");
  await page.getByRole("menuitem", { name: "Styles" }).click();
  await dialog.getByRole("button", { name: "Edit testconf2026" }).click();
  await expect(final).toBeChecked();
  await dialog.getByRole("button", { name: "Stop using these files" }).click();
  await expect(dialog.getByRole("button", { name: "Check exports" })).toBeHidden();
});
