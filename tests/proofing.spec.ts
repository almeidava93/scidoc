import { expect, type Page, test } from "@playwright/test";
import { newManuscript, type ManuscriptSnapshot } from "../shared/manuscript.ts";

const text = (value: string) => ({ type: "text", text: value });

function manuscript(): ManuscriptSnapshot {
  const snapshot = newManuscript();
  snapshot.references = [{ id: "zylberfeld2021", type: "article-journal", title: "Glycaemic control in primary care",
    author: [{ given: "Ilse", family: "Zylberfeld" }], issued: { "date-parts": [[2021]] } }];
  snapshot.document = { type: "doc", content: [
    { type: "heading", attrs: { id: "sec-methods", level: 1 }, content: [text("Methods")] },
    { type: "paragraph", content: [
      text("We recieved 120 responses from WONCA members, with HbA1c data from V.A.A. "),
      { type: "citation", attrs: { items: [{ referenceId: "zylberfeld2021" }] } },
      text(". Their was no difference between the the groups, as Zylberfeld reported for "),
      { type: "inlineMath", attrs: { latex: "\\alpha_{xyzzt}" } },
      text("."),
      { type: "footnote", content: [text("A footnote with a mispeled word.")] },
    ] },
    { type: "codeBlock", attrs: { language: null }, content: [text("pritn(reslt)")] },
  ] };
  return snapshot;
}

type Request = import("@playwright/test").APIRequestContext;

/**
 * Whether the bundled LanguageTool checks the text (after `npm run tools`), rather than Harper alone.
 * Waits for it to start, so a test sees one checker throughout.
 */
async function languageToolReady(request: Request) {
  for (let attempt = 0; attempt < 120; attempt++) {
    const { state } = await (await request.get("/api/proofing/status")).json() as { state: string };
    if (state !== "starting") return state === "ready";
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("LanguageTool did not start.");
}

async function open(page: Page, request: Request, snapshot = manuscript()) {
  await languageToolReady(request);
  const response = await request.get("/api/manuscript");
  const saved = await request.put("/api/manuscript", { headers: { "If-Match": response.headers().etag }, data: snapshot });
  expect(saved.ok(), await saved.text()).toBe(true);
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("proofing-test")) {
      localStorage.removeItem("scidoc-dictionary");
      localStorage.removeItem("scidoc-view");
      sessionStorage.setItem("proofing-test", "1");
    }
  });
  await page.goto("/");
}

// Leave the shared test workspace as the other tests expect it.
test.afterEach(async ({ request }) => {
  const response = await request.get("/api/manuscript");
  await request.put("/api/manuscript", { headers: { "If-Match": response.headers().etag }, data: newManuscript() });
});

/** Tools → Document language…: searches for the language and picks the first match with Enter. */
async function chooseLanguage(page: Page, name: string) {
  await page.getByRole("menuitem", { name: "Tools" }).click();
  await page.getByRole("menuitem", { name: "Document language…" }).click();
  const dialog = page.getByRole("dialog", { name: "Document language" });
  // Parts of the first and last words, in any case, narrow the list to one language.
  const words = name.replace(/[()]/gu, "").split(" ");
  await dialog.getByRole("searchbox", { name: "Search languages" }).fill(`${words[0].slice(0, 4).toLowerCase()} ${words[words.length - 1]}`);
  await expect(dialog.getByRole("list", { name: "Languages" }).getByRole("button")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
}

const spelling = (page: Page) => page.locator(".ProseMirror .proofing-spelling");
const grammar = (page: Page) => page.locator(".ProseMirror .proofing-grammar");

test("checks English spelling and grammar, skipping citations, maths, code, acronyms and library names", async ({ page, request }) => {
  await open(page, request);
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  // SciDoc's checker replaces the browser's spellcheck so words are never underlined twice.
  await expect(spelling(page)).toHaveText(["recieved", "mispeled"], { timeout: 30_000 });
  await expect(editor).toHaveAttribute("spellcheck", "false");
  await expect(grammar(page).filter({ hasText: "the the" })).toHaveCount(1);
  await expect(grammar(page).filter({ hasText: /^Their$/u })).toHaveCount(1);

  // A suggestion replaces the word; the underline goes with it.
  await spelling(page).filter({ hasText: "recieved" }).click({ button: "right" });
  const menu = page.getByRole("menu", { name: /^Spelling: / });
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: "received", exact: true }).click();
  await expect(editor).toContainText("We received 120 responses");
  await expect(spelling(page)).toHaveText(["mispeled"]);

  // Grammar issues can be ignored for the session.
  await grammar(page).filter({ hasText: "the the" }).click({ button: "right" });
  await page.getByRole("menu", { name: /^Grammar: / }).getByRole("menuitem", { name: "Ignore" }).click();
  await expect(grammar(page).filter({ hasText: "the the" })).toHaveCount(0);
  await expect(grammar(page).filter({ hasText: /^Their$/u })).toHaveCount(1);

  // A word added to the dictionary stays accepted after a reload.
  await spelling(page).filter({ hasText: "mispeled" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Add “mispeled” to dictionary" }).click();
  await expect(spelling(page)).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.getByText("All changes saved", { exact: true })).toBeVisible();
  await page.reload();
  await expect(grammar(page).filter({ hasText: /^Their$/u })).toHaveCount(1, { timeout: 30_000 });
  await expect(spelling(page)).toHaveCount(0);
});

