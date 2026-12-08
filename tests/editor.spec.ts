import { expect, test } from "@playwright/test";

test("opens the workspace and formats a manuscript", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("status")).toHaveText("Local workspace");

  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await editor.fill("Methods");
  await page.getByLabel("Text style").selectOption("heading1");
  await expect(editor.getByRole("heading", { level: 1 })).toHaveText("Methods");

  await editor.press("End");
  await editor.press("Enter");
  await page.getByRole("button", { name: "Bold" }).click();
  await page.keyboard.insertText("Calibration results");
  await expect(editor.locator("strong")).toHaveText("Calibration results");
  await expect(page.getByRole("button", { name: "Bold" })).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("button", { name: "Bullets" }).click();
  await expect(editor.getByRole("listitem")).toHaveText("Calibration results");
});

test("serves the workspace API from the local app", async ({ request }) => {
  const response = await request.get("/api/workspace");
  expect(response.ok()).toBe(true);
  expect(response.headers()["cache-control"]).toBe("no-store");
  expect(await response.json()).toEqual({ manuscriptTitle: "Untitled manuscript" });
  expect((await request.get("/api/missing")).status()).toBe(404);
});
