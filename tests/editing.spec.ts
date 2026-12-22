import { spawnSync } from "node:child_process";
import { expect, type Page, test } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";
import { newManuscript } from "../shared/manuscript.ts";
import { toolCommand } from "../server/tools.ts";
import { openMenu } from "./shell.ts";

test.beforeEach(async ({ request }) => {
  const response = await request.get("/api/manuscript");
  expect(response.ok()).toBe(true);
  const reset = await request.put("/api/manuscript", {
    headers: { "If-Match": response.headers().etag },
    data: newManuscript(),
  });
  expect(reset.ok()).toBe(true);
});

async function openEditor(page: Page, text: string) {
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await editor.fill(text);
  return editor;
}

test("formats selected text from the floating selection menu", async ({ page }) => {
  const editor = await openEditor(page, "Calibration drift matters");
  await editor.press("End");
  await editor.press("Shift+Control+ArrowLeft");
  const menu = page.getByRole("toolbar", { name: "Selection formatting" });
  await expect(menu).toBeVisible();
  await menu.getByRole("button", { name: "Italic" }).click();
  await expect(editor.locator("em")).toHaveText("matters");
  await expect(menu.getByRole("button", { name: "Italic" })).toHaveAttribute("aria-pressed", "true");

  await editor.press("End");
  await expect(menu).toBeHidden();
});

test("opens, edits, and removes a link from the link card", async ({ page }) => {
  const editor = await openEditor(page, "See the protocol");
  await editor.press("End");
  await editor.press("Shift+Control+ArrowLeft");
  await editor.press("Control+k");
  await page.getByLabel("Web address").fill("https://example.org/protocol");
  await page.getByRole("button", { name: "Apply" }).click();
  const link = editor.getByRole("link", { name: "protocol" });
  await expect(link).toHaveAttribute("href", "https://example.org/protocol");

  await link.click();
  const card = page.getByRole("group", { name: "Link" });
  await expect(card.getByRole("link")).toHaveAttribute("href", "https://example.org/protocol");
  await expect(card.getByRole("link")).toHaveAttribute("target", "_blank");
  await card.getByRole("button", { name: "Remove" }).click();
  await expect(editor.getByRole("link")).toHaveCount(0);
  await expect(editor).toHaveText("See the protocol");
});

test("inserts blocks from the slash command menu", async ({ page }) => {
  const editor = await openEditor(page, "Results");
  await editor.press("End");
  await editor.press("Enter");
  await page.keyboard.type("/head");
  const menu = page.getByRole("listbox", { name: "Insert block" });
  await expect(menu.getByRole("option")).toHaveCount(3);
  await expect(menu.getByRole("option", { selected: true })).toContainText("Heading 1");
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("option", { selected: true })).toContainText("Heading 2");
  await page.keyboard.press("Enter");
  await expect(menu).toBeHidden();
  await page.keyboard.insertText("Primary outcome");
  await expect(editor.getByRole("heading", { level: 2 })).toContainText("Primary outcome");

  await editor.press("End");
  await editor.press("Enter");
  await page.keyboard.type("/");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await page.keyboard.type("not a command");
  await expect(editor.getByText("/not a command")).toBeVisible();

  await editor.press("End");
  await editor.press("Enter");
  await page.keyboard.type("/table");
  await page.keyboard.press("Enter");
  await expect(editor.getByRole("table")).toBeVisible();
  await expect(editor.locator("p", { hasText: "/table" })).toHaveCount(0);
});

test("finds and replaces text without touching citations", async ({ page }) => {
  const editor = await openEditor(page, "Bench drift. The bench was calibrated; benchmarks differ.");
  await page.keyboard.press("Control+f");
  const find = page.getByRole("search", { name: "Find and replace" });
  await find.getByLabel("Find", { exact: true }).fill("bench");
  await expect(find.getByText("1 of 3")).toBeVisible();
  await expect(editor.locator(".find-match")).toHaveCount(3);

  await find.getByRole("button", { name: "Whole words only" }).click();
  await expect(find.getByText("1 of 2")).toBeVisible();
  await find.getByRole("button", { name: "Match case" }).click();
  await expect(find.getByText("1 of 1")).toBeVisible();
  await find.getByRole("button", { name: "Match case" }).click();

  await find.getByRole("button", { name: "Show replace" }).click();
  await find.getByLabel("Replace with").fill("rig");
  await find.getByRole("button", { name: "Replace all" }).click();
  await expect(editor).toHaveText("rig drift. The rig was calibrated; benchmarks differ.");
  await expect(find.getByText("No results")).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(find).toBeHidden();
  await expect(editor.locator(".find-match")).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(editor).toHaveText("Bench drift. The bench was calibrated; benchmarks differ.");
});

