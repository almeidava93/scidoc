import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron } from "playwright";

const profile = await mkdtemp(join(tmpdir(), "SciDoc édit-"));
const executablePath = process.env.SCIDOC_EXECUTABLE;
const args = [...(executablePath ? [] : ["."]), `--user-data-dir=${profile}`];
const env = { ...process.env, SCIDOC_AI_SECRET_STORE: "memory" };
const desktop = await _electron.launch({ executablePath, args, env, timeout: 30000 });
try {
  const page = await desktop.firstWindow({ timeout: 20000 });
  page.on("pageerror", console.error);
  page.on("console", message => { if (message.type() === "error") console.error(message.text()); });
  await page.locator(".tiptap").first().waitFor({ timeout: 15000 });
  assert.equal(await page.evaluate(() => typeof window.require), "undefined");
  assert.equal((await fetch(new URL("/api/manuscript", page.url()))).status, 403);
  await page.evaluate(() => window.sciDoc.preferences.setItem("scidoc-comment-author", "Ada"));
  assert.equal(await page.evaluate(() => window.sciDoc.preferences.getItem("scidoc-comment-author")), "Ada");
  const path = join(profile, "Test manuscript.scidoc");
  await desktop.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ filePath, canceled: false });
    dialog.showOpenDialog = async () => ({ filePaths: [filePath], canceled: false });
  }, path);
  await page.keyboard.press("ControlOrMeta+Shift+s");
  await page.waitForFunction(async () => (await window.sciDoc.linkedName()) === "Test manuscript.scidoc", null, { timeout: 10000 });
  await page.getByText("Saved to Test manuscript.scidoc.").waitFor({ timeout: 10000 });
  const reopened = page.waitForEvent("load", { timeout: 10000 });
  await page.keyboard.press("ControlOrMeta+o");
  await reopened.catch(async error => { console.error((await page.locator("body").textContent()).slice(0, 600)); throw error; });
  await page.locator(".tiptap").first().waitFor();
  assert.equal(await page.evaluate(() => window.sciDoc.linkedName()), "Test manuscript.scidoc");
  const next = desktop.waitForEvent("window", { timeout: 10000 });
  await page.evaluate(() => { window.open("?live=1", "_blank", "noopener"); });
  const live = await next;
  await live.locator(".tiptap").first().waitFor({ timeout: 15000 });
  console.log("Editor and live window ready");
} finally {
  await desktop.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
