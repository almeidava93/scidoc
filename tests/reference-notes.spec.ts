import { readFile, rm, writeFile } from "node:fs/promises";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { newManuscript, type Reference } from "../shared/manuscript.ts";
import { indexNotes, searchNotes } from "../client/src/note-search.ts";
import { changeNote } from "../client/src/note-suggestions.ts";
import { mistakes } from "../client/src/ranked-search.ts";
import { applyNoteAction, emptyNotes, newNote, type NotesFile, notesFile } from "../shared/reference-notes.ts";
import { moreTools } from "./shell.ts";

const workspace = ".scidoc/test-workspace";
const notesPath = `${workspace}/reference-notes.json`;
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

const sleep: Reference = { id: "smith2024", type: "article-journal", title: "Sleep and memory in older adults", DOI: "10.1000/sleep",
  author: [{ family: "Smith", given: "Ana" }, { family: "Jones", given: "Bo" }, { family: "Wu", given: "Li" }],
  issued: { "date-parts": [[2024]] }, "container-title": "Sleep" };
const naps: Reference = { id: "lee2023", type: "article-journal", title: "Napping and recall",
  author: [{ family: "Lee", given: "Min" }], issued: { "date-parts": [[2023]] } };
const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });

function manuscript() {
  const snapshot = newManuscript();
  snapshot.metadata.title = "Sleep paper";
  snapshot.references = [sleep, naps];
  snapshot.document = { type: "doc", content: [
    { type: "heading", attrs: { level: 1, id: "sec-intro" }, content: [{ type: "text", text: "Introduction" }] },
    paragraph("Opening words."),
    { type: "heading", attrs: { level: 1, id: "sec-methods" }, content: [{ type: "text", text: "Methods" }] },
    { type: "paragraph", content: [{ type: "text", text: "Prior work " }, { type: "citation", attrs: { items: [{ referenceId: "smith2024" }] } }] },
  ] };
  return snapshot;
}

async function put(request: APIRequestContext, snapshot: ReturnType<typeof manuscript>) {
  const { etag } = (await request.get("/api/manuscript")).headers();
  const response = await request.put("/api/manuscript", { headers: { "If-Match": etag }, data: snapshot });
  expect(response.ok(), await response.text()).toBe(true);
}

/** Notes from the oldest edit to the latest, a day apart. */
function notesOn(entries: [Reference, string][]): NotesFile {
  return { version: 1, notes: entries.map(([reference, text], index) => ({
    ...newNote(`note-${reference.id}`, reference, new Date(Date.UTC(2026, 0, 1 + index)).toISOString()),
    document: { type: "doc", content: [paragraph(text)] },
  })) };
}
const seed = (file: NotesFile) => writeFile(notesPath, JSON.stringify(file));
const stored = async () => notesFile.parse(JSON.parse(await readFile(notesPath, "utf8")));

const openNotes = async (page: Page) => {
  await page.getByRole("button", { name: /^Notes/u }).click();
  return page.getByRole("main", { name: "Reference notes" });
};
const note = (page: Page, name: RegExp) => page.getByRole("textbox", { name });
const titles = (page: Page) => page.locator(".note-card h2").allTextContents();

test.beforeEach(async ({ request }) => {
  await rm(notesPath, { force: true });
  await put(request, manuscript());
});
test.afterAll(async () => { await rm(notesPath, { force: true }); });

