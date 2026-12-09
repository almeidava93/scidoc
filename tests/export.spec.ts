import { spawnSync } from "node:child_process";
import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { newManuscript, type ManuscriptSnapshot } from "../shared/manuscript.ts";
import { toolCommand } from "../server/tools.ts";

const workspace = ".scidoc/test-workspace";
const profile = `${workspace}/export-profile.json`;
const pandocAvailable = spawnSync(toolCommand("pandoc"), ["--version"]).status === 0;
const tectonicAvailable = spawnSync(toolCommand("tectonic"), ["--version"]).status === 0;

function manuscript(reordered: boolean): ManuscriptSnapshot {
  const text = (value: string) => ({ type: "text", text: value });
  const para = (value: string) => ({ type: "paragraph", content: [text(value)] });
  const heading = (id: string, level: number, value: string) => ({ type: "heading", attrs: { id, level }, content: [text(value)] });
  const link = (targetId: string) => ({ type: "crossReference", attrs: { targetId } });
  const cite = (items: { referenceId: string; locator?: string; label?: string }[]) => ({ type: "citation", attrs: { items } });
  const methods = [
    heading("sec-methods", 1, "Methods"),
    { type: "paragraph", content: [text("The calibration follows "), cite([{ referenceId: "chen2021" }]), text(". "),
      { type: "text", text: "Readings above 3% were flagged", marks: [{ type: "bold" }, { type: "textColor", attrs: { color: "#c62828" } }, { type: "fontSize", attrs: { size: 14 } }] },
      text(" and "),
      { type: "text", text: "kept for review", marks: [{ type: "italic" }, { type: "highlight", attrs: { color: "#fff176" } }] },
      text(".")] },
    heading("sec-calibration", 2, "Calibration"),
    { type: "paragraph", content: [text("We calculate the mean using "), link("eq-mean"), text(".")] },
    { type: "equation", attrs: { id: "eq-mean" }, content: [text("\\bar{x} = \\frac{1}{n}\\sum_{i=1}^{n} x_i")] },
  ];
  const results = [
    heading("sec-results", 1, "Results"),
    { type: "paragraph", content: [
      text("See "), link("sec-calibration"), text(", "), link("fig-observations"), text(", and "), link("tbl-summary"),
      text(" for the comparison "), cite([{ referenceId: "silva2023", locator: "12–14", label: "page" }, { referenceId: "chen2021" }]), text("."),
    ] },
    { type: "figure", attrs: { id: "fig-observations", data: { asset: "figures/calibration.png", alt: "Two calibration series", caption: "Calibration readings" } } },
    { type: "table", attrs: { id: "tbl-summary", caption: "Summary of the calibration readings." }, content: [
      { type: "tableRow", content: [{ type: "tableHeader", content: [para("Protocol")] }, { type: "tableHeader", content: [para("Mean reading")] }] },
      { type: "tableRow", content: [{ type: "tableCell", content: [para("A")] }, { type: "tableCell", content: [para("2.5")] }] },
    ] },
  ];
  return {
    schemaVersion: 4,
    citationStyle: "vancouver",
    metadata: { title: "Comparing Two Measurement Protocols", authors: [
      { name: "Mira Chen", degrees: "MD, PhD", email: "mira.chen@example.org", orcid: "0000-0002-1825-0097",
        affiliations: ["Department of Physics, Example University", "Calibration Lab, Example Hospital"], corresponding: true },
      { name: "Rafael Silva", affiliations: ["Calibration Lab, Example Hospital"] },
    ], abstract: "A fictional calibration study.", language: "en-US" },
    references: [
      { id: "chen2021", type: "article-journal", title: "Sampling Strategies for Bench Calibration", author: [{ given: "Mira", family: "Chen" }], issued: { "date-parts": [[2021]] } },
      { id: "silva2023", type: "article-journal", title: "Comparing Repeated Measurements Across Protocols", author: [{ given: "Rafael", family: "Silva" }], issued: { "date-parts": [[2023]] } },
    ],
    document: { type: "doc", content: reordered ? [...results, ...methods] : [...methods, ...results] },
  };
}

