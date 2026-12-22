import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { newManuscript, type ManuscriptSnapshot } from "../shared/manuscript.ts";
import { moreTools } from "./shell.ts";

const workspace = ".scidoc/test-workspace";

async function reset(request: import("@playwright/test").APIRequestContext, snapshot: ManuscriptSnapshot = newManuscript()) {
  const response = await request.get("/api/manuscript");
  expect(response.ok()).toBe(true);
  const saved = await request.put("/api/manuscript", { headers: { "If-Match": response.headers().etag }, data: snapshot });
  expect(saved.ok(), await saved.text()).toBe(true);
}

const savedManuscript = async () => JSON.parse(await readFile(`${workspace}/manuscript.json`, "utf8")) as ManuscriptSnapshot;

test("records author degrees, email, ORCID, affiliations, and the corresponding author", async ({ page, request }) => {
  await reset(request);
  await page.goto("/");
  const add = page.getByRole("textbox", { name: "Add author" });
  await add.fill("Mira Chen");
  await add.press("Enter");
  await add.fill("Rafael Silva");
  await add.press("Enter");

  await page.getByRole("button", { name: "Edit Mira Chen's details" }).click();
  const dialog = page.getByRole("dialog", { name: "Author details" });
  await dialog.getByLabel("Degrees or titles").fill("MD, PhD");
  await dialog.getByLabel("Email").fill("mira.chen@example.org");
  await dialog.getByLabel("ORCID iD").fill("0000-0002-1825-009");
  await dialog.getByLabel("Affiliation 1", { exact: true }).fill("Department of Physics, Example University");
  await dialog.getByRole("button", { name: "Add affiliation" }).click();
  await dialog.getByLabel("Affiliation 2", { exact: true }).fill("Calibration Lab, Example Hospital");
  await dialog.getByLabel("Corresponding author").check();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("Enter the ORCID iD as 0000-0000-0000-0000.");
  // A pasted ORCID link is accepted.
  await dialog.getByLabel("ORCID iD").fill("https://orcid.org/0000-0002-1825-0097");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();

  // Affiliations are numbered in order of first appearance; a shared one keeps its number.
  await page.getByRole("button", { name: "Edit Rafael Silva's details" }).click();
  await dialog.getByLabel("Affiliation 1", { exact: true }).fill("Calibration Lab, Example Hospital");
  await dialog.getByRole("button", { name: "Move earlier" }).click();
  await dialog.getByRole("button", { name: "Save" }).click();

  const chips = page.getByRole("list", { name: "Authors" }).getByRole("listitem");
  await expect(chips).toHaveText(["Rafael Silva1", "Mira Chen, MD, PhD1,2*", ""]);
  await expect(page.getByRole("list", { name: "Affiliations" }).getByRole("listitem"))
    .toHaveText(["Calibration Lab, Example Hospital", "Department of Physics, Example University"]);

  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByText("All changes saved", { exact: true })).toBeVisible();
  expect((await savedManuscript()).metadata.authors).toEqual([
    { name: "Rafael Silva", affiliations: ["Calibration Lab, Example Hospital"] },
    { name: "Mira Chen", degrees: "MD, PhD", email: "mira.chen@example.org", orcid: "0000-0002-1825-0097",
      affiliations: ["Department of Physics, Example University", "Calibration Lab, Example Hospital"], corresponding: true },
  ]);
  await page.reload();
  await expect(chips).toHaveText(["Rafael Silva1", "Mira Chen, MD, PhD1,2*", ""]);

  // Hovering an author shows their details in a card; Edit details opens the dialog.
  await page.getByRole("button", { name: "Edit Mira Chen's details" }).hover();
  const card = page.getByRole("tooltip", { name: "Mira Chen's details" });
  await expect(card).toContainText("Corresponding author");
  await expect(card.getByRole("listitem")).toHaveText(["1 Calibration Lab, Example Hospital", "2 Department of Physics, Example University"]);
  await expect(card.getByRole("link", { name: "mira.chen@example.org" })).toHaveAttribute("href", "mailto:mira.chen@example.org");
  await expect(card.getByRole("link", { name: "0000-0002-1825-0097" })).toHaveAttribute("href", "https://orcid.org/0000-0002-1825-0097");
  await card.getByRole("button", { name: "Edit details" }).click();
  await expect(card).toBeHidden();
  await expect(dialog.getByLabel("Degrees or titles")).toHaveValue("MD, PhD");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Edit Rafael Silva's details" }).hover();
  await expect(page.getByRole("tooltip", { name: "Rafael Silva's details" })).not.toContainText("Corresponding author");
});