test("a note starts from a reference, saves itself and stays out of the manuscript", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("14 words").or(page.locator(".status-words"))).toBeVisible();
  const words = await page.locator(".status-words").textContent();
  const view = await openNotes(page);
  await expect(view.getByText("before you know where they fit")).toBeVisible();
  // Nothing has the cursor yet, so there is nothing to format; the library still opens.
  await expect(page.getByRole("button", { name: "Bold", exact: true })).toBeDisabled();
  await view.getByRole("button", { name: "New note" }).click();
  const picker = page.getByRole("dialog", { name: "New note" });
  await picker.getByRole("button", { name: /Napping and recall/u }).click();
  await expect(picker).toHaveCount(0);
  const text = note(page, /^Note on Lee, 2023/u);
  await expect(text).toBeFocused();
  await page.keyboard.type("Useful for the discussion");
  await page.getByRole("button", { name: "Bold", exact: true }).click();
  // The toolbar gives the text its focus back on the next frame.
  await expect(text).toBeFocused();
  await page.keyboard.type(" and bold");
  await expect(text.locator("strong")).toHaveText("and bold");
  await expect(page.getByText("All changes saved")).toBeVisible();
  const [saved] = (await stored()).notes;
  expect(saved).toMatchObject({ referenceId: "lee2023", reference: { title: "Napping and recall" } });
  expect(JSON.stringify(saved.document)).toContain("Useful for the discussion");
  await expect(page.getByRole("button", { name: "Notes (1)" })).toBeVisible();

  // Choosing the same reference opens its note: it never gets two.
  await view.getByRole("button", { name: "New note" }).click();
  await page.getByRole("dialog", { name: "New note" }).getByRole("button", { name: /Napping and recall/u }).click();
  await expect(text).toBeFocused();
  await expect(page.locator(".note-card")).toHaveCount(1);

  await page.getByRole("button", { name: "Manuscript", exact: true }).click();
  await expect(page.locator(".status-words")).toHaveText(words ?? "");
  await page.reload();
  await openNotes(page);
  await expect(note(page, /^Note on Lee/u)).toContainText("Useful for the discussion and bold");
});

