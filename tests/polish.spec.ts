import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { newManuscript } from "../shared/manuscript.ts";
import { openMenu } from "./shell.ts";

function manuscriptWith(paragraphs: string[], title = "Polished paper") {
  const snapshot = newManuscript();
  snapshot.metadata.title = title;
  snapshot.document = { type: "doc", content: paragraphs.map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })) };
  return snapshot;
}

async function menu(page: Page, name: string, item: string) {
  await (await openMenu(page, name)).getByRole("menuitem", { name: item, exact: true }).click();
}

test.describe("on the shared test workspace", () => {
  test.beforeEach(async ({ request }) => {
    const response = await request.get("/api/manuscript");
    const reset = await request.put("/api/manuscript", { headers: { "If-Match": response.headers().etag },
      data: manuscriptWith(["First paragraph.", "Second paragraph.", "Third paragraph."]) });
    expect(reset.ok()).toBe(true);
  });

  test("keeps the cursor in the manuscript details while an automatic save runs", async ({ page }) => {
    await page.route("**/api/manuscript", async (route) => {
      if (route.request().method() === "PUT") await new Promise((done) => setTimeout(done, 700));
      await route.continue();
    });
    await page.goto("/");
    for (const [name, before] of [["Title", "Polished paper"], ["Abstract", ""]]) {
      const field = page.getByRole("textbox", { name, exact: true });
      await expect(field).toHaveValue(before);
      await field.press("End");
      const saving = page.waitForRequest((request) => request.method() === "PUT" && request.url().endsWith("/api/manuscript"));
      await page.keyboard.type(" first");
      await saving;
      await expect(page.locator(".draft-status")).toHaveText("Saving…");
      await page.keyboard.type(" second");
      await expect(field).toBeFocused();
      await expect(field).toHaveValue(`${before} first second`);
      // What was typed during the save is saved next.
      await expect(page.locator(".draft-status")).toHaveText("All changes saved", { timeout: 10_000 });
      await expect.poll(async () => JSON.stringify((await (await page.request.get("/api/manuscript")).json()).metadata)).toContain(" first second");
    }
  });

  test("switches between light, dark, and system themes and remembers the choice", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/");
    await expect(page.getByRole("textbox", { name: "Manuscript" })).toContainText("First paragraph.");
    const root = page.locator("html");
    const surface = () => page.evaluate(() => getComputedStyle(document.querySelector(".page") as Element).backgroundColor);
    expect(await surface()).toBe("rgb(255, 255, 255)");
    await openMenu(page, "View");
    await page.getByRole("menuitemcheckbox", { name: "Dark theme" }).click();
    await expect(root).toHaveAttribute("data-theme", "dark");
    expect(await surface()).not.toBe("rgb(255, 255, 255)");
    await page.reload();
    await expect(root).toHaveAttribute("data-theme", "dark");
    await expect(page.getByRole("textbox", { name: "Manuscript" })).toContainText("First paragraph.");

    await openMenu(page, "View");
    await page.getByRole("menuitemcheckbox", { name: "System theme" }).click();
    await expect(root).not.toHaveAttribute("data-theme");
    expect(await surface()).toBe("rgb(255, 255, 255)");
    // "System" follows the operating system's setting.
    await page.emulateMedia({ colorScheme: "dark" });
    expect(await surface()).not.toBe("rgb(255, 255, 255)");
  });

  test("hides the chrome in focus mode", async ({ page }) => {
    await page.goto("/");
    const toolbar = page.getByRole("group", { name: "Manuscript formatting" });
    await expect(toolbar).toBeVisible();
    await page.getByRole("textbox", { name: "Manuscript" }).click();
    await page.keyboard.press("ControlOrMeta+Shift+F");
    await expect(toolbar).toBeHidden();
    await expect(page.getByRole("button", { name: "Main menu" })).toBeHidden();
    await expect(page.getByRole("complementary", { name: "Workspace navigation" })).toBeHidden();
    await expect(page.getByText("All changes saved", { exact: true })).toBeVisible();
    await page.keyboard.type(" Still editing.");
    await expect(page.getByRole("textbox", { name: "Manuscript" })).toContainText("Still editing.");
    await page.getByRole("button", { name: "Exit focus mode" }).click();
    await expect(toolbar).toBeVisible();
  });

  test("runs menu commands from the command palette", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("textbox", { name: "Manuscript" }).click();
    await page.keyboard.press("ControlOrMeta+Shift+P");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    const search = palette.getByRole("combobox", { name: "Search commands" });
    await expect(search).toBeFocused();
    await search.fill("pageless");
    await expect(palette.getByRole("option")).toHaveText([/Pageless\s*View/u]);
    await search.press("Enter");
    await expect(palette).toBeHidden();
    await expect(page.locator(".app-shell")).toHaveClass(/pageless/u);

    // Words match in any order across the command and its menu, and disabled commands cannot run.
    await page.keyboard.press("ControlOrMeta+Shift+P");
    await search.fill("word export");
    await expect(palette.getByRole("option", { name: /Word \(DOCX\)/u })).toBeVisible();
    await search.fill("zzzz");
    await expect(palette.getByText("No matching commands")).toBeVisible();
    await search.fill("page layout");
    await search.press("ArrowDown");
    await search.press("ArrowUp");
    await search.press("Enter");
    await expect(page.locator(".app-shell")).not.toHaveClass(/pageless/u);
  });

  test("offers clipboard, comment, and table actions on right-click", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto("/");
    const editor = page.getByRole("textbox", { name: "Manuscript" });
    const second = editor.locator("p").nth(1);
    await second.click({ clickCount: 3 });
    await second.click({ button: "right" });
    const contextMenu = page.getByRole("menu", { name: "Editing actions" });
    await expect(contextMenu.getByRole("menuitem", { name: "Comment" })).toBeEnabled();
    await contextMenu.getByRole("menuitem", { name: "Cut" }).click();
    await expect(contextMenu).toBeHidden();
    await expect(editor).not.toContainText("Second paragraph.");

    await editor.locator("p").first().click();
    await page.keyboard.press("End");
    await editor.locator("p").first().click({ button: "right" });
    await expect(contextMenu.getByRole("menuitem", { name: "Copy" })).toHaveAttribute("aria-disabled", "true");
    await contextMenu.getByRole("menuitem", { name: "Paste" }).click();
    await expect(editor.locator("p").first()).toContainText("Second paragraph.");

    // Escape closes the menu; Shift+right-click leaves the browser's own menu (spelling) alone.
    await editor.locator("p").first().click({ button: "right" });
    await page.keyboard.press("Escape");
    await expect(contextMenu).toBeHidden();
    await editor.locator("p").first().click({ button: "right", modifiers: ["Shift"] });
    await expect(contextMenu).toBeHidden();

    await page.getByRole("button", { name: "Table", exact: true }).click();
    const rows = editor.locator("table tr");
    await expect(rows).toHaveCount(2);
    await editor.locator("table td, table th").first().click({ button: "right" });
    await contextMenu.getByRole("menuitem", { name: "Insert row below" }).click();
    await expect(rows).toHaveCount(3);
    await editor.locator("table td, table th").first().click({ button: "right" });
    await contextMenu.getByRole("menuitem", { name: "Delete table" }).click();
    await expect(editor.locator("table")).toHaveCount(0);
  });

  test("moves a block by dragging its handle", async ({ page, request }) => {
    await page.goto("/");
    const editor = page.getByRole("textbox", { name: "Manuscript" });
    await editor.locator("p").nth(2).hover();
    const handle = page.getByRole("button", { name: "Drag to move this block, or click to select it" });
    await expect(handle).toBeVisible();
    await handle.dragTo(editor.locator("p").first(), { targetPosition: { x: 4, y: 2 } });
    await expect(editor.locator("p")).toHaveText(["Third paragraph.", "First paragraph.", "Second paragraph."]);
    await expect(page.getByText("All changes saved", { exact: true })).toBeVisible();
    const saved = await (await request.get("/api/manuscript")).json();
    expect(saved.document.content.map((block: { content: { text: string }[] }) => block.content[0].text))
      .toEqual(["Third paragraph.", "First paragraph.", "Second paragraph."]);
  });
});

