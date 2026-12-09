import { spawnSync } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { unzipSync } from "fflate";
import { newManuscript } from "../shared/manuscript.ts";
import { toolCommand } from "../server/tools.ts";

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
  await expect(page.getByText("All changes saved")).toBeVisible();
  await page.reload();
  await expect(page.locator(".paper figure img")).toBeVisible();
  const saved = await request.get("/api/manuscript");
  if (spawnSync(toolCommand("pandoc"), ["--version"]).status === 0) {
    const word = await request.post("/api/export?format=docx");
    expect(word.ok(), word.ok() ? undefined : await word.text()).toBe(true);
    expect(Object.keys(unzipSync(await word.body())).some((name) => name.startsWith("word/media/"))).toBe(true);
    const latex = await request.post("/api/export?format=latex");
    expect(latex.ok(), latex.ok() ? undefined : await latex.text()).toBe(true);
    expect(unzipSync(await latex.body())["figures/image-1.png"]).toBeDefined();
    if (spawnSync(toolCommand("tectonic"), ["--version"]).status === 0) {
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

test("replaces a selected figure without changing its target and reports asset problems", async ({ page, request }) => {
  const image = await request.post("/api/figures", { headers: { "Content-Type": "image/png" },
    data: await readFile("fixtures/export/figures/calibration.png") });
  expect(image.ok()).toBe(true);
  const first = (await image.json()).asset as string;
  const manuscript = newManuscript();
  manuscript.document.content = [{ type: "figure", attrs: { id: "figure-target", data: { asset: first, alt: "Original", caption: "Original caption" } } }];
  const current = await request.get("/api/manuscript");
  expect((await request.put("/api/manuscript", { headers: { "If-Match": current.headers().etag }, data: manuscript })).ok()).toBe(true);
  let second = "";
  try {
    await page.goto("/");
    await page.getByRole("img", { name: "Original" }).click();
    await page.getByRole("button", { name: "Edit figure" }).click();
    const dialog = page.getByRole("dialog", { name: "Edit figure" });
    await dialog.getByLabel("PNG or JPEG").setInputFiles("fixtures/export/figures/calibration.png");
    await dialog.getByLabel("Alt text").fill("Replacement");
    await dialog.getByLabel("Caption").fill("Replacement caption");
    await dialog.getByRole("button", { name: "Save figure" }).click();
    await expect(page.getByRole("img", { name: "Replacement" })).toBeVisible();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("All changes saved")).toBeVisible();
    const saved = await (await request.get("/api/manuscript")).json();
    expect(saved.document.content[0].attrs.id).toBe("figure-target");
    expect(saved.document.content[0].attrs.data.caption).toBe("Replacement caption");
    second = saved.document.content[0].attrs.data.asset;
    expect(second).not.toBe(first);
    const inventory = await (await request.get("/api/figures?inventory=1")).json();
    expect(inventory.unused).toContain(first);
    expect(inventory.missing).toEqual([]);
    await rm(`.scidoc/test-workspace/${second}`);
    const missing = await (await request.get("/api/figures?inventory=1")).json();
    expect(missing.missing).toContain(second);
  } finally {
    for (const asset of [first, second]) if (asset) await rm(`.scidoc/test-workspace/${asset}`, { force: true });
  }
});