test("notes are listed by latest edit and keep their place while edited", async ({ page }) => {
  await seed(notesOn([[sleep, "Older note"], [naps, "Newer note\u00a0with a longer body"]]));
  await page.goto("/");
  await openNotes(page);
  await expect.poll(() => titles(page)).toEqual(["Napping and recall", "Sleep and memory in older adults"]);
  const older = note(page, /^Note on Smith/u);
  await older.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" edited");
  await expect(page.getByText("All changes saved")).toBeVisible();
  await expect.poll(async () => JSON.stringify(await stored())).toContain("Older note edited");
  expect(await titles(page)).toEqual(["Napping and recall", "Sleep and memory in older adults"]);
  // The next time the view opens, the note edited last comes first. Ctrl+Alt+R goes away and back.
  await page.keyboard.press("Control+Alt+KeyR");
  await expect(page.getByRole("main", { name: "Manuscript editor" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Manuscript" })).toBeFocused();
  await page.keyboard.press("Control+Alt+KeyR");
  await expect.poll(() => titles(page)).toEqual(["Sleep and memory in older adults", "Napping and recall"]);
  await expect(older).toBeFocused();
  await page.keyboard.type("!");
  await expect(older).toHaveText("Older note edited!");
  await page.keyboard.press("Control+z");
  await expect(older).not.toContainText("!");
  // Each note is as tall as its text, with nothing to scroll inside.
  for (const card of await page.locator(".note-card").all()) {
    expect(await card.evaluate((element) => element.scrollHeight <= element.clientHeight + 1 && element.clientHeight < 260)).toBe(true);
  }
});

test("cross-references follow the manuscript and lead back to it", async ({ page }) => {
  await seed(notesOn([[sleep, "Compare in "]]));
  await page.goto("/");
  await openNotes(page);
  const text = note(page, /^Note on Smith/u);
  await text.click();
  await page.keyboard.press("End");
  await moreTools(page);
  await page.getByLabel("Insert cross-reference").selectOption({ label: "Section 2 · Methods" });
  await expect(text).toBeFocused();
  const link = text.getByRole("link", { name: "Section 2" });
  await expect(link).toBeVisible();
  // Its own headings have no numbers.
  await page.keyboard.press("Enter");
  await page.keyboard.type("/h1");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Limits");
  await expect(text.getByRole("heading", { name: "Limits", exact: true })).toBeVisible();
  await expect(text.locator(".section-number")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await page.keyboard.type("/appendix");
  await expect(page.getByRole("option", { name: /Appendix/u })).toHaveCount(0);

  await link.click();
  await expect(page.getByRole("main", { name: "Manuscript editor" })).toBeVisible();
  await expect(page.getByRole("heading", { name: /Methods/u })).toBeInViewport();
  // Renumbered when the section moves; missing when it is deleted.
  await page.getByRole("button", { name: "Move Methods up" }).click({ force: true });
  await openNotes(page);
  await expect(text.getByRole("link", { name: "Section 1" })).toBeVisible();
  await page.getByRole("button", { name: "Manuscript", exact: true }).click();
  await page.getByRole("textbox", { name: "Manuscript" }).click();
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Delete");
  await openNotes(page);
  await expect(text.locator(".missing-reference")).toBeVisible();
});

test("every kind of content works in a note, and its figures travel with the project", async ({ page, request }) => {
  await seed(notesOn([[sleep, "Start"]]));
  await page.goto("/");
  await openNotes(page);
  const text = note(page, /^Note on Smith/u);
  await text.click();
  await page.keyboard.press("End");
  await page.keyboard.press("Control+Alt+KeyC");
  const library = page.getByRole("dialog", { name: "Reference library" });
  await library.getByRole("checkbox", { name: /Napping/u }).check();
  await library.getByRole("button", { name: "Insert citation" }).click();
  await expect(text.getByRole("button", { name: "(Lee, 2023)" })).toBeVisible();
  // The manuscript's own citations are what the card counts.
  await expect(page.locator(".note-card")).toContainText("Cited once");
  await page.keyboard.press("Control+Alt+KeyF");
  await page.keyboard.type("A footnote");
  await page.keyboard.press("Escape");
  await moreTools(page);
  await page.getByRole("button", { name: "Inline math" }).click();
  await page.getByLabel("LaTeX").fill("x^2");
  await page.getByRole("dialog").getByRole("button", { name: "Insert" }).click();
  await expect(text.locator(".katex").first()).toBeVisible();
  await expect(text).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await moreTools(page);
  await page.getByRole("button", { name: "Bullets" }).click();
  await expect(text).toBeFocused();
  await page.keyboard.type("A point");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Figure", exact: true }).click();
  await page.getByLabel("PNG or JPEG").setInputFiles({ name: "plot.png", mimeType: "image/png", buffer: png });
  await page.getByLabel("Caption").fill("A plot");
  await page.getByRole("button", { name: "Insert figure" }).click();
  await expect(text.locator("figure img")).toBeVisible();
  await expect(text.locator(".target-number")).toHaveCount(0);
  await expect(page.getByText("All changes saved")).toBeVisible();
  await expect.poll(async () => JSON.stringify(await stored())).toContain("figures/");
  const saved = JSON.stringify(await stored());
  for (const kind of ["citation", "footnote", "inlineMath", "bulletList", "figure"]) expect(saved).toContain(`"type":"${kind}"`);
  const asset = /figures\/[^"]+/u.exec(saved)?.[0] ?? "";

  const inventory = await (await request.get("/api/figures?inventory=1")).json();
  expect(inventory.unused).not.toContain(asset);
  const archive = await (await request.post("/api/project?save=1")).body();
  const files = unzipSync(archive);
  expect(Object.keys(files)).toEqual(expect.arrayContaining(["workspace/reference-notes.json", `workspace/${asset}`]));
  // Builds from before notes refuse format 2 as unsupported, instead of as a damaged file.
  expect(JSON.parse(strFromU8(files["manifest.json"])).version).toBe(2);
  expect(notesFile.parse(JSON.parse(strFromU8(files["workspace/reference-notes.json"]))).notes).toHaveLength(1);
  // The manuscript itself has nothing of the note.
  expect(strFromU8(files["workspace/manuscript.json"])).not.toContain(asset);
  const opened = await request.post("/api/project?open=1", { data: archive });
  expect(opened.ok(), await opened.text()).toBe(true);
  try {
    const { notes } = notesFile.parse(await (await request.get("/api/reference-notes")).json());
    expect(notes).toHaveLength(1);
    expect((await request.get(`/api/figures?path=${asset}`)).ok()).toBe(true);
  } finally {
    expect((await request.post("/api/project?switch=default")).ok()).toBe(true);
  }
});

test("the library starts and opens notes, and removing a reference keeps its note", async ({ page }) => {
  await seed(notesOn([[sleep, "Worth keeping"]]));
  await page.goto("/");
  // From a citation in the text.
  await page.getByRole("textbox", { name: "Manuscript" }).getByRole("button", { name: /Smith/u }).click();
  await page.getByRole("button", { name: "Open note" }).click();
  await expect(note(page, /^Note on Smith/u)).toBeFocused();

  await page.getByRole("button", { name: "References", exact: true }).click();
  const library = page.getByRole("dialog", { name: "Reference library" });
  await expect(library.getByRole("button", { name: "Open the note on Sleep and memory in older adults" })).toBeVisible();
  await library.getByRole("button", { name: "Add a note on Napping and recall" }).click();
  await expect(note(page, /^Note on Lee/u)).toBeFocused();
  await expect(page.locator(".note-card")).toHaveCount(2);

  // Correcting the reference corrects the heading.
  const card = page.getByRole("article", { name: /Sleep and memory/u });
  await card.getByRole("button", { name: /^Actions/u }).click();
  await page.getByRole("menuitem", { name: "Edit reference" }).click();
  await card.getByLabel("Title").fill("Sleep and memory, corrected");
  await card.getByRole("button", { name: /^Save/u }).click();
  await expect(page.getByRole("heading", { name: "Sleep and memory, corrected" })).toBeVisible();
  await expect.poll(async () => (await stored()).notes.find(({ referenceId }) => referenceId === "smith2024")?.reference.title).toBe("Sleep and memory, corrected");

  await page.getByRole("button", { name: "References", exact: true }).click();
  await library.getByRole("button", { name: "Remove Sleep and memory, corrected from the library" }).click();
  await expect(library.getByText("Your note on it is kept.")).toBeVisible();
  await library.getByRole("button", { name: "Remove", exact: true }).click();
  await library.getByRole("button", { name: "Close" }).click();
  const orphan = page.getByRole("article", { name: /corrected/u });
  await expect(orphan).toContainText("Not in the library");
  await expect(orphan).toContainText("Worth keeping");
  await orphan.getByRole("button", { name: "Add back to library" }).click();
  await expect(orphan).not.toContainText("Not in the library");
});

test("a note's menu opens at its button, at any zoom and near the bottom of the window", async ({ page }) => {
  await seed(notesOn([[sleep, "One"], [naps, "Two"]]));
  await page.goto("/");
  await openNotes(page);
  const button = page.getByRole("button", { name: /^Actions for the note on/u }).last();
  const menu = page.getByRole("menu", { name: /^Note on/u });
  const gaps = async () => {
    // Not click(), which would first scroll the button away from the edge this is about.
    await button.dispatchEvent("click");
    const [from, box] = [await button.boundingBox(), await menu.boundingBox()];
    if (!from || !box) throw new Error("The menu is not shown.");
    return { right: Math.abs(box.x + box.width - from.x - from.width), below: box.y - from.y - from.height, above: from.y - box.y - box.height };
  };
  const near = async (side: "below" | "above") => {
    const gap = await gaps();
    expect(gap.right).toBeLessThan(2);
    expect(gap[side]).toBeGreaterThanOrEqual(0);
    expect(gap[side]).toBeLessThan(8);
  };
  await near("below");
  await page.keyboard.press("Escape");
  await expect(button).toBeFocused();
  for (let step = 0; step < 3; step++) await page.getByRole("button", { name: "Zoom in" }).click();
  await near("below");
  await page.keyboard.press("Escape");
  const place = await button.boundingBox();
  await page.setViewportSize({ width: 1280, height: Math.round((place?.y ?? 0) + (place?.height ?? 0) + 74) });
  // The window's resize event, which closes menus, comes with the next frame.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await near("above");
});

test("a deleted note can be put back", async ({ page }) => {
  await seed(notesOn([[sleep, "Do not lose this"], [naps, "Another"]]));
  await page.goto("/");
  const view = await openNotes(page);
  await note(page, /^Note on Smith/u).click();
  await page.keyboard.press("End");
  await page.keyboard.type(", ever");
  await page.getByRole("button", { name: "Actions for the note on Smith et al., 2024" }).click();
  await page.getByRole("menuitem", { name: "Delete note" }).click();
  await expect(page.locator(".note-card")).toHaveCount(1);
  expect((await stored()).notes).toHaveLength(1);
  await expect(page.getByRole("button", { name: "Bold", exact: true })).toBeDisabled();
  await view.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(note(page, /^Note on Smith/u)).toHaveText("Do not lose this, ever");
  expect((await stored()).notes).toHaveLength(2);
  await expect(page.getByText("All changes saved")).toBeVisible();
});

test("two windows never overwrite each other's edits", async ({ page, context }) => {
  await seed(notesOn([[sleep, "Shared"]]));
  await page.goto("/");
  await openNotes(page);
  const other = await context.newPage();
  await other.goto("/");
  await openNotes(other);
  await expect(note(other, /^Note on Smith/u)).toHaveText("Shared");
  const mine = note(page, /^Note on Smith/u);
  await mine.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" first");
  await expect.poll(async () => JSON.stringify(await stored())).toContain("Shared first");
  const theirs = note(other, /^Note on Smith/u);
  await theirs.evaluate((element) => (element as HTMLElement).focus());
  await other.keyboard.press("Control+End");
  await other.keyboard.type(" second");
  await expect(other.getByRole("alert")).toContainText("changed in another window");
  expect(JSON.stringify(await stored())).toContain("Shared first");
  await other.getByRole("button", { name: "Keep my version" }).click();
  await expect(other.getByRole("alert")).toHaveCount(0);
  await expect.poll(async () => JSON.stringify(await stored())).toContain("second");
  // A window with nothing unsaved just takes the newer text.
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(mine).toContainText("second");
});

test("windows on a live draft share notes as they are saved", async ({ page, context }) => {
  await page.goto("/?live=1");
  const view = await openNotes(page);
  const other = await context.newPage();
  await other.goto("/?live=1");
  await openNotes(other);
  await view.getByRole("button", { name: "New note" }).click();
  await page.getByRole("dialog", { name: "New note" }).getByRole("button", { name: /Napping/u }).click();
  await expect(note(page, /^Note on Lee/u)).toBeFocused();
  await page.keyboard.type("For everyone");
  await expect(note(other, /^Note on Lee/u)).toHaveText("For everyone");
});

test("restoring a version leaves the notes alone, even without their reference", async ({ page, request }) => {
  const bare = manuscript();
  bare.references = [];
  bare.document = { type: "doc", content: [paragraph("Before any reading.")] };
  await put(request, bare);
  const etag = async () => (await request.get("/api/manuscript")).headers().etag;
  const version = await request.post("/api/versions", { params: { name: "Early" }, headers: { "If-Match": await etag() } });
  expect(version.status(), await version.text()).toBe(201);
  const { versions } = await (await request.get("/api/versions")).json();
  await put(request, manuscript());
  await seed(notesOn([[sleep, "Read since"]]));
  const before = await readFile(notesPath, "utf8");
  const restored = await request.post("/api/versions", { params: { restore: versions[0].id }, headers: { "If-Match": await etag() } });
  expect(restored.ok(), await restored.text()).toBe(true);
  expect(await readFile(notesPath, "utf8")).toBe(before);
  await page.goto("/");
  await openNotes(page);
  await expect(page.getByRole("article", { name: /Sleep and memory/u })).toContainText("Not in the library");
  await expect(note(page, /^Note on Smith/u)).toHaveText("Read since");
});

test("a hundred notes stay quick, are searched by text and reference, and open from the list", async ({ page, request }) => {
  const many = Array.from({ length: 100 }, (_, index): [Reference, string] => [
    { id: `ref-${index}`, type: "book", title: `Book number ${index}`, author: [{ family: `Author${index}` }], issued: { "date-parts": [[2000]] } },
    index === 42 ? "Mentions hippocampus" : "Plain words. ".repeat(30)]);
  const snapshot = manuscript();
  snapshot.references = many.map(([reference]) => reference);
  await put(request, snapshot);
  await seed(notesOn(many));
  await page.goto("/");
  const view = await openNotes(page);
  await expect(page.locator(".note-card")).toHaveCount(100);
  await expect(note(page, /^Note on Author99/u)).toBeVisible();
  // Only the notes near the screen have an editor.
  expect(await view.getByRole("textbox", { name: /^Note on/u }).count()).toBeLessThan(25);
  await page.keyboard.press("Control+f");
  await expect(view.getByRole("searchbox", { name: "Search notes" })).toBeFocused();
  await page.keyboard.type("hippocampus");
  await expect(page.locator(".note-card:visible")).toHaveCount(1);
  await view.getByRole("searchbox").fill("author77");
  await expect(page.locator(".note-card:visible")).toHaveCount(1);
  await expect(view.getByRole("status")).toHaveText("1 note matches");
  await view.getByRole("searchbox").fill("");
  await expect(page.locator(".note-card:visible")).toHaveCount(100);
  // Going to a note brings it into view with the cursor in it.
  await page.getByRole("navigation", { name: "Reference notes" }).getByRole("button", { name: "Author3, 2000" }).click();
  await expect(note(page, /^Note on Author3,/u)).toBeFocused();
  await expect(page.getByRole("heading", { name: "Book number 3", exact: true })).toBeInViewport();
});

const highlighted = (page: Page) => page.evaluate(() =>
  [...(CSS.highlights.get("note-search") ?? [])].map((range) => (range as Range).toString()));

test("searching shows only the notes that match, best first, with the words highlighted", async ({ page, request }) => {
  const other: Reference = { id: "costa2020", type: "book", title: "Why we rest", author: [{ family: "Costa" }] };
  await put(request, { ...manuscript(), references: [sleep, naps, other] });
  const file = notesOn([[sleep, "Hippocampal volume."], [naps, "Memory again: a long note about many other things before the end of it."], [other, "Nothing here."]]);
  const [first, second] = file.notes;
  if (!first || !second) throw new Error("The notes are missing.");
  // A word split by formatting, and one in a table's caption.
  first.document = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "hippo", marks: [{ type: "bold" }] }, { type: "text", text: "campal volume" }] }] };
  second.document.content?.push({ type: "table", attrs: { id: "tab-one", caption: "Cognição por grupo" }, content: [{ type: "tableRow", content: [{ type: "tableCell", content: [paragraph("Cell")] }] }] });
  await seed(file);
  await page.goto("/");
  const view = await openNotes(page);
  const search = view.getByRole("searchbox", { name: "Search notes" });
  const list = page.getByRole("navigation", { name: "Reference notes" }).getByRole("button");
  const shown = () => page.locator(".note-card:visible h2").allTextContents();
  await expect.poll(shown).toEqual(["Why we rest", "Napping and recall", "Sleep and memory in older adults"]);

  // In a title, a word counts more than in the text.
  await search.fill("memory");
  await expect.poll(shown).toEqual(["Sleep and memory in older adults", "Napping and recall"]);
  await expect(view.getByRole("status")).toHaveText("2 notes match");
  await expect(list).toHaveText(["Smith et al., 2024", "Lee, 2023"]);
  await expect.poll(() => highlighted(page)).toEqual(["memory", "Memory"]);
  // A typing mistake finds and highlights the word that was meant.
  await search.fill("hipocampal");
  await expect.poll(shown).toEqual(["Sleep and memory in older adults"]);
  await expect.poll(() => highlighted(page)).toEqual(["hippocampal"]);
  await search.fill("cognicao");
  await expect.poll(shown).toEqual(["Napping and recall"]);
  await expect(page.locator(".table-caption-input")).toHaveClass(/search-match/u);

  // Editing a note found keeps it, and highlights follow the text. They are never saved in it.
  await search.fill("hippoc");
  const text = note(page, /^Note on Smith/u);
  await text.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(" and hippocampal");
  await expect.poll(() => highlighted(page)).toEqual(["hippocampal", "hippocampal"]);
  await expect.poll(async () => JSON.stringify(await stored())).toContain("volume and hippocampal");
  expect(JSON.stringify(await stored())).not.toContain("highlight");

  await search.fill("zebra");
  await expect.poll(shown).toEqual([]);
  await expect(view.getByRole("status")).toHaveText("No notes match.");
  await expect(list).toHaveCount(0);
  await search.fill("");
  await expect.poll(shown).toEqual(["Why we rest", "Napping and recall", "Sleep and memory in older adults"]);
  expect(await highlighted(page)).toEqual([]);
  await expect(page.locator(".search-match")).toHaveCount(0);

  // Opening a note that the search left out ends the search.
  await search.fill("memory");
  await expect.poll(shown).toHaveLength(2);
  await view.getByRole("button", { name: "New note" }).click();
  await page.getByRole("dialog", { name: "New note" }).getByRole("button", { name: /Why we rest/u }).click();
  await expect(note(page, /^Note on Costa/u)).toBeFocused();
  await expect(search).toHaveValue("");
});

