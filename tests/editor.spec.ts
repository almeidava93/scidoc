import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { newManuscript } from "../shared/manuscript.ts";

test.beforeEach(async ({ request }) => {
  const response = await request.get("/api/manuscript");
  expect(response.ok()).toBe(true);
  const reset = await request.put("/api/manuscript", {
    headers: { "If-Match": response.headers().etag },
    data: newManuscript(),
  });
  expect(reset.ok()).toBe(true);
});

test("opens the workspace and formats a manuscript", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("status")).toHaveText("Local workspace");

  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await editor.fill("Methods");
  await page.getByLabel("Text style").selectOption("heading1");
  const heading = editor.getByRole("heading", { level: 1 });
  await expect(heading).toHaveText("1 Methods");
  await expect(heading).toHaveAttribute("data-target-id", /.+/);

  await editor.press("End");
  await editor.press("Enter");
  await page.getByRole("button", { name: "Bold" }).click();
  await page.keyboard.insertText("Calibration results");
  await expect(editor.locator("strong")).toHaveText("Calibration results");
  await expect(page.getByRole("button", { name: "Bold" })).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("button", { name: "Bullets" }).click();
  await expect(editor.getByRole("listitem")).toHaveText("Calibration results");

  await editor.press("End");
  await page.getByRole("button", { name: "Equation", exact: true }).click();
  await expect(editor.locator("[data-equation]")).toBeVisible();
  await page.getByRole("button", { name: "Table", exact: true }).click();
  await expect(editor.getByRole("table")).toBeVisible();
});

test("serves the workspace API from the local app", async ({ request }) => {
  const response = await request.get("/api/workspace");
  expect(response.ok()).toBe(true);
  expect(response.headers()["cache-control"]).toBe("no-store");
  expect(await response.json()).toEqual({ manuscriptTitle: "Untitled manuscript" });
  expect((await request.get("/api/missing")).status()).toBe(404);
});

