import { expect, test } from "@playwright/test";

test("keeps file actions in the menu and lets the outline collapse", async ({ page }) => {
  await page.goto("/");
  await page.getByText("File", { exact: true }).click();
  await expect(page.getByRole("button", { name: "Save project" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Open project" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Export", exact: true })).toBeVisible();
  await page.getByText("File", { exact: true }).click();
  await page.locator(".outline-disclosure > summary").click();
  await expect(page.getByRole("navigation", { name: "Manuscript outline" })).toBeHidden();
  await expect(page.getByRole("button", { name: "Bold" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Italic" })).toBeVisible();
});

test("recovers unsaved edits after the window closes and clears the offer after saving", async ({ page, request }) => {
  const title = `Recovered draft ${Date.now()}`;
  await request.delete("/api/recovery");
  await page.goto("/");
  const recoverySaved = page.waitForResponse((response) => response.url().endsWith("/api/recovery") && response.request().method() === "POST" && response.ok());
  await page.getByRole("textbox", { name: "Title", exact: true }).fill(title);
  await recoverySaved;
  await page.reload();
  await expect(page.getByRole("button", { name: "Restore draft" })).toBeVisible();
  await page.getByRole("button", { name: "Restore draft" }).click();
  await expect(page.getByRole("textbox", { name: "Title", exact: true })).toHaveValue(title);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("No unsaved changes")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "Restore draft" })).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Title", exact: true })).toHaveValue(title);
});