test("a suggested change adds to a note or edits one passage, and leaves the rest", () => {
  const paragraph = (...content: object[]) => ({ type: "paragraph", ...(content.length && { content }) });
  const text = (value: string, ...marks: string[]) => ({ type: "text", text: value, ...(marks.length && { marks: marks.map((type) => ({ type })) }) });
  const now = new Date(2026, 11, 22);
  const added = [paragraph(text("Why it matters."))];
  const marker = paragraph(text("From AI, 22 December 2026", "italic"));
  expect(changeNote(null, { blocks: added }, now)?.content).toEqual([marker, ...added]);
  // An empty note doesn't leave an empty line above.
  expect(changeNote({ type: "doc", content: [paragraph()] }, { blocks: added }, now)?.content).toEqual([marker, ...added]);

  const footnote = { type: "footnote", content: [text("Aside")] };
  const mine = { type: "doc", content: [paragraph(text("One "), footnote, text("then a "), text("bold claim", "bold"), text(" here.")), paragraph(text("Twice, twice."))] };
  expect(changeNote(mine, { blocks: added }, now)?.content).toMatchObject([...mine.content, marker, ...added]);
  // The new words keep the old ones' formatting, and the footnote before them stays.
  const edited = changeNote(mine, { original: "bold claim", blocks: [paragraph(text("careful claim"))] });
  expect(edited?.content?.[0].content).toMatchObject([text("One "), footnote, text("then a "), text("careful claim", "bold"), text(" here.")]);
  expect(edited?.content?.[1]).toMatchObject(mine.content[1]);
  expect(changeNote(mine, { original: " here", blocks: [] })?.content?.[0].content?.at(-1)).toMatchObject(text("."));
  // Not there, there twice, or across something that isn't text: nothing changes.
  for (const original of ["missing", "wice", "One then", ""]) expect(changeNote(mine, { original, blocks: added })).toBeNull();
  expect(changeNote(null, { original: "One", blocks: added })).toBeNull();
});