test("inserts a link to the selected manuscript target", async ({ page }) => {
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await editor.fill("Methods");
  await page.getByLabel("Text style").selectOption("heading1");
  const heading = editor.getByRole("heading", { name: "1 Methods" });
  await expect(heading).toHaveAttribute("id", /^scidoc-target-/);

  await editor.press("End");
  await editor.press("Enter");
  await page.keyboard.insertText("See ");
  await page.getByLabel("Insert cross-reference").selectOption({ label: "Section 1 · Methods" });
  const link = editor.getByRole("link", { name: "Section 1", exact: true });
  await expect(link).toHaveAttribute("href", `#${await heading.getAttribute("id")}`);
  await link.click();
  await expect(page).toHaveURL(/#scidoc-target-/);
});

test("saves a title and edits and reloads them", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Title").fill("Calibration notes");
  const author = page.getByRole("textbox", { name: "Add author" });
  await author.fill("Mira Chen");
  await author.press("Enter");
  await author.fill("Rafael Silva");
  await author.press("Enter");
  await page.getByLabel("Abstract").fill("A fictional calibration study.");
  await page.getByRole("textbox", { name: "Manuscript" }).fill("Record both protocols.");
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByText("All changes saved", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Title")).toHaveValue("Calibration notes");
  await expect(page.getByRole("list", { name: "Authors" }).getByRole("listitem")).toHaveText(["Mira Chen", "Rafael Silva", ""]);
  await expect(page.getByLabel("Abstract")).toHaveValue("A fictional calibration study.");
  await expect(page.getByRole("textbox", { name: "Manuscript" })).toHaveText("Record both protocols.");
});

test("round-trips the scientific manuscript and rejects a stale save", async ({ request, page }) => {
  const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
  const content = [
    { type: "heading", attrs: { level: 1, id: "sec-methods" }, content: [{ type: "text", text: "Methods" }] },
    { type: "heading", attrs: { level: 2, id: "sec-calibration" }, content: [{ type: "text", text: "Calibration" }] },
    { type: "paragraph", content: [
      { type: "citation", attrs: { items: [{ referenceId: "chen2021" }, { referenceId: "silva2023", locator: "12–14", label: "page" }] } },
      { type: "crossReference", attrs: { targetId: "eq-mean" } },
      { type: "crossReference", attrs: { targetId: "sec-calibration" } },
      { type: "crossReference", attrs: { targetId: "fig-observations" } },
      { type: "crossReference", attrs: { targetId: "tbl-summary" } },
    ] },
    { type: "equation", attrs: { id: "eq-mean" }, content: [{ type: "text", text: "\\bar{x} = \\frac{1}{n}\\sum_{i=1}^n x_i" }] },
    { type: "figure", attrs: { id: "fig-protocol", data: { asset: "figures/protocol.png", alt: "Protocol sketch", caption: "Calibration setup" } } },
    { type: "table", attrs: { id: "tbl-setup", caption: "Protocol settings." }, content: [
      { type: "tableRow", content: [{ type: "tableHeader", content: [paragraph("Targets")] }] },
      { type: "tableRow", content: [{ type: "tableCell", content: [paragraph("4")] }] },
    ] },
    { type: "heading", attrs: { level: 1, id: "sec-results" }, content: [{ type: "text", text: "Results" }] },
    { type: "equation", attrs: { id: "eq-difference" }, content: [{ type: "text", text: "x-y" }] },
    { type: "figure", attrs: { id: "fig-observations", data: { asset: "figures/calibration.png", alt: "Two curves", caption: "Calibration readings" } } },
    { type: "table", attrs: { id: "tbl-summary", caption: "Summary of the calibration readings." }, content: [
      { type: "tableRow", content: [
        { type: "tableHeader", content: [paragraph("Protocol")] },
        { type: "tableHeader", content: [paragraph("Mean reading")] },
      ] },
      { type: "tableRow", content: [
        { type: "tableCell", content: [paragraph("A")] },
        { type: "tableCell", content: [paragraph("2.5")] },
      ] },
    ] },
  ];
  const manuscript = {
    schemaVersion: 1,
    metadata: { title: "Comparing Two Measurement Protocols", authors: ["Mira Chen", "Rafael Silva"], abstract: "A fictional calibration study." },
    document: { type: "doc", content },
    references: [
      { id: "chen2021", type: "article-journal", title: "Sampling Strategies for Bench Calibration", issued: { "date-parts": [[2021]] } },
      { id: "silva2023", type: "article-journal", title: "Comparing Repeated Measurements Across Protocols", issued: { "date-parts": [[2023]] } },
    ],
  };
  const current = await request.get("/api/manuscript");
  const headers = { "If-Match": current.headers().etag };
  const saved = await request.put("/api/manuscript", { headers, data: manuscript });
  expect(saved.ok()).toBe(true);
  const reloaded = await request.get("/api/manuscript");
  expect(reloaded.headers().etag).toBe(saved.headers().etag);
  // A schema version 1 snapshot is migrated on save to the current version, which adds the document language
  // and turns author names into authors with details.
  const migrated = { ...manuscript, schemaVersion: 5, metadata: { ...manuscript.metadata, language: "en-US",
    authors: manuscript.metadata.authors.map((name) => ({ name, affiliations: [] })) } };
  expect(await reloaded.json()).toMatchObject(migrated);
  const onDisk = await readFile(".scidoc/test-workspace/manuscript.json", "utf8");
  expect(JSON.parse(onDisk)).toMatchObject(migrated);

  const stale = await request.put("/api/manuscript", {
    headers,
    data: { ...manuscript, metadata: { ...manuscript.metadata, title: "Stale title" } },
  });
  expect(stale.status()).toBe(412);
  const invalid = await request.put("/api/manuscript", {
    headers: { "If-Match": saved.headers().etag },
    data: { ...migrated, schemaVersion: 6 },
  });
  expect(invalid.status()).toBe(422);
  const invalidEquation = await request.put("/api/manuscript", {
    headers: { "If-Match": saved.headers().etag },
    data: { ...manuscript, document: { type: "doc", content: [{ type: "equation", content: [paragraph("Invalid")] }] } },
  });
  expect(invalidEquation.status()).toBe(422);

  await page.goto("/");
  await expect(page.getByRole("heading", { name: manuscript.metadata.title })).toBeVisible();
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await expect(editor.getByText("Calibration readings", { exact: true })).toBeVisible();
  await expect(editor.getByRole("cell", { name: "2.5" })).toBeVisible();
  await expect(editor.getByRole("link", { name: "Equation 1", exact: true })).toHaveAttribute("href", "#scidoc-target-eq-mean");
  await expect(editor.getByRole("link", { name: "Figure 2", exact: true })).toHaveAttribute("href", "#scidoc-target-fig-observations");
  await expect(editor.getByRole("link", { name: "Table 2", exact: true })).toHaveAttribute("href", "#scidoc-target-tbl-summary");
  await expect(editor.locator("[data-citation]")).toContainText("pp. 12–14");

  const outline = page.getByRole("navigation", { name: "Manuscript outline" });
  await outline.getByRole("link", { name: "1.1 Calibration" }).click();
  await expect(page).toHaveURL(/#scidoc-target-sec-calibration$/);
  await outline.getByRole("button", { name: "Move Results up" }).click();
  await expect(outline.getByRole("link", { name: "2.1 Calibration" })).toHaveAttribute("href", "#scidoc-target-sec-calibration");
  await expect(editor.getByRole("link", { name: "Equation 2", exact: true })).toHaveAttribute("href", "#scidoc-target-eq-mean");
  await expect(editor.getByRole("link", { name: "Section 2.1", exact: true })).toHaveAttribute("href", "#scidoc-target-sec-calibration");
  await expect(editor.getByRole("link", { name: "Figure 1", exact: true })).toHaveAttribute("href", "#scidoc-target-fig-observations");
  await expect(editor.getByRole("link", { name: "Table 1", exact: true })).toHaveAttribute("href", "#scidoc-target-tbl-summary");
  await expect(editor.getByRole("textbox", { name: "Table 1 caption" })).toHaveValue("Summary of the calibration readings.");

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("All changes saved", { exact: true })).toBeVisible();
  await page.reload();
  await expect(outline.getByRole("link", { name: "2.1 Calibration" })).toBeVisible();
  await editor.getByRole("heading", { name: "2.1 Calibration" }).click();
  await page.getByLabel("Text style").selectOption("paragraph");
  await expect(editor.getByText("Missing reference (sec-calibration)")).toBeVisible();
});

test("formats citations and rebuilds the bibliography in document order", async ({ page, request }) => {
  const snapshot = newManuscript();
  snapshot.references = [
    { id: "chen", type: "book", title: "Sampling strategies", author: [{ family: "Chen" }], issued: { "date-parts": [[2021]] } },
    { id: "silva", type: "book", title: "Repeated measurements", author: [{ family: "Silva" }], issued: { "date-parts": [[2023]] } },
    { id: "unused", type: "book", title: "Uncited work" },
  ];
  const paragraph = (...ids: string[]) => ({
    type: "paragraph",
    content: [{ type: "citation", attrs: { items: ids.map((referenceId) => ({ referenceId })) } }],
  });
  snapshot.document.content = [
    { type: "heading", attrs: { level: 1, id: "methods" }, content: [{ type: "text", text: "Methods" }] },
    paragraph("chen"),
    { type: "heading", attrs: { level: 1, id: "results" }, content: [{ type: "text", text: "Results" }] },
    paragraph("silva", "unknown"),
    paragraph("chen"),
  ];
  const current = await request.get("/api/manuscript");
  const saved = await request.put("/api/manuscript", { headers: { "If-Match": current.headers().etag }, data: snapshot });
  expect(saved.ok()).toBe(true);

  await page.goto("/");
  const citations = page.locator("[data-citation]");
  const bibliography = page.getByRole("region", { name: "Bibliography" });
  const entries = bibliography.locator(".csl-entry");
  await expect(citations).toHaveText(["(Chen, 2021)", "(Silva, 2023) [Missing citation: unknown]", "(Chen, 2021)"]);
  await expect(entries).toHaveCount(2);
  await expect(entries.first()).toContainText("Sampling strategies");

  await page.getByRole("button", { name: "References", exact: true }).click();
  const style = page.getByRole("dialog", { name: "Reference library" }).getByLabel("Citation style");
  for (const [id, label] of [
    ["american-medical-association", "1"],
    ["ieee", "[1]"],
    ["nature", "1"],
    ["american-chemical-society", "1"],
    ["elsevier-harvard", "(Chen, 2021)"],
    ["chicago-author-date", "(Chen 2021)"],
    ["modern-language-association", "(Chen)"],
  ]) {
    await style.selectOption(id);
    await expect(citations.first()).toHaveText(label);
    await expect(entries.first()).toContainText(/sampling strategies/i);
    await expect(entries).toHaveCount(2);
    if (label === "1") await expect(citations.first().locator("sup")).toHaveText("1");
  }

  await style.selectOption("vancouver");
  await expect(citations).toHaveText(["(1)", "(2) [Missing citation: unknown]", "(1)"]);
  await page.getByRole("button", { name: "Move Results up" }).click();
  await expect(citations).toHaveText(["(1) [Missing citation: unknown]", "(2)", "(2)"]);
  await expect(entries.first()).toContainText("Repeated measurements");
  await expect(entries.last()).toContainText("Sampling strategies");

  await style.selectOption("nature");
  await page.getByRole("dialog", { name: "Reference library" }).getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("All changes saved")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "References", exact: true })).toContainText("Nature");
  await page.getByRole("button", { name: "References", exact: true }).click();
  await expect(style).toHaveValue("nature");
  await expect(citations.first()).toHaveText("1 [Missing citation: unknown]");
  await expect(citations.first().locator("sup")).toHaveText("1");
});

