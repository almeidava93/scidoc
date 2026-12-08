import { spawnSync } from "node:child_process";
import { rm } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { unzipSync } from "fflate";
import { newManuscript } from "../shared/manuscript.ts";

test("uploads a figure, displays it, and restores its asset with a named version", async ({ page, request }) => {
  const original = await request.get("/api/manuscript");
  const reset = await request.put("/api/manuscript", { headers: { "If-Match": original.headers().etag }, data: newManuscript() });
  expect(reset.ok()).toBe(true);
  await page.goto("/");
  await page.getByRole("button", { name: "Figure", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Insert figure" });
  await dialog.getByLabel("PNG or JPEG").setInputFiles("fixtures/export/figures/calibration.png");
  await dialog.getByLabel("Alt text").fill("Calibration values across four targets");
  await dialog.getByLabel("Caption").fill("Calibration results");
  await dialog.getByRole("button", { name: "Insert figure" }).click();
  const figure = page.locator(".paper figure");
  await expect(figure.getByRole("img", { name: "Calibration values across four targets" })).toBeVisible();
  await expect(figure).toContainText("Calibration results");
  const source = await figure.locator("img").getAttribute("src");
  expect(source).toMatch(/^\/api\/figures\?path=/u);
  const asset = new URL(source ?? "", "http://localhost").searchParams.get("path") ?? "";
  expect((await request.get(source ?? "")).headers()["content-type"]).toBe("image/png");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("No unsaved changes")).toBeVisible();
  await page.reload();
  await expect(page.locator(".paper figure img")).toBeVisible();
  const saved = await request.get("/api/manuscript");
  if (spawnSync("pandoc", ["--version"]).status === 0) {
    const word = await request.post("/api/export?format=docx");
    expect(word.ok(), word.ok() ? undefined : await word.text()).toBe(true);
    expect(Object.keys(unzipSync(await word.body())).some((name) => name.startsWith("word/media/"))).toBe(true);
    const latex = await request.post("/api/export?format=latex");
    expect(latex.ok(), latex.ok() ? undefined : await latex.text()).toBe(true);
    expect(unzipSync(await latex.body())["figures/image-1.png"]).toBeDefined();
    if (spawnSync("tectonic", ["--version"]).status === 0) {
      const pdf = await request.post("/api/export?format=pdf", { timeout: 120_000 });
      expect(pdf.ok(), pdf.ok() ? undefined : await pdf.text()).toBe(true);
      expect((await pdf.body()).subarray(0, 5).toString()).toBe("%PDF-");
    }
  }
  const checkpoint = await request.post("/api/versions?name=Figure%20checkpoint", { headers: { "If-Match": saved.headers().etag } });
  expect(checkpoint.ok(), await checkpoint.text()).toBe(true);
  const id = (await checkpoint.json()).id;
  try {
    await rm(`.scidoc/test-workspace/${asset}`);
    expect((await request.get(source ?? "")).ok()).toBe(false);
    const restored = await request.post(`/api/versions?restore=${id}`, { headers: { "If-Match": saved.headers().etag } });
    expect(restored.ok(), await restored.text()).toBe(true);
    expect((await request.get(source ?? "")).ok()).toBe(true);
  } finally {
    await rm(`.scidoc/test-workspace/${asset}`, { force: true });
  }
});

test("rejects non-image uploads", async ({ request }) => {
  const invalid = await request.post("/api/figures", { headers: { "Content-Type": "image/png" }, data: "not an image" });
  expect(invalid.status()).toBe(422);
});