test("the search ranks by BM25 and allows for word beginnings and mistakes", () => {
  const { notes } = notesOn([[sleep, "A cohort of adults, with a cohort inside."], [naps, "One cohort, and napping."], [{ id: "x", type: "book", title: "Sono em idosos", DOI: "10.1/x" }, "Privação de sono"]]);
  const index = indexNotes(notes.map((note) => ({ note, reference: note.reference })));
  const ids = (query: string) => searchNotes(index, query)?.ids;
  expect(ids("cohort nap")).toEqual(["note-lee2023", "note-smith2024"]);
  expect(ids("the cohort")).toEqual(ids("cohort"));
  expect(ids("privacao")).toEqual(["note-x"]);
  expect(ids("memroy")).toEqual(["note-smith2024"]);
  expect(ids("slepe")).toEqual(["note-smith2024"]);
  // Not a mistake: another year. And a DOI is one reference, not its numbers.
  expect(ids("2025")).toEqual([]);
  expect(ids("2024")).toEqual(["note-smith2024"]);
  expect(ids("https://doi.org/10.1000/sleep")).toEqual(["note-smith2024"]);
  expect(ids("  ?")).toBeUndefined();
  expect([mistakes("memroy", "memory", 2), mistakes("sleep", "sleep", 1), mistakes("nap", "napping", 1)]).toEqual([1, 0, 2]);
});