test("edits tables from the contextual table toolbar and the caption line", async ({ page }) => {
  const editor = await openEditor(page, "Table intro");
  await editor.press("End");
  await page.getByRole("button", { name: "Table", exact: true }).click();
  const toolbar = page.getByRole("group", { name: "Table" });
  await expect(toolbar).toBeVisible();
  const rows = editor.getByRole("row");
  const startRows = await rows.count();
  const startColumns = await rows.first().getByRole("cell").or(rows.first().getByRole("columnheader")).count();

  await toolbar.getByRole("button", { name: "Insert row below" }).click();
  await expect(rows).toHaveCount(startRows + 1);
  await toolbar.getByRole("button", { name: "Insert column right" }).click();
  await expect(rows.first().getByRole("cell").or(rows.first().getByRole("columnheader"))).toHaveCount(startColumns + 1);
  await toolbar.getByRole("button", { name: "Delete column" }).click();
  await expect(rows.first().getByRole("cell").or(rows.first().getByRole("columnheader"))).toHaveCount(startColumns);

  // The caption is typed on the line above the table, after its bold number.
  await expect(editor.locator(".table-label")).toHaveText("Table 1.");
  await editor.getByRole("textbox", { name: "Table 1 caption" }).fill("Calibration offsets");
  await expect(editor.getByRole("table")).toHaveAttribute("data-caption", "Calibration offsets");

  await toolbar.getByRole("button", { name: "Delete table" }).click();
  await expect(editor.getByRole("table")).toHaveCount(0);
  await expect(toolbar).toBeHidden();
});

test("renders equations and shows their LaTeX while editing", async ({ page }) => {
  const editor = await openEditor(page, "Model");
  await editor.press("End");
  await page.getByRole("button", { name: "Equation", exact: true }).click();
  await page.keyboard.insertText("E = mc^2");
  const preview = editor.locator(".equation-preview");
  await expect(preview.locator(".katex")).toBeVisible();
  await expect(preview).toHaveClass(/editing/u);
  await expect(editor.locator("[data-equation]")).toBeVisible();

  await editor.getByText("Model").click();
  await expect(editor.locator("[data-equation]")).toBeHidden();
  await expect(preview).not.toHaveClass(/editing/u);
  await expect(preview.locator("annotation")).toHaveText("E = mc^2");

  await preview.click();
  await expect(editor.locator("[data-equation]")).toBeVisible();
});