test("reorders authors by dragging, or with Alt and the arrow keys", async ({ page, request }) => {
  const snapshot = newManuscript();
  snapshot.metadata.authors = [
    { name: "Ana Ruiz", affiliations: ["Lab A"] },
    { name: "Ben Ito", affiliations: [] },
    { name: "Cara Diaz", affiliations: ["Lab C"] },
  ];
  await reset(request, snapshot);
  await page.goto("/");
  const list = page.getByRole("list", { name: "Authors" });
  const chips = list.locator(".author-chip");
  const affiliations = page.getByRole("list", { name: "Affiliations" }).getByRole("listitem");
  await expect(chips).toHaveText(["Ana Ruiz1", "Ben Ito", "Cara Diaz2"]);

  // Dropping on the left half of a chip puts the author before it; affiliations are renumbered.
  await chips.nth(2).dragTo(chips.nth(0), { targetPosition: { x: 4, y: 8 } });
  await expect(chips).toHaveText(["Cara Diaz1", "Ana Ruiz2", "Ben Ito"]);
  await expect(affiliations).toHaveText(["Lab C", "Lab A"]);

  // Dropping on the right half puts it after.
  const last = await chips.nth(2).boundingBox();
  await chips.nth(0).dragTo(chips.nth(2), { targetPosition: { x: (last?.width ?? 40) - 4, y: 8 } });
  await expect(chips).toHaveText(["Ana Ruiz1", "Ben Ito", "Cara Diaz2"]);

  // From the keyboard, Alt+← and Alt+→ move the focused author, which keeps the focus.
  await page.getByRole("button", { name: "Edit Ben Ito's details" }).focus();
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(chips).toHaveText(["Ben Ito", "Ana Ruiz1", "Cara Diaz2"]);
  await expect(page.getByRole("button", { name: "Edit Ben Ito's details" })).toBeFocused();
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(chips).toHaveText(["Ben Ito", "Ana Ruiz1", "Cara Diaz2"]);

  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByText("All changes saved", { exact: true })).toBeVisible();
  expect((await savedManuscript()).metadata.authors.map(({ name }) => name)).toEqual(["Ben Ito", "Ana Ruiz", "Cara Diaz"]);
});