test("imports a BibTeX library and saves a citation group with locators", async ({ page, request }) => {
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await editor.fill("Calibration followed earlier work ");
  await page.getByRole("button", { name: "References", exact: true }).click();
  const library = page.getByRole("dialog", { name: "Reference library" });
  await library.getByLabel("Import bibliography").setInputFiles("fixtures/export/references.bib");
  await expect(library.getByText("Imported 2 references.")).toBeVisible();

  const search = library.getByLabel("Filter library");
  await search.fill("Chen 2021");
  await expect(library.getByRole("checkbox")).toHaveCount(1);
  await library.getByRole("checkbox", { name: /Sampling Strategies/ }).check();
  await library.getByLabel("Locator for chen2021").fill("21–23");
  await search.fill("silva2023");
  await library.getByRole("checkbox", { name: /Comparing Repeated Measurements/ }).check();
  await library.getByLabel("Locator type for silva2023").selectOption("section");
  await library.getByLabel("Locator for silva2023").fill("2");
  await library.getByRole("button", { name: "Insert citation" }).click();
  await expect(library).not.toBeVisible();
  const citation = editor.locator("[data-citation]");
  await expect(citation).toHaveText("(Chen, 2021, pp. 21–23; Silva, 2023, Section 2)");
  await expect(editor).toHaveText("Calibration followed earlier work (Chen, 2021, pp. 21–23; Silva, 2023, Section 2)");

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("All changes saved")).toBeVisible();
  await page.reload();
  await citation.getByRole("button").hover();
  const details = page.getByRole("dialog", { name: "Citation details" });
  await expect(details).toContainText("Sampling Strategies for Bench Calibration");
  await expect(details).toContainText("Comparing Repeated Measurements Across Protocols");
  await expect(citation).not.toHaveAttribute("data-missing-citation");
  const saved = await (await request.get("/api/manuscript")).json();
  expect(saved.references).toMatchObject([
    { id: "chen2021", type: "article-journal", author: [{ family: "Chen" }], issued: { "date-parts": [[2021]] } },
    { id: "silva2023", type: "article-journal", author: [{ family: "Silva" }] },
  ]);
  expect(saved.document.content[0].content[1].attrs.items).toEqual([
    { referenceId: "chen2021", label: "page", locator: "21–23" },
    { referenceId: "silva2023", label: "section", locator: "2" },
  ]);

  await details.getByRole("button", { name: "Edit citation" }).click();
  const edit = page.getByRole("dialog", { name: "Edit citation" });
  await expect(edit.getByLabel("Locator for chen2021")).toHaveValue("21–23");
  await edit.getByRole("button", { name: "Remove silva2023 from citation group" }).click();
  await edit.getByLabel("Locator for chen2021").fill("24");
  await edit.getByRole("button", { name: "Update citation" }).click();
  await expect(citation).toHaveText("(Chen, 2021, p. 24)");
  await citation.getByRole("button").hover();
  await details.getByRole("button", { name: "Edit citation" }).click();
  await edit.getByRole("checkbox", { name: /Comparing Repeated Measurements/ }).check();
  await edit.getByRole("button", { name: "Update citation" }).click();
  await expect(citation).toHaveCount(1);
  await expect(citation).toHaveText("(Chen, 2021, p. 24; Silva, 2023)");
  await citation.getByRole("button").hover();
  await details.getByRole("button", { name: "Remove citation", exact: true }).click();
  await expect(citation).toHaveCount(0);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("All changes saved")).toBeVisible();
  const afterRemoval = await (await request.get("/api/manuscript")).json();
  expect(afterRemoval.references).toHaveLength(2);
});