async function save(request: APIRequestContext, snapshot: ManuscriptSnapshot) {
  const current = await request.get("/api/manuscript");
  const response = await request.put("/api/manuscript", { headers: { "If-Match": current.headers().etag }, data: snapshot });
  expect(response.ok(), await response.text()).toBe(true);
}

test("exports older DOI entries that include registry-only arrays", async ({ request }) => {
  test.skip(!pandocAvailable && !process.env.SCIDOC_TEST_EXPORTS, "Requires Pandoc.");
  const snapshot = newManuscript();
  snapshot.references = [{ id: "doi:10.1234/example", type: "article-journal", title: "A study of digital care",
    author: [{ given: "Mira", family: "Chen" }], issued: { "date-parts": [[2024]] },
    license: [{ URL: "https://example.org/license" }], reference: [{ key: "registry-only" }],
    ISSN: ["1234-5678"], subject: [] }];
  snapshot.document = { type: "doc", content: [{ type: "paragraph", content: [
    { type: "text", text: "A citation " }, { type: "citation", attrs: { items: [{ referenceId: "doi:10.1234/example" }] } },
  ] }] };
  await save(request, snapshot);
  const response = await request.post("/api/export?format=docx");
  expect(response.ok(), response.ok() ? undefined : await response.text()).toBe(true);
  const xml = strFromU8(unzipSync(await response.body())["word/document.xml"]);
  expect(xml).toContain("A study of digital care");

  const latex = await request.post("/api/export?format=latex");
  expect(latex.ok(), latex.ok() ? undefined : await latex.text()).toBe(true);
  const bundle = unzipSync(await latex.body());
  expect(strFromU8(bundle["main.tex"])).toContain("\\autocite{doi_10_1234_example}");
  expect(strFromU8(bundle["references.bib"])).toMatch(/@article\{doi_10_1234_example,[\s\S]*A study of digital care/u);
});

test("links Word citations to the bibliography and uses natbib when the profile asks", async ({ request }) => {
  test.skip(!pandocAvailable && !process.env.SCIDOC_TEST_EXPORTS, "Requires Pandoc.");
  const snapshot = manuscript(false);
  snapshot.document.content = snapshot.document.content?.slice(0, 2);
  await save(request, snapshot);
  const word = await request.post("/api/export?format=docx");
  expect(word.ok(), word.ok() ? undefined : await word.text()).toBe(true);
  const xml = strFromU8(unzipSync(await word.body())["word/document.xml"]);
  expect(xml).toContain('<w:hyperlink w:anchor="ref-chen2021">');
  expect(xml).toContain('w:name="ref-chen2021"');

  await writeFile(profile, JSON.stringify({ latexCitations: "natbib", latexBibliographyStyle: "unsrtnat" }));
  try {
    const latex = await request.post("/api/export?format=latex");
    expect(latex.ok(), latex.ok() ? undefined : await latex.text()).toBe(true);
    const bundle = unzipSync(await latex.body());
    const source = strFromU8(bundle["main.tex"]);
    expect(source).toMatch(/\\usepackage(\[\])?\{natbib\}/u);
    expect(source).toContain("\\bibliographystyle{unsrtnat}");
    expect(source).toMatch(/\\bibliography\{references(\.bib)?\}/u);
    expect(source).toContain("\\citep{chen2021}");
    expect(strFromU8(bundle["references.bib"])).toContain("@article{chen2021,");
  } finally {
    await rm(profile, { force: true });
  }
});

test("exports the saved calibration fixture as Word, LaTeX, and PDF", async ({ request }) => {
  test.skip(!pandocAvailable && !process.env.SCIDOC_TEST_EXPORTS, "Requires Pandoc.");
  test.setTimeout(150_000);
  await mkdir(`${workspace}/figures`, { recursive: true });
  await copyFile("fixtures/export/figures/calibration.png", `${workspace}/figures/calibration.png`);
  await writeFile(profile, JSON.stringify({ cslFile: "../../fixtures/export/numeric.csl" }));
  try {
    for (const reordered of [false, true]) {
      await save(request, manuscript(reordered));
      const docxResponse = await request.post("/api/export?format=docx");
      expect(docxResponse.ok(), docxResponse.ok() ? undefined : await docxResponse.text()).toBe(true);
      const docx = unzipSync(await docxResponse.body());
      const xml = strFromU8(docx["word/document.xml"]);
      expect(xml).toContain("SEQ Section1");
      expect(xml).toContain("SEQ Section2 \\s 1");
      expect(xml).toContain("SEQ Figure");
      expect(xml).toContain("SEQ Table");
      expect(xml).toContain("SEQ Equation");
      expect(xml).toMatch(/REF scidoc-number-[a-f0-9]{20} \\h/u);
      const calibrationLink = /<w:hyperlink w:anchor="scidoc-target-sec-calibration">([\s\S]*?)<\/w:hyperlink>/u.exec(xml)?.[1];
      expect(calibrationLink).toContain("Section ");
      expect(calibrationLink).toContain(reordered ? "<w:t>2.1</w:t>" : "<w:t>1.1</w:t>");
      expect(xml).toContain("scidoc-number-");
      expect(strFromU8(docx["word/settings.xml"])).toContain('w:updateFields w:val="true"');
      expect(new Set([...xml.matchAll(/w:name="(scidoc-number-[a-f0-9]{20})"/gu)].map((match) => match[1])).size).toBe(6);
      for (const target of ["sec-calibration", "fig-observations", "tbl-summary", "eq-mean"]) {
        expect(xml).toContain(`w:anchor="scidoc-target-${target}"`);
      }
      expect(xml).toContain("w:tbl");
      expect(xml).toContain("m:oMath");
      expect(xml).toContain("wordprocessingDrawing");
      expect(xml).toContain("scidoc-target-eq-mean");
      expect(xml).toContain("Calibration readings");
      expect(xml).toMatch(/12[–-]14/u);
      // Author details, styled text, and the house style.
      expect(xml).toContain("Mira Chen, MD, PhD");
      expect(xml).toMatch(/<w:pStyle w:val="Affiliation" \/>[\s\S]*?<w:t[^>]*>1<\/w:t>[\s\S]*?Department of Physics, Example University/u);
      expect(xml).toContain("mira.chen@example.org");
      expect(xml).toContain("https://orcid.org/0000-0002-1825-0097");
      const styles = strFromU8(docx["word/styles.xml"]);
      expect(styles).toMatch(/<w:name w:val="SciDoc c62828 14pt" \/>[\s\S]*?<w:color w:val="C62828" \/><w:sz w:val="28" \/>/u);
      expect(styles).toMatch(/<w:name w:val="SciDoc hl-fff176" \/>[\s\S]*?<w:shd [^>]*w:fill="FFF176"/u);
      expect(styles).toContain('w:ascii="Palatino Linotype"');
      expect(xml).toContain('<w:rStyle w:val="SciDocc6282814pt" />');

      const latexResponse = await request.post("/api/export?format=latex");
      expect(latexResponse.ok(), latexResponse.ok() ? undefined : await latexResponse.text()).toBe(true);
      const latex = unzipSync(await latexResponse.body());
      expect(Object.keys(latex)).toEqual(["main.tex", "references.bib", "figures/image-1.png"]);
      const source = strFromU8(latex["main.tex"]);
      expect(source).toContain(reordered ? "2.1 Calibration" : "1.1 Calibration");
      expect(source).toContain("scidoc-target-fig-observations");
      expect(source).toContain("scidoc-target-tbl-summary");
      expect(source).toContain("\\scidoctitle{Comparing Two Measurement Protocols}");
      expect(source).toContain("PhD\\textsuperscript{1,2*}\\,\\scidocorcid{0000-0002-1825-0097}");
      expect(source).toContain("\\textsuperscript{2}Calibration Lab, Example Hospital");
      expect(source).toContain("\\textcolor[HTML]{C62828}");
      expect(source).toContain("\\fontsize{14pt}{16.8pt}");
      expect(source).toMatch(/\{\\sethlcolor\{scidoc-FFF176\}\\hl\{kept\s+for\s+review\}\}/u);
      expect(source).toContain("\\definecolor{scidoc-FFF176}{HTML}{FFF176}");
      expect(source).toContain("\\usepackage{titlesec}");
      // Citations stay live: biblatex commands keyed to references.bib, not citeproc-rendered text.
      expect(source).toMatch(/\\usepackage\[style=numeric-comp,?\]\{biblatex\}/u);
      expect(source).toContain("\\addbibresource{references.bib}");
      expect(source).toContain("\\printbibliography");
      expect(source).toContain("\\autocite{chen2021}");
      expect(source).toMatch(/\\autocites\[[^\]]*12[^\]]*14\]\{silva2023\}\{chen2021\}/u);
      expect(source).not.toContain("CSLReferences");
      expect(source.indexOf("\\autocite{chen2021}") < source.indexOf("{silva2023}")).toBe(!reordered);
      const bibliography = strFromU8(latex["references.bib"]).replace(/\{([^{},=]*)\}/gu, "$1");
      expect(bibliography).toMatch(/@article\{chen2021,[\s\S]*Sampling Strategies for Bench Calibration/u);
      expect(bibliography).toMatch(/@article\{silva2023,[\s\S]*Comparing Repeated Measurements Across Protocols/u);

      if (tectonicAvailable || process.env.SCIDOC_TEST_EXPORTS) {
        const pdfResponse = await request.post("/api/export?format=pdf", { timeout: 125_000 });
        expect(pdfResponse.ok(), pdfResponse.ok() ? undefined : await pdfResponse.text()).toBe(true);
        const pdf = await pdfResponse.body();
        expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
        expect(pdf.length).toBeGreaterThan(10_000);
      }
    }
  } finally {
    await rm(`${workspace}/figures/calibration.png`, { force: true });
    await rm(profile, { force: true });
  }
});

test("renders a title-first institutional report in APA and Vancouver exports", async ({ request }) => {
  test.skip(!pandocAvailable && !process.env.SCIDOC_TEST_EXPORTS, "Requires Pandoc.");
  test.setTimeout(150_000);
  const title = "Equity within digital health technology within the WHO European Region: a scoping review";
  for (const style of ["apa", "vancouver"] as const) {
    const snapshot = newManuscript();
    snapshot.citationStyle = style;
    snapshot.references = [{ id: "who2022", type: "report", title, publisher: "WHO Regional Office for Europe",
      "publisher-place": "Copenhagen", number: "WHO/EURO:2022-6810-46576-67595",
      issued: { "date-parts": [[2022]] }, URL: "https://iris.who.int/handle/10665/365326",
      license: "CC BY-NC-SA 3.0 IGO" }];
    snapshot.document = { type: "doc", content: [{ type: "paragraph", content: [
      { type: "text", text: "The report finds inequities " }, { type: "citation", attrs: { items: [{ referenceId: "who2022" }] } },
      { type: "text", text: "." },
    ] }] };
    await save(request, snapshot);
    const word = await request.post("/api/export?format=docx");
    expect(word.ok(), await word.text()).toBe(true);
    const xml = strFromU8(unzipSync(await word.body())["word/document.xml"]);
    expect(xml).toContain(title);
    expect(xml).toContain("WHO Regional Office for Europe");
    expect(xml).not.toContain("CC BY-NC-SA 3.0 IGO");
    const latex = await request.post("/api/export?format=latex");
    expect(latex.ok(), await latex.text()).toBe(true);
    const bundle = unzipSync(await latex.body());
    expect(strFromU8(bundle["main.tex"])).toContain("\\autocite{who2022}");
    // BibTeX protects capitalised words with braces, e.g. {WHO} {European} {Region}.
    const source = strFromU8(bundle["references.bib"]).replace(/\s+/gu, " ").replace(/[{}]/gu, "");
    expect(source).toContain(title);
    expect(source).toContain("WHO Regional Office for Europe");
    expect(source).not.toContain("CC BY-NC-SA 3.0 IGO");
    if (style === "vancouver" && (tectonicAvailable || process.env.SCIDOC_TEST_EXPORTS)) {
      const pdf = await request.post("/api/export?format=pdf", { timeout: 125_000 });
      expect(pdf.ok(), await pdf.text()).toBe(true);
      expect((await pdf.body()).subarray(0, 5).toString()).toBe("%PDF-");
    }
  }
});

test("reports actionable export errors for invalid profiles and missing citations", async ({ request }) => {
  const snapshot = manuscript(false);
  await save(request, { ...snapshot, references: [] });
  await writeFile(profile, "{} invalid");
  try {
    const invalid = await request.post("/api/export?format=docx");
    expect(invalid.status()).toBe(422);
    expect(await invalid.json()).toMatchObject({ error: expect.stringContaining("Fix export-profile.json") });
  } finally {
    await rm(profile, { force: true });
  }
  if (pandocAvailable) {
    const missing = await request.post("/api/export?format=docx");
    expect(missing.status()).toBe(422);
    expect(await missing.json()).toMatchObject({ error: expect.stringContaining('missing citation "chen2021"') });
  }
});

test("uses the configured Word reference, LaTeX template, and citation style", async ({ request }) => {
  test.skip(!pandocAvailable && !process.env.SCIDOC_TEST_EXPORTS, "Requires Pandoc.");
  const snapshot = manuscript(false);
  snapshot.document.content = snapshot.document.content?.slice(0, 3);
  await save(request, snapshot);
  const wordReference = "scidoc-test-reference.docx";
  const latexTemplate = "scidoc-test-template.latex";
  const ref = spawnSync(toolCommand("pandoc"), ["--print-default-data-file=reference.docx"]);
  const template = spawnSync(toolCommand("pandoc"), ["--print-default-template=latex"], { encoding: "utf8" });
  expect(ref.status).toBe(0);
  expect(template.status).toBe(0);
  const reference = unzipSync(ref.stdout);
  const xml = strFromU8(reference["word/document.xml"]).replace(/<w:pgSz\b[^>]*\/>/u, "")
    .replace("</w:sectPr>", '<w:pgSz w:w="13000" w:h="16800" /></w:sectPr>');
  expect(xml).toContain('w:w="13000"');
  reference["word/document.xml"] = strToU8(xml);
  try {
    await writeFile(`${workspace}/${wordReference}`, zipSync(reference));
    await writeFile(`${workspace}/${latexTemplate}`, template.stdout.replace("\\begin{document}", "\\begin{document}\nJournal profile marker"));
    await writeFile(profile, JSON.stringify({ wordReference, latexTemplate, citationStyle: "ieee" }));
    const docx = await request.post("/api/export?format=docx");
    expect(docx.ok(), docx.ok() ? undefined : await docx.text()).toBe(true);
    const document = strFromU8(unzipSync(await docx.body())["word/document.xml"]);
    expect(document).toContain('w:w="13000"');
    expect(document).toContain("[1]");
    const latex = await request.post("/api/export?format=latex");
    expect(latex.ok(), latex.ok() ? undefined : await latex.text()).toBe(true);
    expect(strFromU8(unzipSync(await latex.body())["main.tex"])).toContain("Journal profile marker");
  } finally {
    for (const name of [profile, `${workspace}/${wordReference}`, `${workspace}/${latexTemplate}`]) {
      await rm(name, { force: true });
    }
  }
});

test("saves pending edits before exporting", async ({ request, page }) => {
  await save(request, newManuscript());
  await page.route("**/api/export?format=latex", (route) => route.fulfill({
    contentType: "application/zip", body: "Test archive",
  }));
  await page.goto("/");
  await page.getByRole("textbox", { name: "Title", exact: true }).fill("Submission");
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  const download = page.waitForEvent("download");
  await page.getByRole("menuitem", { name: "LaTeX (ZIP)" }).click();
  expect((await download).suggestedFilename()).toBe("manuscript-latex.zip");
  await expect(page.getByText("All changes saved", { exact: true })).toBeVisible();
  expect((await (await request.get("/api/manuscript")).json()).metadata.title).toBe("Submission");
});