test("filters the library by author and year and removes a cited reference", async ({ page, request }) => {
  const snapshot = newManuscript();
  snapshot.references = [
    { id: "chen2021", type: "article-journal", title: "Sampling Strategies for Bench Calibration",
      author: [{ given: "Mira", family: "Chen" }], issued: { "date-parts": [[2021]] }, "container-title": "Journal of Bench Science" },
    { id: "silva2023", type: "article-journal", title: "Comparing Repeated Measurements Across Protocols",
      author: [{ given: "Rafael", family: "Silva" }], issued: { "date-parts": [[2023]] } },
  ];
  snapshot.document = { type: "doc", content: [{ type: "paragraph", content: [
    { type: "text", text: "Both " },
    { type: "citation", attrs: { items: [{ referenceId: "chen2021" }, { referenceId: "silva2023" }] } },
    { type: "text", text: " and one " },
    { type: "citation", attrs: { items: [{ referenceId: "chen2021" }] } },
    { type: "text", text: "." },
  ] }] };
  await reset(request, snapshot);
  await page.goto("/");
  await page.getByRole("button", { name: "References", exact: true }).click();
  const library = page.getByRole("dialog", { name: "Reference library" });
  const results = library.getByRole("list", { name: "References" }).getByRole("listitem");
  const filter = library.getByLabel("Filter library");

  for (const [query, titles] of [
    ["Chen", ["Sampling Strategies for Bench Calibration"]],
    ["Silva et al. (2023)", ["Comparing Repeated Measurements Across Protocols"]],
    ["2021", ["Sampling Strategies for Bench Calibration"]],
    // The newest reference comes first.
    ["202", ["Comparing Repeated Measurements Across Protocols", "Sampling Strategies for Bench Calibration"]],
    ["bench science", ["Sampling Strategies for Bench Calibration"]],
    ["Chen 2023", []],
  ] as const) {
    await filter.fill(query);
    await expect(results.locator("strong")).toHaveText([...titles]);
  }
  await filter.fill("");

  // A reference added to the library goes to the top of the list, ready to cite.
  await library.getByLabel("Import bibliography").setInputFiles({ name: "new.bib", mimeType: "application/x-bibtex",
    buffer: Buffer.from("@article{ortiz2024, title={Newest Field Notes}, author={Ortiz, Ana}, journal={Notes}, year={2024}}") });
  await expect(library.getByText("Imported 1 reference.")).toBeVisible();
  await expect(results.locator("strong")).toHaveText(["Newest Field Notes", "Comparing Repeated Measurements Across Protocols", "Sampling Strategies for Bench Calibration"]);
  await library.getByRole("button", { name: "Remove Newest Field Notes from the library" }).click();
  await library.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(results).toHaveCount(2);

  await library.getByRole("button", { name: "Remove Sampling Strategies for Bench Calibration from the library" }).click();
  await expect(library.getByText("It is cited 2 times. Those citations are removed from the text too.")).toBeVisible();
  await library.getByRole("button", { name: "Cancel" }).click();
  await expect(results).toHaveCount(2);
  await library.getByRole("button", { name: "Remove Sampling Strategies for Bench Calibration from the library" }).click();
  await library.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(results.locator("strong")).toHaveText(["Comparing Repeated Measurements Across Protocols"]);

  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByText("All changes saved", { exact: true })).toBeVisible();
  const saved = await savedManuscript();
  expect(saved.references.map(({ id }) => id)).toEqual(["silva2023"]);
  expect(saved.document.content?.[0].content).toEqual([
    { type: "text", text: "Both " },
    { type: "citation", attrs: { items: [{ referenceId: "silva2023" }] } },
    { type: "text", text: " and one ." },
  ]);
});

test("opens the library with Ctrl+Alt+C and edits an entry without breaking its citations", async ({ page, request }) => {
  const snapshot = newManuscript();
  snapshot.references = [
    { id: "chen2021", type: "article-journal", title: "Sampling Strategies for Bench Calibration",
      author: [{ given: "Mira", family: "Chen" }], editor: [{ given: "Ana", family: "Ruiz" }],
      issued: { "date-parts": [[2021]] }, "container-title": "Journal of Bench Science" },
    { id: "silva2023", type: "article-journal", title: "Comparing Repeated Measurements Across Protocols",
      author: [{ given: "Rafael", family: "Silva" }], issued: { "date-parts": [[2023]] } },
  ];
  snapshot.document = { type: "doc", content: [{ type: "paragraph", content: [
    { type: "text", text: "As shown " },
    { type: "citation", attrs: { items: [{ referenceId: "chen2021" }] } },
    { type: "text", text: "." },
  ] }] };
  await reset(request, snapshot);
  await page.goto("/");
  const manuscript = page.getByRole("textbox", { name: "Manuscript" });
  await manuscript.getByText("As shown").click();
  await expect(manuscript).toContainText("(Chen, 2021)");

  // The shortcut opens the library ready to filter.
  await page.keyboard.press("ControlOrMeta+Alt+KeyC");
  const library = page.getByRole("dialog", { name: "Reference library" });
  await expect(library.getByLabel("Filter library")).toBeFocused();
  await page.keyboard.type("calibration");
  const results = library.getByRole("list", { name: "References" }).getByRole("listitem");
  await expect(results.locator("strong")).toHaveText(["Sampling Strategies for Bench Calibration"]);

  await library.getByRole("button", { name: "Edit Sampling Strategies for Bench Calibration" }).click();
  const form = library.getByRole("form", { name: "Edit Sampling Strategies for Bench Calibration" });
  await expect(form.getByLabel("Authors", { exact: false })).toHaveValue("Chen, Mira");
  await expect(form.getByLabel("Date")).toHaveValue("2021");
  await form.getByLabel("Title").fill("Sampling Strategies for Bench Calibration, Revised");
  await form.getByLabel("Authors", { exact: false }).fill(["Chen, Mira", "Bench Consortium"].join("\n"));
  await form.getByLabel("Date").fill("March 2022");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(form.getByRole("alert")).toHaveText("Enter the date as a year, or as YYYY-MM or YYYY-MM-DD.");
  await form.getByLabel("Date").fill("2022-03");
  await form.getByLabel("Pages").fill("12-19");
  await form.getByRole("button", { name: "Save" }).click();
  await expect(library.getByText("Saved changes to Sampling Strategies for Bench Calibration, Revised.")).toBeVisible();
  // The citation follows the edit.
  await expect(manuscript).toContainText("(Chen & Bench Consortium, 2022)");

  // Fields without a box, such as the editor, are kept, and show in the CSL JSON; the key cannot change.
  await library.getByLabel("Filter library").fill("");
  await library.getByRole("button", { name: "Edit Sampling Strategies for Bench Calibration, Revised" }).click();
  const again = library.getByRole("form", { name: "Edit Sampling Strategies for Bench Calibration, Revised" });
  await again.getByRole("button", { name: "Edit as CSL JSON" }).click();
  const csl = again.getByLabel("CSL JSON");
  await expect(csl).toHaveValue(/"editor"/u);
  const json = await csl.inputValue();
  await csl.fill(json.replace('"id": "chen2021"', '"id": "chen2022"'));
  await again.getByRole("button", { name: "Save" }).click();
  await expect(again.getByRole("alert")).toHaveText('Keep the citation key "chen2021" as the id, so citations stay linked.');
  await csl.fill(json.replace('"Journal of Bench Science"', '"Bench Science"'));
  await again.getByRole("button", { name: "Save" }).click();
  await expect(again).toBeHidden();

  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByText("All changes saved", { exact: true })).toBeVisible();
  const saved = await savedManuscript();
  expect(saved.references[0]).toEqual({ id: "chen2021", type: "article-journal", title: "Sampling Strategies for Bench Calibration, Revised",
    author: [{ family: "Chen", given: "Mira" }, { literal: "Bench Consortium" }], editor: [{ given: "Ana", family: "Ruiz" }],
    issued: { "date-parts": [[2022, 3]] }, "container-title": "Bench Science", page: "12-19" });
  expect(saved.references[1].id).toBe("silva2023");
  expect(saved.document.content?.[0].content?.[1]).toEqual({ type: "citation", attrs: { items: [{ referenceId: "chen2021" }] } });
});