test("checks other languages with LanguageTool, or leaves them to the browser, and can be turned off", async ({ page, request }) => {
  const languageTool = await languageToolReady(request);
  await open(page, request);
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await expect(spelling(page).first()).toBeVisible({ timeout: 30_000 });

  await chooseLanguage(page, "Portuguese (Brazil)");
  if (languageTool) {
    // LanguageTool checks Portuguese too, so SciDoc's checker stays on instead of the browser's.
    await expect(editor).toHaveAttribute("spellcheck", "false");
    await page.getByRole("menuitem", { name: "Tools" }).click();
    await expect(page.getByRole("menuitemcheckbox", { name: "Check spelling and grammar", exact: true })).toBeChecked();
    await page.keyboard.press("Escape");
  } else {
    // Harper checks English only, so the browser's spellcheck takes over.
    await expect(spelling(page)).toHaveCount(0);
    await expect(editor).toHaveAttribute("spellcheck", "true");
    await page.getByRole("menuitem", { name: "Tools" }).click();
    await expect(page.getByRole("menuitemcheckbox", { name: "Check spelling and grammar", exact: true }))
      .toHaveAccessibleDescription("Not available for this language");
    await page.keyboard.press("Escape");
  }

  await chooseLanguage(page, "English (United Kingdom)");
  await expect(spelling(page)).toHaveText(["recieved", "mispeled"]);

  await page.getByRole("menuitem", { name: "Tools" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Check spelling and grammar", exact: true }).click();
  await expect(spelling(page)).toHaveCount(0);
  await expect(grammar(page)).toHaveCount(0);
  await expect(editor).toHaveAttribute("spellcheck", "true");
});

test("LanguageTool catches agreement errors in English and Portuguese", async ({ page, request }) => {
  test.skip(!await languageToolReady(request), "Requires the bundled LanguageTool: run npm run tools.");
  const snapshot = newManuscript();
  snapshot.document = { type: "doc", content: [
    { type: "paragraph", content: [text("The results was consistent across sites.")] },
  ] };
  await open(page, request, snapshot);
  // Harper misses this agreement error; LanguageTool catches it.
  await expect(grammar(page).filter({ hasText: /^was$/u })).toHaveCount(1, { timeout: 30_000 });
  await grammar(page).filter({ hasText: /^was$/u }).click({ button: "right" });
  await page.getByRole("menu", { name: /^Grammar: / }).getByRole("menuitem", { name: "were", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Manuscript" })).toContainText("The results were consistent");

  await chooseLanguage(page, "Portuguese (Brazil)");
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await editor.press("ControlOrMeta+a");
  await editor.pressSequentially("Os resultados foi consistentes entre os centros.");
  await expect(grammar(page).filter({ hasText: "foi consistentes" })).toHaveCount(1, { timeout: 30_000 });
});