test("inserts special characters and cleans pasted Word markup", async ({ page }) => {
  const editor = await openEditor(page, "Temperature 20");
  await editor.press("End");
  await openMenu(page, "Insert");
  await page.getByRole("menuitem", { name: "Special character…" }).click();
  const dialog = page.getByRole("dialog", { name: "Special characters" });
  await dialog.getByLabel("Search characters").fill("celsius");
  await dialog.getByRole("button", { name: "Insert degree celsius" }).click();
  await expect(dialog).toBeHidden();
  await expect(editor).toHaveText("Temperature 20℃");

  await editor.press("End");
  await editor.press("Enter");
  await page.evaluate(() => {
    const html = `<p class="MsoNormal" style="font-family:Calibri;color:#333"><b>Key</b> <span style="font-style:italic">finding</span></p>
      <p class="MsoListParagraphCxSpFirst" style="mso-list:l0 level1 lfo1"><span style="mso-list:Ignore">·<span>&nbsp;&nbsp;</span></span>First</p>
      <p class="MsoListParagraphCxSpLast" style="mso-list:l0 level1 lfo1"><span style="mso-list:Ignore">·<span>&nbsp;&nbsp;</span></span>Second</p>`;
    const data = new DataTransfer();
    data.setData("text/html", html);
    data.setData("text/plain", "Key finding\nFirst\nSecond");
    document.querySelector(".tiptap")?.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(editor.locator("strong", { hasText: "Key" })).toBeVisible();
  await expect(editor.locator("em", { hasText: "finding" })).toBeVisible();
  await expect(editor.getByRole("list").getByRole("listitem")).toHaveText(["First", "Second"]);
  await expect(editor.locator("[style*='Calibri'], [class^='Mso']")).toHaveCount(0);
});

test("never matches or replaces text inside a citation", async ({ page, request }) => {
  const snapshot = newManuscript();
  snapshot.references = [{ id: "chen", type: "book", title: "Bench methods", author: [{ family: "Chen" }], issued: { "date-parts": [[2021]] } }];
  snapshot.document.content = [{ type: "paragraph", content: [
    { type: "text", text: "Bench drift " },
    { type: "citation", attrs: { items: [{ referenceId: "chen" }] } },
    { type: "text", text: " affects bench work." },
  ] }];
  const current = await request.get("/api/manuscript");
  expect((await request.put("/api/manuscript", { headers: { "If-Match": current.headers().etag }, data: snapshot })).ok()).toBe(true);

  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  const citation = editor.locator("[data-citation]");
  await expect(citation).toHaveText("(Chen, 2021)");
  await editor.click();
  await page.keyboard.press("Control+h");
  const find = page.getByRole("search", { name: "Find and replace" });
  const query = find.getByLabel("Find", { exact: true });

  await query.fill("Chen");
  await expect(find.getByText("No results")).toBeVisible();
  await query.fill("drift (");
  await expect(find.getByText("No results")).toBeVisible();

  await query.fill("bench");
  await expect(find.getByText("1 of 2")).toBeVisible();
  await find.getByLabel("Replace with").fill("rig");
  await find.getByRole("button", { name: "Replace all" }).click();
  await expect(editor).toContainText("rig drift (Chen, 2021) affects rig work.");
  await expect(citation).toHaveCount(1);
});

test("keeps table edits made in the toolbar in the export", async ({ page, request }) => {
  test.skip(spawnSync(toolCommand("pandoc"), ["--version"]).status !== 0 && !process.env.SCIDOC_TEST_EXPORTS, "Requires Pandoc.");
  const editor = await openEditor(page, "Offsets");
  await editor.press("End");
  await page.getByRole("button", { name: "Table", exact: true }).click();
  const toolbar = page.getByRole("group", { name: "Table" });
  await page.keyboard.insertText("Protocol");
  await page.keyboard.press("Tab");
  await page.keyboard.insertText("Offset");
  await toolbar.getByRole("button", { name: "Insert row below" }).click();
  // Like Word, adding a row keeps the cursor where it was; Tab moves into the new row.
  await expect(editor).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.insertText("Cross-check");
  await page.keyboard.press("Tab");
  await page.keyboard.insertText("0.12");
  await editor.getByRole("textbox", { name: "Table 1 caption" }).fill("Calibration offsets");
  await page.keyboard.press("Control+s");
  await expect(page.getByText("All changes saved")).toBeVisible();

  const saved = await (await request.get("/api/manuscript")).json();
  const table = saved.document.content.find((node: { type: string }) => node.type === "table");
  expect(table.attrs.caption).toBe("Calibration offsets");
  expect(table.content).toHaveLength(3);

  const latex = await request.post("/api/export?format=latex");
  expect(latex.ok(), latex.ok() ? undefined : await latex.text()).toBe(true);
  const tex = strFromU8(unzipSync(await latex.body())["main.tex"]);
  expect(tex).toMatch(/\\caption\{Calibration\s+offsets\}/u);
  // The header row is bold.
  expect(tex).toMatch(/\\bfseries\s+Protocol\s*&\s*\\bfseries\s+Offset/u);
  expect(tex).toMatch(/Cross-check\s*&\s*0\.12/u);
});

test("scrolls each match into view while typing and on Enter", async ({ page, request }) => {
  const snapshot = newManuscript();
  const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
  snapshot.document.content = [
    paragraph("Drift appears first here."),
    ...Array.from({ length: 60 }, (_, index) => paragraph(`Filler paragraph ${index + 1} about bench calibration.`)),
    paragraph("Drift appears again at the end."),
  ];
  const current = await request.get("/api/manuscript");
  expect((await request.put("/api/manuscript", { headers: { "If-Match": current.headers().etag }, data: snapshot })).ok()).toBe(true);

  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  const last = editor.getByText("Drift appears again at the end.");
  await expect(last).not.toBeInViewport();
  await editor.click();
  await page.keyboard.press("Control+f");
  const find = page.getByRole("search", { name: "Find and replace" });
  await find.getByLabel("Find", { exact: true }).fill("drift");
  await expect(find.getByText("1 of 2")).toBeVisible();

  await page.keyboard.press("Enter");
  await expect(find.getByText("2 of 2")).toBeVisible();
  await expect(editor.locator(".find-match.current")).toBeInViewport();
  await expect(last).toBeInViewport();

  await page.keyboard.press("Shift+Enter");
  await expect(find.getByText("1 of 2")).toBeVisible();
  await expect(editor.getByText("Drift appears first here.")).toBeInViewport();
});
