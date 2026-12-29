import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { unzipSync } from "fflate";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { _electron } from "playwright";

const profile = await mkdtemp(join(tmpdir(), "SciDoc édit-"));
const executablePath = process.env.SCIDOC_EXECUTABLE;
const args = [...(executablePath ? [] : ["."]), `--user-data-dir=${profile}`];
const env = { ...process.env, SCIDOC_AI_SECRET_STORE: "memory", SCIDOC_OFFLINE_TEST: "1" };
const launch = () => _electron.launch({ executablePath, args, env, timeout: 45000 });
let desktop = await launch();
try {
  if (executablePath) {
    const resources = await desktop.evaluate(() => process.resourcesPath);
    assert.match(await readFile(join(resources, "LICENSE.txt"), "utf8"), /MIT License/u);
    const notices = await readFile(join(resources, "third-party.txt"), "utf8");
    for (const name of ["SciDoc-third-party-sources.zip", "GUST Font License", "standardwebhooks", "GPLv2"]) {
      assert(notices.includes(name), name);
    }
    for (const [installed, source] of [["tex-files.txt", "resources/tex-files.txt"],
      ["citeproc-source/citeproc_commonjs.js", "node_modules/citeproc/citeproc_commonjs.js"]]) {
      assert.deepEqual(await readFile(join(resources, installed)), await readFile(source));
    }
  }
  const page = await desktop.firstWindow({ timeout: 20000 });
  page.on("pageerror", console.error);
  page.on("console", message => { if (message.type() === "error") console.error(message.text()); });
  await page.locator(".tiptap").first().waitFor({ timeout: 15000 });
  // The first launch on a cold machine shows its window seconds after the page is ready, and keys typed before then are lost.
  await expect.poll(async () => (await desktop.browserWindow(page)).evaluate((win) => win.isVisible()), { timeout: 30000 }).toBe(true);
  assert.equal(await page.evaluate(() => typeof window.require), "undefined");
  assert.equal((await fetch(new URL("/api/manuscript", page.url()))).status, 403);
  await page.evaluate(() => window.sciDoc.preferences.setItem("scidoc-comment-author", "Ada"));
  assert.equal(await page.evaluate(() => window.sciDoc.preferences.getItem("scidoc-comment-author")), "Ada");
  const title = page.getByRole("textbox", { name: "Title", exact: true });
  await title.fill("Calibration paper");
  await page.keyboard.press("ControlOrMeta+s");
  await expect(page.locator(".draft-status")).toHaveText("All changes saved", { timeout: 15000 });
  const version = await page.evaluate(async () => {
    const manuscript = await fetch("/api/manuscript");
    const result = await fetch("/api/versions?name=Checkpoint", { method: "POST", headers: { "If-Match": manuscript.headers.get("etag") } });
    if (!result.ok) throw new Error(await result.text());
    return (await result.json()).id;
  });
  const path = join(profile, "Test manuscript.scidoc");
  await desktop.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ filePath, canceled: false });
    dialog.showOpenDialog = async () => ({ filePaths: [filePath], canceled: false });
  }, path);
  await page.keyboard.press("ControlOrMeta+Shift+s");
  // Not waitForFunction, which takes an async check's promise as true. The app links the file once it is written.
  await expect.poll(() => page.evaluate(() => window.sciDoc.linkedName()), { timeout: 15000 }).toBe("Test manuscript.scidoc");
  await expect(page.locator(".draft-status")).toHaveText("All changes saved", { timeout: 15000 });
  assert(unzipSync(await readFile(path))["history/versions.bundle"]);
  const reopened = page.waitForEvent("load", { timeout: 10000 });
  await page.keyboard.press("ControlOrMeta+o");
  await reopened.catch(async error => { console.error((await page.locator("body").textContent()).slice(0, 600)); throw error; });
  await page.locator(".tiptap").first().waitFor();
  assert.equal(await page.evaluate(() => window.sciDoc.linkedName()), "Test manuscript.scidoc");
  assert.equal(await title.inputValue(), "Calibration paper");
  assert.equal(await page.evaluate(async () => (await (await fetch("/api/versions")).json()).versions[0].id), version);
  if (executablePath) {
    for (const format of ["docx", "latex", "pdf"]) {
      const prefix = await page.evaluate(async kind => {
        const response = await fetch(`/api/export?format=${kind}`, { method: "POST" });
        if (!response.ok) throw new Error(await response.text());
        return new TextDecoder().decode((await response.arrayBuffer()).slice(0, kind === "pdf" ? 5 : 2));
      }, format);
      assert.equal(prefix, format === "pdf" ? "%PDF-" : "PK");
      console.log("Exported", format);
    }
  }
  const next = desktop.waitForEvent("window", { timeout: 15000 });
  await page.evaluate(() => { window.open("?live=1", "_blank", "noopener"); });
  const live = await next;
  await live.locator(".tiptap").first().waitFor({ timeout: 15000 });
  const second = desktop.waitForEvent("window", { timeout: 15000 });
  await page.evaluate(() => { window.open("?live=1", "_blank", "noopener"); });
  const other = await second;
  await live.getByText(/2 editors/u).first().waitFor({ timeout: 15000 });
  await other.getByText(/2 editors/u).first().waitFor({ timeout: 20000 });
  await (await desktop.browserWindow(live)).evaluate(win => win.focus());
  const abstract = live.getByRole("textbox", { name: "Abstract", exact: true });
  await abstract.click();
  await live.keyboard.type("Two editors");
  await expect(abstract).toHaveValue("Two editors");
  await (await desktop.browserWindow(other)).evaluate(win => win.focus());
  await expect(other.getByRole("textbox", { name: "Abstract", exact: true })).toHaveValue("Two editors", { timeout: 20000 });
  await (await desktop.browserWindow(live)).evaluate(win => win.focus());
  await live.getByRole("button", { name: "Save manuscript", exact: true }).click();
  await expect(live.locator(".draft-status")).toHaveText("All changes saved", { timeout: 25000 });
  await desktop.close();
  desktop = await launch();
  const restarted = await desktop.firstWindow({ timeout: 30000 });
  await restarted.locator(".tiptap").first().waitFor();
  assert.equal(await restarted.evaluate(() => window.sciDoc.preferences.getItem("scidoc-comment-author")), "Ada");
  assert.equal(await restarted.evaluate(() => window.sciDoc.linkedName()), "Test manuscript.scidoc");
  assert.equal(await restarted.getByRole("textbox", { name: "Abstract", exact: true }).inputValue(), "Two editors");
  console.log("Restarted with the saved manuscript, native file link and preferences");
} finally {
  await desktop.close().catch(() => {});
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