test("reports malformed and duplicate entries while keeping the original references", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "References", exact: true }).click();
  const library = page.getByRole("dialog", { name: "Reference library" });
  const file = library.getByLabel("Import bibliography");
  await file.setInputFiles("fixtures/export/references.bib");
  await expect(library.getByText("Imported 2 references.")).toBeVisible();

  await file.setInputFiles({
    name: "broken.bib",
    mimeType: "application/x-bibtex",
    buffer: Buffer.from("@article{broken,title={unclosed}"),
  });
  await expect(library.getByRole("alert")).toContainText("Could not import broken.bib");
  await expect(library.getByRole("alert")).toContainText(/line 1/);
  await expect(library.getByRole("checkbox")).toHaveCount(2);

  await file.setInputFiles({
    name: "mixed.bib",
    mimeType: "application/x-bibtex",
    buffer: Buffer.from([
      "@misc{chen2021,title={Do not replace the original}}",
      "@misc{empty,}",
      "@unsupported{unknown,title={Unsupported type}}",
      "@misc{new-entry,title={A valid reference}}",
    ].join("\n")),
  });
  const warnings = library.getByRole("list", { name: "Import warnings" });
  await expect(library.getByText("Imported 1 reference.")).toBeVisible();
  await expect(warnings).toContainText("chen2021: duplicate key");
  await expect(warnings).toContainText("empty: missing bibliographic information");
  await expect(warnings).toContainText("unknown: unsupported entry type");
  await expect(library.getByRole("checkbox", { name: /Sampling Strategies/ })).toBeVisible();
  await expect(library.getByRole("checkbox", { name: /A valid reference/ })).toBeVisible();
  await expect(library.getByText("Do not replace the original")).toHaveCount(0);
});

