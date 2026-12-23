import { readFile, rm, writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { newManuscript } from "../shared/manuscript.ts";
import { openMenu } from "./shell.ts";

test("creates, selects, and restores a named style", async ({ page, request }) => {
  const path = ".scidoc/test-workspace/profiles.json";
  await rm(path, { force: true });
  try {
    const previous = await request.get("/api/manuscript");
    expect((await request.put("/api/manuscript", { headers: { "If-Match": previous.headers().etag }, data: newManuscript() })).ok()).toBe(true);
    await page.goto("/");
    await openMenu(page, "File");
    await page.getByRole("menuitem", { name: "Styles" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "New style" }).click();
    await dialog.getByLabel("Name", { exact: true }).fill("Clinical journal");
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
    await dialog.getByRole("button", { name: "Create style" }).click();
    await expect(dialog.getByRole("radio", { name: "Clinical journal" })).toBeChecked();
    await dialog.getByRole("button", { name: "Edit Clinical journal" }).click();
    await expect(dialog.getByLabel("Export citation style")).toHaveValue("vancouver");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await dialog.getByRole("button", { name: "Close" }).click();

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

test.describe("styles panel", () => {
  const path = ".scidoc/test-workspace/profiles.json";
  const legacy = ".scidoc/test-workspace/export-profile.json";
  const clear = () => Promise.all([rm(path, { force: true }), rm(legacy, { force: true })]);
  test.beforeEach(clear);
  test.afterEach(clear);

  test("keeps creating, editing, renaming, and deleting apart", async ({ page, request }) => {
    const names = async () => (await (await request.get("/api/profiles")).json()).profiles.map((profile: { name: string }) => profile.name);
    await page.goto("/");
    await openMenu(page, "File");
    await page.getByRole("menuitem", { name: "Styles" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Styles" })).toBeVisible();
    // The default can be used, but not edited or deleted.
    await expect(dialog.getByRole("radio", { name: "SciDoc default" })).toBeChecked();
    await expect(dialog.getByRole("button", { name: /^(?:Edit|Delete) /u })).toHaveCount(0);

    // Cancel and Escape leave nothing behind.
    await dialog.getByRole("button", { name: "New style" }).click();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await dialog.getByRole("button", { name: "New style" }).click();
    await page.keyboard.press("Escape");
    await expect(dialog.getByRole("radio")).toHaveCount(1);

    await dialog.getByRole("button", { name: "New style" }).click();
    const name = dialog.getByLabel("Name", { exact: true });
    const create = dialog.getByRole("button", { name: "Create style" });
    await name.fill("scidoc default");
    await expect(dialog.getByText("Another style has this name.")).toBeVisible();
    await expect(create).toBeDisabled();
    await name.fill(" ");
    await expect(create).toBeDisabled();
    await name.fill("Thesis");
    await create.click();
    await expect(dialog.getByRole("status")).toHaveText("Created “Thesis”. The manuscript now uses it.");
    expect(await names()).toEqual(["SciDoc default", "Thesis"]);

    // Editing says which style it is about, and doesn't switch to it.
    await dialog.getByRole("radio", { name: "SciDoc default" }).click();
    await expect(dialog.getByRole("status")).toHaveText("Now using “SciDoc default”.");
    await dialog.getByRole("button", { name: "Edit Thesis" }).click();
    await expect(dialog.getByRole("heading", { name: "Edit “Thesis”" })).toBeVisible();
    await name.fill("PhD thesis");
    await expect(dialog.getByRole("heading", { name: "Edit “Thesis”" })).toBeVisible();
    await dialog.getByRole("button", { name: "Save changes" }).click();
    await expect(dialog.getByRole("radio", { name: "SciDoc default" })).toBeChecked();
    expect(await names()).toEqual(["SciDoc default", "PhD thesis"]);

    // Deleting asks first. The style in use gives way to the default.
    await dialog.getByRole("radio", { name: "PhD thesis" }).click();
    await expect(dialog.getByRole("status")).toHaveText("Now using “PhD thesis”.");
    await dialog.getByRole("button", { name: "Delete PhD thesis" }).click();
    await expect(dialog.getByText("Delete “PhD thesis”? This can’t be undone. The manuscript will use SciDoc default.")).toBeVisible();
    await dialog.getByRole("button", { name: "Keep it" }).click();
    expect(await names()).toHaveLength(2);
    await dialog.getByRole("button", { name: "Delete PhD thesis" }).click();
    await dialog.getByRole("button", { name: "Delete style" }).click();
    await expect(dialog.getByRole("radio", { name: "SciDoc default" })).toBeChecked();
    expect(await names()).toEqual(["SciDoc default"]);
  });

  test("protects the default style, and keeps one that was changed before", async ({ request }) => {
    const current = await request.get("/api/profiles");
    const put = (profiles: unknown[]) => request.put("/api/profiles", { headers: { "If-Match": current.headers().etag }, data: { selected: "default", profiles } });
    for (const changed of [{ settings: { citationStyle: "ieee" } }, { name: "Mine" }, { id: "other" }]) {
      expect((await put([{ id: "default", name: "SciDoc default", settings: {}, ...changed }])).status()).toBe(422);
    }
    await writeFile(path, JSON.stringify({ selected: "default", profiles: [
      { id: "default", name: "Default", settings: { citationStyle: "ieee" } }, { id: "my-style", name: "Other", settings: {} }] }));
    expect(await (await request.get("/api/profiles")).json()).toEqual({ selected: "my-style-2", profiles: [
      { id: "default", name: "SciDoc default", settings: {} }, { id: "my-style-2", name: "My style", settings: { citationStyle: "ieee" } },
      { id: "my-style", name: "Other", settings: {} }] });
    await rm(path);
    await writeFile(legacy, JSON.stringify({ citationStyle: "ieee" }));
    const set = await (await request.get("/api/profiles")).json();
    expect(set.selected).toBe("my-style");
    expect(set.profiles.map((profile: { name: string }) => profile.name)).toEqual(["SciDoc default", "My style"]);
  });
});
