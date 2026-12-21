import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { newManuscript } from "../shared/manuscript.ts";

async function stop(server?: ChildProcess) {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  const exited = once(server, "exit");
  server.kill();
  await exited;
}

test("synchronizes two live drafts and recovers the collaborative document after a restart", async ({ browser, playwright }) => {
  test.setTimeout(65_000);
  const reservation = createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const { port } = reservation.address() as AddressInfo;
  reservation.close();
  await once(reservation, "close");
  const address = `http://127.0.0.1:${port}`;
  const workspace = await mkdtemp(join(tmpdir(), "scidoc-collaboration-test-"));
  const request = await playwright.request.newContext({ baseURL: address });
  let server: ChildProcess | undefined;
  let logs = "";
  async function start() {
    server = spawn(process.execPath, ["--import", "tsx", "server/dev.ts"], {
      env: { ...process.env, SCIDOC_PORT: String(port), SCIDOC_WORKSPACE: workspace },
      stdio: ["ignore", "pipe", "pipe"],
    });
    server.stdout?.on("data", (chunk) => { logs += String(chunk); });
    server.stderr?.on("data", (chunk) => { logs += String(chunk); });
    await expect.poll(async () => {
      try {
        return (await request.get("/api/workspace", { timeout: 1000 })).status();
      } catch {
        return 0;
      }
    }, { timeout: 12_000 }).toBe(200);
  }

  const first = await browser.newContext();
  const second = await browser.newContext();
  first.setDefaultTimeout(7000);
  second.setDefaultTimeout(7000);
  try {
    await start();
    const draft = newManuscript();
    draft.document.content = [
      { type: "heading", attrs: { id: "sec-methods", level: 1 }, content: [{ type: "text", text: "Methods" }] },
      { type: "paragraph", content: [{ type: "text", text: "First paragraph" }] },
      { type: "paragraph", content: [{ type: "text", text: "Second paragraph" }] },
      { type: "equation", attrs: { id: "eq-sum" }, content: [{ type: "text", text: "x+y" }] },
    ];
    const original = await request.get("/api/manuscript");
    const seeded = await request.put("/api/manuscript", { headers: { "If-Match": original.headers().etag }, data: draft });
    expect(seeded.ok()).toBe(true);

    const savedPage = await first.newPage();
    const right = await second.newPage();
    await savedPage.goto(address);
    const [left] = await Promise.all([
      savedPage.waitForEvent("popup"),
      savedPage.getByRole("link", { name: "Open live draft" }).click(),
    ]);
    await savedPage.close();
    await right.goto(`${address}/?live=1`);
    await expect(left.getByRole("status")).toContainText("2 editors");
    await expect(right.getByRole("status")).toContainText("2 editors");
    const leftBody = left.getByRole("textbox", { name: "Manuscript", exact: true });
    const rightBody = right.getByRole("textbox", { name: "Manuscript", exact: true });

    await Promise.all([leftBody.getByText("First paragraph").click(), rightBody.getByText("Second paragraph").click()]);
    await Promise.all([left.keyboard.press("End"), right.keyboard.press("End")]);
    await Promise.all([left.keyboard.insertText(" from Alice"), right.keyboard.insertText(" from Bob")]);
    for (const editor of [leftBody, rightBody]) {
      await expect(editor.getByText("First paragraph from Alice")).toBeVisible();
      await expect(editor.getByText("Second paragraph from Bob")).toBeVisible();
    }

    await Promise.all([
      left.getByRole("textbox", { name: "Title", exact: true }).fill("Calibration draft"),
      right.getByRole("textbox", { name: "Abstract", exact: true }).fill("Edited together."),
    ]);
    await expect(right.getByRole("heading", { name: "Calibration draft" })).toBeVisible();
    await expect(left.getByRole("textbox", { name: "Abstract", exact: true })).toHaveValue("Edited together.");
    // The citation style is set in the references drawer, and shown on the References button.
    await right.getByRole("button", { name: "References", exact: true }).click();
    await right.getByRole("dialog", { name: "Reference library" }).getByRole("tab", { name: /^Library/u }).click();
    await right.getByRole("dialog", { name: "Reference library" }).getByLabel("Citation style").selectOption("vancouver");
    await right.getByRole("dialog", { name: "Reference library" }).getByRole("button", { name: "Close" }).click();
    await expect(left.getByRole("button", { name: "References", exact: true })).toContainText("Vancouver");

    await left.getByRole("button", { name: "References", exact: true }).click();
    const library = left.getByRole("dialog", { name: "Reference library" });
    await library.getByRole("tab", { name: /^Library/u }).click();
    await expect(library.getByLabel("Citation style")).toHaveValue("vancouver");
    await library.getByRole("tab", { name: /Add references/u }).click();
    await library.getByLabel("Import bibliography").setInputFiles("fixtures/export/references.bib");
    await library.getByRole("checkbox", { name: /Sampling Strategies/ }).check();
    await library.getByRole("button", { name: "Insert citation" }).click();
    await expect(rightBody.locator("[data-citation]")).toHaveText("(1)");
    await expect(right.getByRole("region", { name: "Bibliography" })).toContainText("Sampling Strategies");
    await expect(left.getByRole("button", { name: "Save manuscript", exact: true })).toBeEnabled();

    await right.close();
    await expect(left.getByRole("status")).toContainText("1 editor");
    await stop(server);
    await expect(left.getByRole("status")).toContainText("Reconnecting");
    await left.close();
    await start();

    const reopened = await second.newPage();
    await reopened.goto(`${address}/?live=1`);
    await expect(reopened.getByRole("heading", { name: "Calibration draft" })).toBeVisible();
    const restored = reopened.getByRole("textbox", { name: "Manuscript", exact: true });
    await expect(restored).toContainText("First paragraph from Alice");
    await expect(restored).toContainText("Second paragraph from Bob");
    await expect(restored.getByRole("heading", { name: "1 Methods" })).toBeVisible();
    await expect(restored.locator("[data-equation]")).toHaveText("x+y");
    await expect(restored.locator("[data-citation]")).toHaveText("(1)");
    await expect(reopened.getByRole("region", { name: "Bibliography" })).toContainText("Sampling Strategies");

    await reopened.getByRole("button", { name: "Save manuscript", exact: true }).click();
    await expect(reopened.getByText("All changes saved")).toBeVisible();
    const savedResponse = await request.get("/api/manuscript");
    const saved = await savedResponse.json();
    expect(saved.metadata).toMatchObject({ title: "Calibration draft", abstract: "Edited together." });
    expect(saved.references).toHaveLength(2);
    const checkpoint = await request.post("/api/versions?name=Before%20restore", {
      headers: { "If-Match": savedResponse.headers().etag },
    });
    expect(checkpoint.ok()).toBe(true);
    const checkpointId = (await checkpoint.json()).id;

    const newer = await request.put("/api/manuscript", {
      headers: { "If-Match": savedResponse.headers().etag },
      data: { ...saved, metadata: { ...saved.metadata, title: "Saved separately" } },
    });
    expect(newer.ok()).toBe(true);
    await reopened.getByRole("textbox", { name: "Title", exact: true }).fill("Older live draft");
    await reopened.getByRole("button", { name: "Save manuscript", exact: true }).click();
    await expect(reopened.getByRole("alert")).toContainText("Another window saved a newer version.");
    expect((await (await request.get("/api/manuscript")).json()).metadata.title).toBe("Saved separately");
    const separate = await request.get("/api/manuscript");
    const restore = await request.post(`/api/versions?restore=${checkpointId}`, {
      headers: { "If-Match": separate.headers().etag },
    });
    expect(restore.ok(), await restore.text()).toBe(true);
    await reopened.getByRole("button", { name: "Save manuscript", exact: true }).click();
    await expect(reopened.getByRole("alert")).toContainText("replaced");
    const oldSave = await request.put("/api/manuscript", {
      headers: { "If-Match": savedResponse.headers().etag, "X-SciDoc-Draft-Generation": "0" }, data: saved,
    });
    expect(oldSave.status()).toBe(409);
    const afterRestore = await (await request.get("/api/manuscript")).json();
    expect(afterRestore.metadata.title).toBe("Calibration draft");
    const fresh = await second.newPage();
    await fresh.goto(`${address}/?live=1`);
    await expect(fresh.getByRole("heading", { name: "Calibration draft" })).toBeVisible();
  } catch (error) {
    await test.info().attach("live server log", { body: logs, contentType: "text/plain" });
    throw error;
  } finally {
    await stop(server);
    await Promise.allSettled([first.close(), second.close(), request.dispose()]);
    await rm(workspace, { recursive: true, force: true });
  }
});