test("sets font size, text colour, and highlight", async ({ page, request }) => {
  await reset(request);
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await editor.click();
  await page.keyboard.type("Readings above three percent were flagged.");
  await editor.getByText("Readings above three percent were flagged.").click({ clickCount: 3 });

  await moreTools(page);
  await page.getByRole("combobox", { name: "Font size" }).selectOption("14");
  await page.getByRole("button", { name: "Text colour" }).click();
  await page.getByRole("dialog", { name: "Text colour" }).getByRole("button", { name: "Red" }).click();
  // Picking a colour returns to the text, so shortcuts keep working.
  await expect(editor).toBeFocused();
  await page.keyboard.press("ControlOrMeta+Shift+h");
  await page.keyboard.press("ControlOrMeta+>");

  const span = editor.locator("[data-text-color='#c62828']");
  await expect(span).toHaveText("Readings above three percent were flagged.");
  await expect(editor.locator("[data-font-size='16']")).toBeVisible();
  await expect(editor.locator("mark[data-highlight='#fff176']")).toBeVisible();
  expect(await span.evaluate((element) => getComputedStyle(element).color)).toBe("rgb(198, 40, 40)");

  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByText("All changes saved", { exact: true })).toBeVisible();
  const marks = (await savedManuscript()).document.content?.[0].content?.[0].marks;
  expect(marks).toEqual(expect.arrayContaining([
    { type: "textColor", attrs: { color: "#c62828" } },
    { type: "fontSize", attrs: { size: 16 } },
    { type: "highlight", attrs: { color: "#fff176" } },
  ]));

  // The default swatch removes the colour again.
  await moreTools(page);
  const colourButton = page.getByRole("button", { name: "Text colour", exact: true });
  await expect(colourButton).toHaveAttribute("title", "Text colour: Red");
  await colourButton.click();
  await page.getByRole("dialog", { name: "Text colour" }).getByRole("button", { name: "Default" }).click();
  await expect(span).toHaveCount(0);
});
