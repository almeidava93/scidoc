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

async function open(page: Page, request: import("@playwright/test").APIRequestContext) {
  const response = await request.get("/api/manuscript");
  const saved = await request.put("/api/manuscript", { headers: { "If-Match": response.headers().etag }, data: manuscript() });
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

const spelling = (page: Page) => page.locator(".ProseMirror .proofing-spelling");
const grammar = (page: Page) => page.locator(".ProseMirror .proofing-grammar");

test("checks English spelling and grammar, skipping citations, maths, code, acronyms and library names", async ({ page, request }) => {
  await open(page, request);
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  // Harper replaces the browser's spellcheck so words are never underlined twice.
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

test("leaves other languages to the browser and can be turned off", async ({ page, request }) => {
  await open(page, request);
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await expect(spelling(page).first()).toBeVisible({ timeout: 30_000 });

  await page.getByRole("menuitem", { name: "Tools" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Portuguese (Brazil)" }).click();
  await expect(spelling(page)).toHaveCount(0);
  await expect(editor).toHaveAttribute("spellcheck", "true");

  await page.getByRole("menuitem", { name: "Tools" }).click();
  await expect(page.getByRole("menuitemcheckbox", { name: "Check spelling and grammar (English only)" })).toBeVisible();
  await page.getByRole("menuitemcheckbox", { name: "English (United Kingdom)" }).click();
  await expect(spelling(page)).toHaveText(["recieved", "mispeled"]);

  await page.getByRole("menuitem", { name: "Tools" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Check spelling and grammar", exact: true }).click();
  await expect(spelling(page)).toHaveCount(0);
  await expect(grammar(page)).toHaveCount(0);
  await expect(editor).toHaveAttribute("spellcheck", "true");
});
