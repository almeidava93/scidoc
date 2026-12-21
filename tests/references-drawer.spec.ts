import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { newManuscript } from "../shared/manuscript.ts";
import { arxivEntries, arxivId, createPreprintSearch, rxivDoi } from "../server/preprints.ts";

test.beforeEach(async ({ request }) => {
  const response = await request.get("/api/manuscript");
  const reset = await request.put("/api/manuscript", { headers: { "If-Match": response.headers().etag }, data: newManuscript() });
  expect(reset.ok()).toBe(true);
});

async function openLibrary(page: Page) {
  await page.getByRole("button", { name: "References", exact: true }).click();
  return page.getByRole("dialog", { name: "Reference library" });
}

test("every toolbar tool can be reached at any window width", async ({ page }) => {
  const tools = ["Undo", "Bold", "Font size", "Link", "Bullets", "Equation", "Table", "Figure", "Insert cross-reference"];
  const toolbar = page.getByRole("group", { name: "Manuscript formatting" });
  for (const width of [1280, 900, 600, 375]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/");
    // The toolbar never scrolls sideways: what doesn't fit is under More tools.
    await expect.poll(() => toolbar.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await expect(page.getByRole("button", { name: "References", exact: true })).toBeInViewport();
    // The button keeps its name; its style badge goes first when room is short.
    await expect(page.getByRole("button", { name: "References", exact: true }).getByText("References", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Comments/u })).toBeInViewport();
    const more = toolbar.getByRole("button", { name: "More tools" });
    if (width === 1280) await expect(more).toHaveCount(0);
    else {
      await more.click();
      await expect(toolbar.getByRole("group", { name: "More tools" })).toBeInViewport({ ratio: 1 });
    }
    for (const name of tools) {
      const tool = toolbar.getByLabel(name, { exact: true });
      await expect(tool, `${name} at ${width}px`).toBeVisible();
      await expect(tool, `${name} at ${width}px`).toBeInViewport();
    }
    if (width !== 1280) {
      await page.keyboard.press("Escape");
      await expect(toolbar.getByRole("group", { name: "More tools" })).toHaveCount(0);
    }
  }
  // A tool works from the More menu: a table goes into the manuscript.
  await page.getByRole("textbox", { name: "Manuscript" }).click();
  await toolbar.getByRole("button", { name: "More tools" }).click();
  await toolbar.getByRole("button", { name: "Table", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Manuscript" }).locator("table")).toHaveCount(1);
});

test("the drawer keeps the library and adding references apart", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("textbox", { name: "Manuscript" }).fill("Calibration varies ");
  // An empty library opens on adding references.
  const library = await openLibrary(page);
  await expect(library.getByRole("tab", { name: /Add references/u })).toHaveAttribute("aria-selected", "true");
  await expect(library.getByRole("button", { name: "Insert citation" })).toHaveCount(0);
  await library.getByLabel("Import bibliography").setInputFiles("fixtures/export/references.bib");
  // A file's references go to the library tab, marked new.
  await expect(library.getByRole("tab", { name: /^Library/u })).toHaveAttribute("aria-selected", "true");
  await expect(library.getByRole("tab", { name: /^Library/u })).toContainText("2");
  const row = library.getByRole("listitem").filter({ hasText: "Sampling Strategies" });
  await expect(row).toContainText("New");
  await expect(row).toContainText("Not cited");
  // A row reads as authors, year and journal, not its citation key.
  await expect(row).toContainText("Chen · 2021 · Example Journal of Measurement");
  await expect(row).not.toContainText("chen2021");
  // The citation being built shows by authors and year above its button, with the count.
  await library.getByRole("checkbox", { name: /Sampling Strategies/u }).check();
  await library.getByRole("checkbox", { name: /Comparing Repeated/u }).check();
  const tray = library.getByRole("group", { name: /In the new citation/u });
  await expect(tray.getByRole("listitem")).toHaveText(["Chen, 2021", "Silva, 2023"].map((name) => new RegExp(name, "u")));
  await expect(tray).toBeInViewport();
  await tray.getByRole("button", { name: "Remove Silva, 2023 from the citation" }).click();
  await expect(library.getByRole("checkbox", { name: /Comparing Repeated/u })).not.toBeChecked();
  await library.getByRole("checkbox", { name: /Comparing Repeated/u }).check();
  await library.getByRole("button", { name: "Insert citation (2)" }).click();
  await expect(page.locator("[data-citation]")).toHaveText("(Chen, 2021; Silva, 2023)");
  // Editing a citation starts from what it cites, without the library's settings.
  await page.locator("[data-citation]").getByRole("button").click();
  await page.getByRole("button", { name: "Edit citation" }).click();
  const edit = page.getByRole("dialog", { name: "Edit citation" });
  await expect(edit.getByRole("group", { name: /In this citation/u }).getByRole("listitem")).toHaveCount(2);
  await expect(edit.getByLabel("Citation style")).toHaveCount(0);
  await expect(edit.getByRole("checkbox", { name: /Sampling Strategies/u })).toHaveCount(0);
  await edit.getByRole("button", { name: "Remove Silva, 2023 from the citation" }).click();
  await edit.getByRole("button", { name: "Update citation" }).click();
  // Its citations are counted.
  const again = await openLibrary(page);
  await expect(again.getByRole("tab", { name: /^Library/u })).toHaveAttribute("aria-selected", "true");
  await expect(again.getByRole("listitem").filter({ hasText: "Sampling Strategies" })).toContainText("Cited once");
  await expect(again.getByRole("listitem").filter({ hasText: "Comparing Repeated" })).toContainText("Not cited");
  // Editing a reference hides the citing bar, so its own Save is the only action.
  await again.getByRole("button", { name: /^Edit Sampling Strategies/u }).click();
  await expect(again.getByRole("button", { name: "Insert citation" })).toHaveCount(0);
  await again.getByRole("button", { name: "Cancel" }).click();
  // The citation style is chosen here, and shown on the References button.
  await again.getByLabel("Citation style").selectOption("vancouver");
  await expect(page.getByRole("button", { name: "References", exact: true })).toContainText("Vancouver");
  await expect(page.locator("[data-citation]")).toHaveText("(1)");
});

test("pasted BibTeX is previewed, then added without duplicates", async ({ page, request }) => {
  test.setTimeout(60_000);
  await page.goto("/");
  const library = await openLibrary(page);
  await library.getByLabel("Import bibliography").setInputFiles("fixtures/export/references.bib");
  const bib = await readFile("fixtures/export/references.bib", "utf8");
  const extra = "@article{okafor2024,\n  author = {Okafor, Ada and Lima, Rui},\n  title = {Drift in Field Sensors},\n  journal = {Sensors},\n  year = {2024}\n}\n";
  // BibTeX pasted into the library's filter goes to the paste box, not the search.
  await expect(library.getByRole("tab", { name: /^Library/u })).toHaveAttribute("aria-selected", "true");
  const filter = library.getByLabel("Filter library");
  // A paste event of its own, as the system clipboard is shared by tests running side by side.
  await filter.evaluate((element, text) => {
    const data = new DataTransfer();
    data.setData("text/plain", text);
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, `${bib}\n${extra}`);
  await expect(filter).toHaveValue("");
  await expect(library.getByRole("tab", { name: /Add references/u })).toHaveAttribute("aria-selected", "true");
  const box = library.getByLabel("Paste BibTeX, RIS or CSL JSON");
  await expect(box).toHaveValue(/okafor2024/u);
  await expect(library.getByText("1 new reference · 2 already in your library")).toBeVisible();
  await expect(library.getByRole("list", { name: "References to add" })).toContainText("Drift in Field Sensors");
  await library.getByRole("button", { name: "Add 1 reference" }).click();
  await expect(library.getByRole("tab", { name: /^Library/u })).toContainText("3");
  await expect(library.getByRole("checkbox", { name: /Drift in Field Sensors/u })).toBeChecked();

  // Text that is no bibliography says so, and adds nothing.
  await library.getByRole("tab", { name: /Add references/u }).click();
  await expect(box).toHaveValue("");
  await box.fill("Just some words");
  await expect(library.getByRole("alert")).toContainText("doesn't look like BibTeX");
  await expect(library.getByRole("button", { name: "Add references" })).toBeDisabled();
  await box.fill("TY  - JOUR\nTI  - A pasted RIS record\nAU  - Chen, Mira\nPY  - 2020\nER  - \n");
  await expect(library.getByText("1 new reference")).toBeVisible();
  await library.getByRole("button", { name: "Add 1 reference" }).click();
  await expect(library.getByRole("checkbox", { name: /A pasted RIS record/u })).toBeVisible();

  const saved = async () => (await (await request.get("/api/manuscript")).json()).references as { id: string }[];
  await expect.poll(async () => (await saved()).length).toBe(4);
  expect((await saved()).map(({ id }) => id)).toEqual(expect.arrayContaining(["chen2021", "silva2023", "okafor2024"]));
});

test("searches preprints, finds one by its link, and adds its published version", async ({ page, request }) => {
  const asked: string[] = [];
  await page.route("**/api/references/preprints?*", (route) => {
    const url = new URL(route.request().url());
    asked.push(`${url.searchParams.get("q")} · ${url.searchParams.get("servers")}`);
    return route.fulfill({ json: { references: [{
      id: "doi:10.1101/2024.01.02.123456", type: "article", genre: "Preprint", publisher: "medRxiv",
      title: "Sensor drift in clinics", author: [{ family: "Okafor", given: "Ada" }], issued: { "date-parts": [[2024, 1, 2]] },
      DOI: "10.1101/2024.01.02.123456", published: { pmid: "30692601", label: "Scientific reports. 2024;9:1" },
    }] } });
  });
  await page.route("**/api/references/pubmed?*", (route) => route.fulfill({ json: { references: [{
    id: "pmid:30692601", PMID: "30692601", type: "article-journal", title: "Sensor drift in primary care clinics",
    "container-title": "Scientific reports", issued: { "date-parts": [[2024]] },
  }] } }));
  await page.goto("/");
  const library = await openLibrary(page);
  await library.getByLabel("Source", { exact: true }).selectOption("preprints");
  await library.getByLabel("Preprint server").selectOption("medrxiv");
  const search = library.getByLabel("Search preprints");
  await search.fill("sensor drift");
  await search.press("Enter");
  const results = library.getByRole("list", { name: "preprint results" });
  await expect(results).toContainText("medRxiv preprint");
  await expect(results).toContainText("Published: Scientific reports. 2024;9:1");
  await results.getByRole("button", { name: "Add published version" }).click();
  await expect(library.getByText(/Added “Sensor drift in primary care clinics”/u)).toBeVisible();
  await results.getByRole("button", { name: "Add preprint" }).click();
  await expect(results.getByRole("button", { name: "In library" })).toBeDisabled();

  // The source is remembered, and a preprint link is found from the PubMed search too.
  await expect.poll(async () => (await (await request.get("/api/manuscript")).json()).references.length).toBe(2);
  await page.reload();
  const reopened = await openLibrary(page);
  await reopened.getByRole("tab", { name: /Add references/u }).click();
  await expect(reopened.getByLabel("Source", { exact: true })).toHaveValue("preprints");
  await reopened.getByLabel("Source", { exact: true }).selectOption("pubmed");
  await reopened.getByLabel("Search PubMed").fill("https://www.medrxiv.org/content/10.1101/2024.01.02.123456v2");
  await reopened.getByLabel("Search PubMed").press("Enter");
  await expect(reopened.getByRole("list", { name: "preprint results" })).toContainText("Sensor drift in clinics");
  expect(asked).toEqual(["sensor drift · medrxiv", "https://www.medrxiv.org/content/10.1101/2024.01.02.123456v2 · medrxiv"]);

  await reopened.getByRole("tab", { name: /^Library/u }).click();
  const preprint = reopened.getByRole("listitem").filter({ hasText: "Sensor drift in clinics" });
  await expect(preprint).toBeVisible();
  await expect(reopened.getByRole("listitem").filter({ hasText: "Sensor drift in primary care clinics" })).toBeVisible();
});

test("reads preprint identifiers and arXiv and Europe PMC records", async () => {
  expect(["2401.12345", "arXiv:2401.12345v3", "https://arxiv.org/abs/2401.12345v2", "arxiv.org/pdf/2401.12345.pdf", "hep-th/9901001"].map(arxivId))
    .toEqual(["2401.12345", "2401.12345", "2401.12345", "2401.12345", "hep-th/9901001"]);
  expect(arxivId("digital health")).toBeUndefined();
  expect(["https://www.biorxiv.org/content/10.1101/2024.01.02.123456v2.full", "doi:10.1101/2024.01.02.123456", "10.64898/2026.12.07.771927"].map(rxivDoi))
    .toEqual(["10.1101/2024.01.02.123456", "10.1101/2024.01.02.123456", "10.64898/2026.12.07.771927"]);

  const feed = `<feed><entry><id>http://arxiv.org/abs/1706.03762v7</id><published>2017-06-12T17:57:34Z</published>
    <title>Attention Is All
      You Need</title><author><name>Ashish Vaswani</name></author><author><name>Ana de la Cruz</name></author>
    <arxiv:doi>10.5555/example</arxiv:doi><arxiv:journal_ref>NeurIPS 2017</arxiv:journal_ref></entry></feed>`;
  expect(arxivEntries(feed)).toEqual([{
    id: "arxiv:1706.03762", type: "article", genre: "Preprint", publisher: "arXiv", number: "arXiv:1706.03762",
    title: "Attention Is All You Need", author: [{ family: "Vaswani", given: "Ashish" }, { family: "de la Cruz", given: "Ana" }],
    issued: { "date-parts": [[2017, 6, 12]] }, URL: "https://arxiv.org/abs/1706.03762", DOI: "10.48550/arXiv.1706.03762",
    published: { doi: "10.5555/example", label: "NeurIPS 2017" },
  }]);

  const urls: URL[] = [];
  const search = createPreprintSearch(async (input) => {
    const url = new URL(String(input));
    urls.push(url);
    if (url.hostname === "export.arxiv.org") return new Response(feed);
    return Response.json({ resultList: { result: [
      { id: "PPR1", doi: "10.1101/2024.01.02.123456", title: "Sensor drift.", firstPublicationDate: "2024-01-02",
        authorList: { author: [{ firstName: "Ada", lastName: "Okafor" }] }, bookOrReportDetails: { publisher: "medRxiv" },
        commentCorrectionList: { commentCorrection: [{ type: "Preprint of", source: "MED", id: "30692601", reference: "Sci Rep. 2024" }] } },
      { id: "PPR2", title: "Not a server we search", bookOrReportDetails: { publisher: "Research Square" } },
    ] } });
  });
  const found = await search("sensor drift", ["arxiv", "medrxiv"]);
  expect(found.map(({ id }) => id)).toEqual(["arxiv:1706.03762", "doi:10.1101/2024.01.02.123456"]);
  expect(found[1]).toMatchObject({ publisher: "medRxiv", title: "Sensor drift", published: { pmid: "30692601", label: "Sci Rep. 2024" } });
  expect(urls[1].searchParams.get("query")).toBe('(sensor drift) AND SRC:PPR AND (PUBLISHER:"medRxiv")');
  // One server failing leaves the other's results.
  const half = createPreprintSearch(async (input) => new URL(String(input)).hostname === "export.arxiv.org"
    ? new Response("", { status: 429 }) : Response.json({ resultList: { result: [] } }));
  await expect(half("sensor drift")).resolves.toEqual([]);
  await expect(half("arXiv:1706.03762")).rejects.toThrow("arXiv is limiting requests");
});