test("creates a new manuscript and reopens an earlier one from Open recent", async ({ page, playwright }) => {
  test.setTimeout(60_000);
  const reservation = createServer().listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const { port } = reservation.address() as AddressInfo;
  reservation.close();
  await once(reservation, "close");
  const address = `http://127.0.0.1:${port}`;
  const root = await mkdtemp(join(tmpdir(), "scidoc-recent-test-"));
  const api = await playwright.request.newContext({ baseURL: address });
  let server: ChildProcess | undefined;
  try {
    server = spawn(process.execPath, ["--import", "tsx", "server/dev.ts"], {
      env: { ...process.env, SCIDOC_PORT: String(port), SCIDOC_WORKSPACE: join(root, "workspace") },
      stdio: "ignore", windowsHide: true,
    });
    await expect.poll(async () => {
      try { return (await api.get("/api/workspace", { timeout: 1000 })).status(); } catch { return 0; }
    }, { timeout: 15_000 }).toBe(200);
    const current = await api.get("/api/manuscript");
    await api.put("/api/manuscript", { headers: { "If-Match": current.headers().etag }, data: manuscriptWith(["The first study."], "First study") });

    await page.goto(address);
    const editor = page.getByRole("textbox", { name: "Manuscript" });
    await expect(editor).toHaveText("The first study.");
    await menu(page, "File", "New manuscript");
    await expect(page.getByRole("textbox", { name: "Title", exact: true })).toHaveValue("");
    await expect(editor).toHaveText("");
    await page.getByRole("textbox", { name: "Title", exact: true }).fill("Second study");
    await editor.click();
    await page.keyboard.type("A new beginning.");
    await expect(page.getByText("All changes saved", { exact: true })).toBeVisible();

    await menu(page, "File", "Open recent…");
    const recent = page.getByRole("dialog", { name: "Open recent" });
    await expect(recent.getByRole("button")).toHaveText([/Close/u, /Second study\s*Open now/u, /First study\s*Saved/u]);
    await expect(recent.getByRole("button", { name: "Second study (open now)" })).toBeDisabled();
    await recent.getByRole("button", { name: "First study" }).click();
    await expect(editor).toHaveText("The first study.");
    await expect(page.getByRole("textbox", { name: "Title", exact: true })).toHaveValue("First study");

    // The server refuses projects that are not in the list.
    expect((await api.post("/api/project?switch=..%2Fescape")).status()).toBe(400);
    expect((await api.post(`/api/project?switch=${"0".repeat(8)}-0000-0000-0000-${"0".repeat(12)}`)).status()).toBe(404);
  } finally {
    await api.dispose();
    if (server && server.exitCode === null) {
      const exited = once(server, "exit");
      server.kill();
      await exited;
    }
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
  }
});