test("imports RIS, CSL JSON, and PubMed files into one library", async ({ page, request }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "References", exact: true }).click();
  const library = page.getByRole("dialog", { name: "Reference library" });
  const file = library.getByLabel("Import bibliography");
  await file.setInputFiles({
    name: "zotero.ris", mimeType: "application/x-research-info-systems",
    buffer: Buffer.from("TY  - JOUR\nTI  - Calibration from RIS\nAU  - Adams, Ava\nPY  - 2022\nER  - \n"),
  });
  await expect(library.getByRole("checkbox", { name: /Calibration from RIS/ })).toBeVisible();
  await file.setInputFiles({
    name: "library.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify([{ id: 37, type: "book", title: "Calibration from CSL JSON" }])),
  });
  await expect(library.getByRole("checkbox", { name: /Calibration from CSL JSON/ })).toBeVisible();
  await file.setInputFiles({
    name: "pubmed.nbib", mimeType: "text/plain",
    buffer: Buffer.from([
      "PMID- 30692601", "DP  - 2019 Jan 28", "TI  - Calibration",
      "      from a PubMed export.", "FAU - Chen, Mira", "JT  - Example journal", "LID - 10.1000/example [doi]",
    ].join("\n")),
  });
  await expect(library.getByRole("checkbox", { name: /Calibration from a PubMed export/ })).toBeVisible();
  await library.getByLabel("Filter library").fill("2022");
  await expect(library.getByRole("checkbox")).toHaveCount(1);
  await library.getByLabel("Filter library").fill("https://pubmed.ncbi.nlm.nih.gov/30692601/");
  await expect(library.getByRole("checkbox")).toHaveCount(1);
  await expect(library.getByRole("checkbox", { name: /Calibration from a PubMed export/ })).toBeVisible();

  await library.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("All changes saved")).toBeVisible();
  const saved = await (await request.get("/api/manuscript")).json();
  expect(saved.references).toMatchObject([
    { id: expect.stringMatching(/^ref:/), type: "article-journal", title: "Calibration from RIS" },
    { id: "37", type: "book", title: "Calibration from CSL JSON" },
    { id: "pmid:30692601", PMID: "30692601", title: "Calibration from a PubMed export.", DOI: "10.1000/example", issued: { "date-parts": [[2019, 1, 28]] } },
  ]);
});