test("the switch is there without the outline and in a narrow window", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Hide outline" }).click();
  const corner = page.locator(".view-switch-corner");
  await expect(corner.getByRole("button", { name: "Notes" })).toBeVisible();
  await expect(corner.getByRole("button", { name: "Manuscript" })).toHaveAttribute("aria-pressed", "true");
  await page.evaluate(() => localStorage.clear());
  await page.setViewportSize({ width: 600, height: 800 });
  await page.reload();
  await corner.getByRole("button", { name: "Notes" }).press("Enter");
  await expect(corner.getByRole("button", { name: "Notes" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("main", { name: "Reference notes" })).toBeVisible();
});

test("the format keeps one note per reference and refuses unread changes", () => {
  let file = applyNoteAction(emptyNotes(), { action: "create", id: "note-aaaa", reference: sleep });
  expect(applyNoteAction(file, { action: "create", id: "note-bbbb", reference: sleep })).toBe(file);
  const document = { type: "doc", content: [paragraph("One")] };
  file = applyNoteAction(file, { action: "save", id: "note-aaaa", revision: 0, document }, "2030-01-01T00:00:00.000Z");
  expect(file.notes[0]).toMatchObject({ revision: 1, updatedAt: "2030-01-01T00:00:00.000Z" });
  expect(() => applyNoteAction(file, { action: "save", id: "note-aaaa", revision: 0, document })).toThrow("changed in another window");
  // Refreshing the reference's details isn't an edit of the note.
  expect(applyNoteAction(file, { action: "references", references: [{ id: "note-aaaa", reference: { ...sleep, title: "New" } }] }).notes[0])
    .toMatchObject({ revision: 1, updatedAt: "2030-01-01T00:00:00.000Z", reference: { title: "New" } });
  // The appendix and comments belong to the manuscript.
  expect(notesFile.safeParse({ version: 1, notes: [{ ...file.notes[0], document: { type: "doc", content: [paragraph("One"), { type: "appendix" }] } }] }).success).toBe(false);
});
