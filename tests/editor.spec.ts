import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { newManuscript } from "../shared/manuscript.ts";

test.beforeEach(async ({ request }) => {
  const response = await request.get("/api/manuscript");
  expect(response.ok()).toBe(true);
  const reset = await request.put("/api/manuscript", {
    headers: { "If-Match": response.headers().etag },
    data: newManuscript(),
  });
  expect(reset.ok()).toBe(true);
});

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

  await editor.press("End");
  await page.getByRole("button", { name: "Equation", exact: true }).click();
  await expect(editor.locator("[data-equation]")).toBeVisible();
  await page.getByRole("button", { name: "Table", exact: true }).click();
  await expect(editor.getByRole("table")).toBeVisible();
});

test("serves the workspace API from the local app", async ({ request }) => {
  const response = await request.get("/api/workspace");
  expect(response.ok()).toBe(true);
  expect(response.headers()["cache-control"]).toBe("no-store");
  expect(await response.json()).toEqual({ manuscriptTitle: "Untitled manuscript" });
  expect((await request.get("/api/missing")).status()).toBe(404);
});

test("saves a title and edits and reloads them", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Title").fill("Calibration notes");
  await page.getByLabel("Authors (one per line)").fill("Mira Chen\nRafael Silva");
  await page.getByLabel("Abstract").fill("A fictional calibration study.");
  await page.getByRole("textbox", { name: "Manuscript" }).fill("Record both protocols.");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("No unsaved changes", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Title")).toHaveValue("Calibration notes");
  await expect(page.getByLabel("Authors (one per line)")).toHaveValue("Mira Chen\nRafael Silva");
  await expect(page.getByLabel("Abstract")).toHaveValue("A fictional calibration study.");
  await expect(page.getByRole("textbox", { name: "Manuscript" })).toHaveText("Record both protocols.");
});

test("round-trips the scientific manuscript and rejects a stale save", async ({ request, page }) => {
  const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
  const content = [
    { type: "heading", attrs: { level: 1, id: "sec-methods" }, content: [{ type: "text", text: "Methods" }] },
    { type: "heading", attrs: { level: 2, id: "sec-calibration" }, content: [{ type: "text", text: "Calibration" }] },
    { type: "paragraph", content: [
      { type: "citation", attrs: { items: [{ referenceId: "chen2021" }, { referenceId: "silva2023", locator: "12–14", label: "page" }] } },
      { type: "crossReference", attrs: { targetId: "eq-mean" } },
    ] },
    { type: "equation", attrs: { id: "eq-mean" }, content: [{ type: "text", text: "\\bar{x} = \\frac{1}{n}\\sum_{i=1}^n x_i" }] },
    { type: "heading", attrs: { level: 1, id: "sec-results" }, content: [{ type: "text", text: "Results" }] },
    { type: "figure", attrs: { id: "fig-observations", data: { asset: "figures/calibration.png", alt: "Two curves", caption: "Calibration readings" } } },
    { type: "table", attrs: { id: "tbl-summary", caption: "Summary of the calibration readings." }, content: [
      { type: "tableRow", content: [
        { type: "tableHeader", content: [paragraph("Protocol")] },
        { type: "tableHeader", content: [paragraph("Mean reading")] },
      ] },
      { type: "tableRow", content: [
        { type: "tableCell", content: [paragraph("A")] },
        { type: "tableCell", content: [paragraph("2.5")] },
      ] },
    ] },
  ];
  const manuscript = {
    schemaVersion: 1,
    metadata: { title: "Comparing Two Measurement Protocols", authors: ["Mira Chen", "Rafael Silva"], abstract: "A fictional calibration study." },
    document: { type: "doc", content },
    references: [
      { id: "chen2021", type: "article-journal", title: "Sampling Strategies for Bench Calibration", issued: { "date-parts": [[2021]] } },
      { id: "silva2023", type: "article-journal", title: "Comparing Repeated Measurements Across Protocols", issued: { "date-parts": [[2023]] } },
    ],
  };
  const current = await request.get("/api/manuscript");
  const headers = { "If-Match": current.headers().etag };
  const saved = await request.put("/api/manuscript", { headers, data: manuscript });
  expect(saved.ok()).toBe(true);
  const reloaded = await request.get("/api/manuscript");
  expect(reloaded.headers().etag).toBe(saved.headers().etag);
  expect(await reloaded.json()).toMatchObject(manuscript);
  const onDisk = await readFile(".scidoc/test-workspace/manuscript.json", "utf8");
  expect(JSON.parse(onDisk)).toMatchObject(manuscript);

  const stale = await request.put("/api/manuscript", {
    headers,
    data: { ...manuscript, metadata: { ...manuscript.metadata, title: "Stale title" } },
  });
  expect(stale.status()).toBe(412);
  const invalid = await request.put("/api/manuscript", {
    headers: { "If-Match": saved.headers().etag },
    data: { ...manuscript, schemaVersion: 2 },
  });
  expect(invalid.status()).toBe(422);
  const invalidEquation = await request.put("/api/manuscript", {
    headers: { "If-Match": saved.headers().etag },
    data: { ...manuscript, document: { type: "doc", content: [{ type: "equation", content: [paragraph("Invalid")] }] } },
  });
  expect(invalidEquation.status()).toBe(422);

  await page.goto("/");
  await expect(page.getByRole("heading", { name: manuscript.metadata.title })).toBeVisible();
  const editor = page.getByRole("textbox", { name: "Manuscript" });
  await expect(editor.getByText("Calibration readings")).toBeVisible();
  await expect(editor.getByRole("cell", { name: "2.5" })).toBeVisible();
  await expect(editor.getByText("Reference to eq-mean")).toBeVisible();
  await expect(editor.getByText("[chen2021; silva2023, 12–14]")).toBeVisible();
});