test("searches PubMed and adds a result that can be cited", async ({ page }) => {
  const queries: string[] = [];
  await page.route("**/api/references/pubmed?*", async (route) => {
    queries.push(new URL(route.request().url()).searchParams.get("q") ?? "");
    await route.fulfill({ json: { references: [{
      id: "pmid:30692601", PMID: "30692601", type: "article-journal", title: "Growth of copper oxide nanowires",
      URL: "https://pubmed.ncbi.nlm.nih.gov/30692601/", issued: { "date-parts": [[2019]] },
    }] } });
  });
  await page.goto("/");
  await page.getByRole("textbox", { name: "Manuscript" }).fill("A published result ");
  await page.getByRole("button", { name: "References", exact: true }).click();
  const library = page.getByRole("dialog", { name: "Reference library" });
  const query = library.getByLabel("Search PubMed");
  await query.fill("copper oxide nanowires");
  await query.press("Enter");
  await expect(library.getByText("1 PubMed result.")).toBeVisible();
  await library.getByRole("button", { name: "Add to library" }).click();
  await expect(library.getByRole("button", { name: "In library" })).toBeDisabled();
  await query.fill("30692601");
  await library.getByRole("button", { name: "Search", exact: true }).click();
  await expect(library.getByRole("button", { name: "In library" })).toBeVisible();
  expect(queries).toEqual(["copper oxide nanowires", "30692601"]);
  await expect(library.getByText("ticked to cite")).toBeVisible();

  await library.getByRole("tab", { name: /^Library/u }).click();
  await library.getByLabel("Filter library").fill("PMID: 30692601");
  await library.getByRole("checkbox", { name: /Growth of copper oxide/ }).check();
  await library.getByRole("button", { name: "Insert citation" }).click();
  await expect(page.locator("[data-citation]")).toHaveText("(Growth of Copper Oxide Nanowires, 2019)");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("All changes saved")).toBeVisible();
  await page.reload();
  await page.locator("[data-citation]").getByRole("button").hover();
  await expect(page.getByRole("dialog", { name: "Citation details" })).toContainText("Growth of copper oxide nanowires");
});

test("explains when an older local server has no PubMed endpoint", async ({ page }) => {
  await page.route("**/api/references/pubmed?*", (route) => route.fulfill({ status: 404, body: "" }));
  await page.goto("/");
  await page.getByRole("button", { name: "References", exact: true }).click();
  const library = page.getByRole("dialog", { name: "Reference library" });
  const search = library.getByLabel("Search PubMed");
  await search.fill("https://pubmed.ncbi.nlm.nih.gov/43064704/");
  await search.press("Enter");
  await expect(library.getByRole("alert")).toContainText("Open the latest preview or restart SciDoc to search PubMed.");
});

test("explains citation locators on hover and keyboard focus", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "References", exact: true }).click();
  const library = page.getByRole("dialog", { name: "Reference library" });
  await library.getByLabel("Import bibliography").setInputFiles("fixtures/export/references.bib");
  await library.getByRole("checkbox", { name: /Sampling Strategies/ }).check();

  const info = library.getByRole("button", { name: "About locator type and locator" });
  const tip = library.getByRole("tooltip");
  await expect(tip).toBeHidden();
  await info.hover();
  await expect(tip).toContainText("pages 12–14, chapter 3, or section 2.1");
  await tip.hover();
  await expect(tip).toBeVisible();
  await library.getByRole("heading", { name: "Reference library" }).hover();
  await expect(tip).toBeHidden();

  await info.focus();
  await expect(tip).toContainText("Leave Locator blank to cite the whole work.");
  await info.press("Escape");
  await expect(tip).toBeHidden();
  await expect(library).toBeVisible();
});

