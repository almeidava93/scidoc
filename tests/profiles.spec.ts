import { readFile, rm } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { newManuscript } from "../shared/manuscript.ts";

test("creates, selects, and restores a named journal profile", async ({ page, request }) => {
  const path = ".scidoc/test-workspace/profiles.json";
  await rm(path, { force: true });
  try {
    const previous = await request.get("/api/manuscript");
    expect((await request.put("/api/manuscript", { headers: { "If-Match": previous.headers().etag }, data: newManuscript() })).ok()).toBe(true);
    await page.goto("/");
    await page.getByRole("menuitem", { name: "File", exact: true }).click();
    await page.getByRole("menuitem", { name: "Journal profiles" }).click();
    const dialog = page.getByRole("dialog", { name: "Journal profiles" });
    await dialog.getByLabel("New profile name").fill("Clinical journal");
    await dialog.getByRole("button", { name: "Create profile" }).click();
    await dialog.getByLabel("Export citation style").selectOption("vancouver");
    const invalid = await request.post("/api/profiles/file?field=cslFile&name=invalid.csl", { data: "not a CSL style" });
    expect(invalid.status()).toBe(422);
    const uploaded = await request.post("/api/profiles/file?field=cslFile&name=numeric.csl", {
      data: await readFile("fixtures/export/numeric.csl"),
    });
    expect(uploaded.status(), await uploaded.text()).toBe(201);
    const cslPath = (await uploaded.json()).path as string;
    await dialog.getByLabel("CSL style").setInputFiles("fixtures/export/numeric.csl");
    await expect(dialog.getByText(/Selected: profile-assets\/.*\.csl/u)).toBeVisible();
    await dialog.getByRole("button", { name: "Save profiles" }).click();
    await page.getByRole("menuitem", { name: "File", exact: true }).click();
    await page.getByRole("menuitem", { name: "Journal profiles" }).click();
    await expect(dialog.getByLabel("Export profile")).toHaveValue(/.+/u);
    await expect(dialog.getByLabel("Export citation style")).toHaveValue("vancouver");
    await expect(dialog.getByLabel("Export profile").locator("option:checked")).toHaveText("Clinical journal");
    await dialog.getByRole("button", { name: "Cancel" }).click();

    const current = await request.get("/api/manuscript");
    const saved = await request.post("/api/versions?name=Clinical%20profile", { headers: { "If-Match": current.headers().etag } });
    expect(saved.ok(), await saved.text()).toBe(true);
    const id = (await saved.json()).id;
    const before = await request.get("/api/profiles");
    const set = await before.json();
    const changed = await request.put("/api/profiles", { headers: { "If-Match": before.headers().etag },
      data: { ...set, selected: "default" } });
    expect(changed.ok(), await changed.text()).toBe(true);
    const restore = await request.post(`/api/versions?restore=${id}`, { headers: { "If-Match": current.headers().etag } });
    expect(restore.ok(), await restore.text()).toBe(true);
    const after = await (await request.get("/api/profiles")).json();
    expect(after.selected).toBe(set.selected);
    expect(after.profiles.find((entry: { id: string }) => entry.id === set.selected).settings.citationStyle).toBe("vancouver");
    expect(after.profiles.find((entry: { id: string }) => entry.id === set.selected).settings.cslFile).toMatch(/^profile\//u);
    expect((await readFile(`.scidoc/test-workspace/${cslPath}`)).length).toBeGreaterThan(0);
  } finally {
    await rm(path, { force: true });
  }
});
