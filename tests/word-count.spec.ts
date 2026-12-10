import { expect, test } from "@playwright/test";
import { currentSchemaVersion, type ManuscriptSnapshot } from "../shared/manuscript.ts";

const text = (value: string) => ({ type: "text", text: value });
const para = (...content: object[]) => ({ type: "paragraph", content });
const cell = (value: string, type = "tableCell") => ({ type, content: [para(text(value))] });

/** One of each part of a manuscript, with a known number of words in each. */
function manuscript(): ManuscriptSnapshot {
  return {
    schemaVersion: currentSchemaVersion,
    citationStyle: "apa",
    metadata: { title: "Counting words in a manuscript", authors: [], abstract: "A short abstract here.", language: "en-US" },
    references: [],
    document: { type: "doc", content: [
      { type: "heading", attrs: { id: "sec-intro", level: 1 }, content: [text("Introduction")] },
      para(text("Alpha beta gamma."), { type: "footnote", content: [text("A note of five words.")] }),
      { type: "bulletList", content: [{ type: "listItem", content: [para(text("Delta epsilon"))] }] },
      { type: "blockquote", content: [para(text("Zeta COVID-19 don't."))] },
      { type: "table", attrs: { id: "tbl-sites", caption: "Readings by site, not counted." }, content: [
        { type: "tableRow", content: [cell("Site", "tableHeader"), cell("Mean", "tableHeader")] },
        { type: "tableRow", content: [cell("North"), cell("2.5")] },
      ] },
      { type: "equation", attrs: { id: "eq-energy" }, content: [text("E = mc^2")] },
      { type: "appendix", attrs: { title: "Supplementary material" } },
      { type: "heading", attrs: { id: "sec-extra", level: 1 }, content: [text("Extra")] },
      para(text("One two three.")),
    ] },
  };
}

test("counts the main text apart from the abstract, headings, tables, footnotes and appendix", async ({ page, request }) => {
  const current = await request.get("/api/manuscript");
  const saved = await request.put("/api/manuscript", { headers: { "If-Match": current.headers().etag }, data: manuscript() });
  expect(saved.ok(), await saved.text()).toBe(true);
  await request.delete("/api/recovery");
  await page.goto("/");

  // Alpha beta gamma, Delta epsilon, Zeta COVID-19 don't: eight words.
  const status = page.getByRole("button", { name: "8 words", exact: true });
  await expect(status).toBeVisible();
  await status.click();
  const dialog = page.getByRole("dialog", { name: "Word count" });
  const row = (name: string) => dialog.getByRole("term").filter({ hasText: new RegExp(`^${name}$`, "u") }).locator("xpath=following-sibling::dd");
  await expect(row("Main text")).toHaveText("8 words");
  await expect(row("Characters without spaces")).toHaveText("45");
  await expect(row("Abstract")).toHaveText("4");
  await expect(row("Section headings")).toHaveText("1");
  await expect(row("Tables")).toHaveText("4");
  await expect(row("Footnotes")).toHaveText("5");
  await expect(row("Equations and code")).toHaveText("3");
  await expect(row("Appendix")).toHaveText("4");
  await expect(row("Everything, with the abstract")).toHaveText("29");
  await dialog.getByRole("button", { name: "Close" }).click();

  // The count follows typing, and the shortcut and Tools menu open the same dialog.
  const editor = page.getByRole("textbox", { name: "Manuscript", exact: true });
  await editor.getByText("Delta epsilon").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" eta");
  await expect(page.getByRole("button", { name: "9 words", exact: true })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+Shift+C");
  await expect(row("Main text")).toHaveText("9 words");
  await page.keyboard.press("Escape");
  await page.getByRole("menuitem", { name: "Tools", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Word count/u }).click();
  await expect(dialog).toBeVisible();
});