test("adds a DOI lookup to the library and cites it", async ({ page, request }) => {
  await page.route("**/api/references/doi?*", (route) => route.fulfill({ json: { references: [{
    id: "doi:10.1000/example", DOI: "10.1000/example", type: "article-journal", title: "A DOI lookup result",
  }] } }));
  await page.goto("/");
  await page.getByRole("button", { name: "References", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Reference library" });
  await dialog.getByLabel("Source", { exact: true }).selectOption("doi");
  await dialog.getByLabel("DOI or DOI link").fill("https://doi.org/10.1000/example");
  await dialog.getByRole("button", { name: "Search", exact: true }).click();
  await dialog.getByRole("button", { name: "Add to library" }).click();
  await expect(dialog.getByRole("button", { name: "In library" })).toBeDisabled();
  await dialog.getByRole("tab", { name: /^Library/u }).click();
  await expect(dialog.getByRole("checkbox", { name: /A DOI lookup result/ })).toBeChecked();
  await dialog.getByRole("button", { name: "Insert citation" }).click();
  await expect(page.locator("[data-citation]")).toHaveText("(A DOI Lookup Result, n.d.)");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("All changes saved")).toBeVisible();
  expect((await (await request.get("/api/manuscript")).json()).references).toMatchObject([{ DOI: "10.1000/example" }]);
});

test("adds, cites, and reloads a webpage without duplicating it", async ({ page, request }) => {
  await page.route("**/api/references/webpage?*", (route) => route.fulfill({ json: {} }));
  await page.goto("/");
  await page.getByRole("button", { name: "References", exact: true }).click();
  const library = page.getByRole("dialog", { name: "Reference library" });
  await library.getByLabel("Source", { exact: true }).selectOption("webpage");
  const form = library.getByRole("form", { name: "Webpage details" });
  async function add(title: string) {
    await form.getByLabel("Webpage URL").fill("https://example.org/guide");
    await form.getByLabel("Page title").fill(title);
    await form.getByRole("button", { name: "Add webpage to library" }).click();
  }
  await form.getByLabel("Website name").fill("Example Project");
  await form.getByLabel("Author or organization (one per line)").fill("Example Research Group");
  await form.getByLabel("Publication date").fill("2024-03-09");
  await form.getByLabel("Access date").fill("2026-12-08");
  await add("Calibration guide");
  // A form's reference goes into the library, which the drawer then shows, the new reference ticked and marked.
  await expect(library.getByRole("tab", { name: /^Library/u })).toHaveAttribute("aria-selected", "true");
  const row = library.getByRole("listitem").filter({ hasText: "Calibration guide" });
  await expect(row).toContainText("New");
  await expect(row).toContainText("Not cited");
  await expect(library.getByRole("checkbox", { name: /Calibration guide/ })).toBeChecked();
  await library.getByRole("tab", { name: /Add references/u }).click();
  await add("Duplicate title");
  await expect(library.getByText("This webpage is already in the library.")).toBeVisible();
  await library.getByRole("tab", { name: /^Library/u }).click();
  await library.getByRole("button", { name: "Insert citation" }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("All changes saved")).toBeVisible();
  const saved = await (await request.get("/api/manuscript")).json();
  expect(saved.references).toMatchObject([{
    type: "webpage", title: "Calibration guide", URL: "https://example.org/guide",
    author: [{ literal: "Example Research Group" }], "container-title": "Example Project",
    issued: { "date-parts": [[2024, 3, 9]] }, accessed: { "date-parts": [[2026, 12, 8]] },
  }]);
  await page.reload();
  await page.locator("[data-citation]").getByRole("button").hover();
  await expect(page.getByRole("link", { name: "Open webpage" })).toHaveAttribute("href", "https://example.org/guide");
});

test("fills webpage metadata from the URL without overwriting manual fields", async ({ page }) => {
  await page.route("**/api/references/webpage?*", (route) => {
    const url = new URL(route.request().url()).searchParams.get("q");
    return route.fulfill({ json: url?.endsWith("/second") ? { site: "Other site" } : {
      title: "Publisher title", author: "Mira Chen", site: "Calibration Lab", issued: "2024-03",
    } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "References", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Reference library" });
  await dialog.getByLabel("Source", { exact: true }).selectOption("webpage");
  const form = dialog.getByRole("form", { name: "Webpage details" });
  await form.getByLabel("Page title").fill("My title");
  await form.getByLabel("Webpage URL").fill("https://example.org/guide");
  await form.getByLabel("Webpage URL").press("Tab");
  await expect(form.getByLabel("Website name")).toHaveValue("Calibration Lab");
  await expect(form.getByLabel("Author or organization (one per line)")).toHaveValue("Mira Chen");
  await expect(form.getByLabel("Publication date")).toHaveValue("2024-03");
  await expect(form.getByLabel("Access date")).toHaveValue(/^\d{4}-\d{2}-\d{2}$/);
  await expect(form.getByLabel("Page title")).toHaveValue("My title");
  await form.getByLabel("Webpage URL").fill("https://example.org/second");
  await form.getByLabel("Webpage URL").press("Tab");
  await expect(form.getByLabel("Website name")).toHaveValue("Other site");
  await expect(form.getByLabel("Author or organization (one per line)")).toHaveValue("");
  await expect(form.getByLabel("Page title")).toHaveValue("My title");
});

test("inserts links from the keyboard and shows a placeholder in an empty manuscript", async ({ page, request }) => {
  const current = await request.get("/api/manuscript");
  await request.put("/api/manuscript", { headers: { "If-Match": current.headers().etag }, data: newManuscript() });
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Manuscript", exact: true });
  await expect(editor.locator("p[data-placeholder]")).toHaveAttribute("data-placeholder", /Start writing/u);
  await editor.fill("See the protocol.");
  await page.keyboard.press("Shift+Home");
  await page.keyboard.press("ControlOrMeta+k");
  const dialog = page.getByRole("dialog", { name: "Insert link" });
  await dialog.getByLabel("Web address").fill("javascript:alert(1)");
  await dialog.getByRole("button", { name: "Apply" }).click();
  await expect(dialog.getByRole("alert")).toContainText("http://, https://, or mailto:");
  await dialog.getByLabel("Web address").fill("example.org/protocol");
  await dialog.getByRole("button", { name: "Apply" }).click();
  await expect(editor.getByRole("link", { name: "See the protocol." })).toHaveAttribute("href", "https://example.org/protocol");
});

test("autosaves edits without pressing Save", async ({ page, request }) => {
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await editor.fill("Saved on its own.");
  await expect(page.getByText("Unsaved changes", { exact: true })).toBeVisible();
  await expect(page.getByText("All changes saved", { exact: true })).toBeVisible();
  await page.keyboard.type(" Still typing during a save.");
  await expect(editor).toHaveText("Saved on its own. Still typing during a save.");
  await expect(page.getByText("All changes saved", { exact: true })).toBeVisible();
  await page.reload();
  await expect(editor).toHaveText("Saved on its own. Still typing during a save.");
  const saved = await (await request.get("/api/manuscript")).json();
  expect(JSON.stringify(saved.document)).toContain("Still typing during a save.");
});

test("never overwrites a newer version saved in another window", async ({ page, browser }) => {
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await editor.fill("First window.");
  await expect(page.getByText("All changes saved", { exact: true })).toBeVisible();

  const other = await browser.newPage({ baseURL: new URL(page.url()).origin });
  await other.goto("/");
  const otherEditor = other.getByRole("textbox", { name: "Manuscript" });
  await expect(otherEditor).toHaveText("First window.");
  await otherEditor.click();
  await other.keyboard.press("ControlOrMeta+a");
  await other.keyboard.insertText("Second window wins.");
  await expect(other.getByText("All changes saved", { exact: true })).toBeVisible();

  await editor.press("End");
  await page.keyboard.type(" Late edit.");
  const conflict = page.getByRole("alert").filter({ hasText: "Another window saved a newer version" });
  await expect(conflict).toBeVisible();
  await expect(page.getByText("Not saved: changed in another window")).toBeVisible();
  await other.reload();
  await expect(other.getByRole("textbox", { name: "Manuscript" })).toHaveText("Second window wins.");

  await conflict.getByRole("button", { name: "Replace it with my version" }).click();
  await expect(conflict).toBeHidden();
  await expect(page.getByText("All changes saved", { exact: true })).toBeVisible();
  await other.reload();
  await expect(other.getByRole("textbox", { name: "Manuscript" })).toHaveText("First window. Late edit.");
  await other.close();
});
