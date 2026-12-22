import { expect, test } from "@playwright/test";
import { newManuscript } from "../shared/manuscript.ts";
import { openMenu } from "./shell.ts";

test("keeps file actions in the menu bar and lets the outline collapse", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.removeItem("scidoc-view"));
  await page.reload();
  const menu = await openMenu(page, "File");
  for (const item of ["Save project", "Open project…", "Word (DOCX)", "LaTeX (ZIP)", "PDF", "Version history", "Print"]) {
    await expect(menu.getByRole("menuitem", { name: item })).toBeVisible();
  }
  // From the keyboard: down the commands, right to the next menu.
  await expect(menu.getByRole("menuitem", { name: /^Save (Ctrl|⌘)/u })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("menu", { name: "Edit" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: "Edit", exact: true })).toBeFocused();
  // Exporting has a button of its own.
  await page.getByRole("button", { name: "Export" }).click();
  await expect(page.getByRole("menu", { name: "Export" }).getByRole("menuitem")).toHaveText(["Word (DOCX)", "LaTeX (ZIP)", "PDF"]);
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Hide outline" }).click();
  await expect(page.getByRole("navigation", { name: "Manuscript outline" })).toBeHidden();
  await openMenu(page, "View");
  await page.getByRole("menuitemcheckbox", { name: "Outline" }).click();
  await expect(page.getByRole("navigation", { name: "Manuscript outline" })).toBeVisible();
  await page.getByRole("button", { name: "More tools" }).click();
  for (const name of ["Bold", "Italic", "Underline", "Strikethrough", "Link", "Quote", "Undo", "Redo"]) {
    await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
  }
});

test("shows word counts and keeps view preferences per browser", async ({ page, request }) => {
  // Whatever an earlier test left would be counted too.
  const current = await request.get("/api/manuscript");
  expect((await request.put("/api/manuscript", { headers: { "If-Match": current.headers().etag }, data: newManuscript() })).ok()).toBe(true);
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Manuscript", exact: true });
  await editor.fill("One two three four.");
  await expect(page.getByText("4 words", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Pageless" }).click();
  await page.getByRole("button", { name: "Zoom in" }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: "Pageless" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: /^Zoom 110%/u })).toBeVisible();
  await page.evaluate(() => localStorage.removeItem("scidoc-view"));
});

test("recovers unsaved edits after the window closes and clears the offer after saving", async ({ page, request }) => {
  const title = `Recovered draft ${Date.now()}`;
  await request.delete("/api/recovery");
  await page.goto("/");
  // Simulate a workspace that cannot be written, so autosave fails and only the recovery copy holds the edit.
  await page.route("**/api/manuscript", (route) => route.request().method() === "PUT"
    ? route.fulfill({ status: 503, contentType: "application/json", body: '{"error":"Workspace unavailable."}' }) : route.continue());
  const recoverySaved = page.waitForResponse((response) => response.url().endsWith("/api/recovery") && response.request().method() === "POST" && response.ok());
  await page.getByRole("textbox", { name: "Title", exact: true }).fill(title);
  await recoverySaved;
  await expect(page.getByText("Not saved. Retrying…")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "Restore draft" })).toBeVisible();
  await page.unroute("**/api/manuscript");
  await page.getByRole("button", { name: "Restore draft" }).click();
  await expect(page.getByRole("textbox", { name: "Title", exact: true })).toHaveValue(title);
  await expect(page.getByText("All changes saved")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "Restore draft" })).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Title", exact: true })).toHaveValue(title);
});
