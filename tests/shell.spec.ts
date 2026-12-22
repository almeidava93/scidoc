import { rm } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { newManuscript } from "../shared/manuscript.ts";

const workspace = ".scidoc/test-workspace";
const paragraph = (text: string, marks?: object[]) => ({ type: "paragraph", content: [{ type: "text", text, ...(marks ? { marks } : {}) }] });
const heading = (text: string) => ({ type: "heading", attrs: { level: 1 }, content: [{ type: "text", text }] });
const cite = (text: string, referenceId: string) => ({ type: "paragraph", content: [
  { type: "text", text }, { type: "citation", attrs: { items: [{ referenceId }] } }] });
const threads = ["thread-one", "thread-two"];

test.beforeEach(async ({ request }) => {
  await rm(`${workspace}/comments.json`, { force: true });
  const snapshot = newManuscript();
  snapshot.metadata.title = "Shell paper";
  snapshot.references = [
    { id: "marlow", type: "article-journal", title: "Loading in lakes", author: [{ family: "Marlow", given: "A" }], issued: { "date-parts": [[2019]] } },
    { id: "osei", type: "article-journal", title: "Delayed recovery", author: [{ family: "Osei", given: "B" }], issued: { "date-parts": [[2021]] } },
  ] as typeof snapshot.references;
  const mark = (threadId: string) => [{ type: "comment", attrs: { threadId } }];
  snapshot.document = { type: "doc", content: [
    heading("Introduction"), cite("Loading persists ", "marlow"), paragraph("First remark.", mark(threads[0])), cite("Again ", "marlow"), cite("Recovery is slow ", "osei"),
    ...Array.from({ length: 14 }, (_, index) => paragraph(`Filler ${index}. `.repeat(30))),
    heading("Results"), paragraph("Second remark.", mark(threads[1])),
    ...Array.from({ length: 14 }, (_, index) => paragraph(`More ${index}. `.repeat(30))),
  ] } as typeof snapshot.document;
  const response = await request.get("/api/manuscript");
  const saved = await request.put("/api/manuscript", { headers: { "If-Match": response.headers().etag }, data: snapshot });
  expect(saved.ok(), await saved.text()).toBe(true);
  for (const threadId of threads) {
    expect((await request.post("/api/comments", { data: { action: "create", threadId, commentId: `${threadId}-c`, quote: "remark", author: "Mira Chen", body: `On ${threadId}.` } })).ok()).toBe(true);
  }
});
test.afterAll(async () => { await rm(`${workspace}/comments.json`, { force: true }); });

async function open(page: Page, width = 1440) {
  await page.setViewportSize({ width, height: 900 });
  await page.goto("/");
  await expect(page.getByRole("textbox", { name: "Manuscript" })).toContainText("First remark.");
}

test("the margin shows comments and each reference where it is first cited, and hides what is switched off", async ({ page }) => {
  await open(page);
  const margin = page.getByRole("complementary", { name: "Margin" });
  await expect(margin.getByRole("region", { name: /^Comment thread/u })).toHaveCount(2);
  // Cited twice, shown once.
  await expect(margin.getByRole("listitem").filter({ hasText: "Marlow, 2019" })).toHaveCount(1);
  await expect(margin.getByRole("listitem").filter({ hasText: "Osei, 2021" })).toHaveCount(1);
  await margin.getByRole("button", { name: "Margin: References 2" }).click();
  await expect(margin.getByRole("listitem")).toHaveCount(0);
  await page.reload();
  await expect(margin.getByRole("button", { name: "Margin: References 2" })).toHaveAttribute("aria-pressed", "false");
  await expect(margin.getByRole("listitem")).toHaveCount(0);
  await page.evaluate(() => localStorage.removeItem("scidoc-view"));
});

test("the margin gives way in a narrower window, and a side panel leaves the header clear", async ({ page }) => {
  await open(page);
  const filter = page.getByRole("button", { name: /^Margin: Comments/u });
  await expect(filter).toBeVisible();
  await page.setViewportSize({ width: 1100, height: 900 });
  await expect(filter).toBeHidden();
  await page.getByRole("button", { name: "Comments (2 open)" }).click();
  await expect(page.getByRole("dialog", { name: "Comments" }).getByRole("region", { name: /^Comment thread/u })).toHaveCount(2);
  await page.getByRole("button", { name: "Export" }).click();
  await expect(page.getByRole("menu", { name: "Export" }).getByRole("menuitem", { name: "PDF" })).toBeInViewport({ ratio: 1 });
  for (const width of [1440, 820, 375]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `at ${width}px`).toBe(true);
  }
});

test("the interface and the page are set in the fonts SciDoc ships", async ({ page }) => {
  await open(page);
  const loaded = () => page.evaluate(async () => {
    await document.fonts.ready;
    return [...new Set([...document.fonts].filter(({ status }) => status === "loaded").map(({ family }) => family.replaceAll('"', "")))];
  });
  await expect.poll(loaded).toEqual(expect.arrayContaining(["IBM Plex Sans Variable", "STIX Two Text Variable"]));
});

test("focus mode centres the page", async ({ page }) => {
  await open(page);
  await page.keyboard.press("ControlOrMeta+Shift+f");
  await expect(page.getByRole("button", { name: "Exit focus mode" })).toBeVisible();
  await expect.poll(() => page.locator(".page").evaluate((element) => {
    const [box, canvas] = [element.getBoundingClientRect(), element.closest(".canvas")?.getBoundingClientRect()];
    return canvas ? Math.abs(box.left + box.right - canvas.left - canvas.right) / 2 : Number.NaN;
  })).toBeLessThan(10);
});

test("the outline follows the page as it scrolls", async ({ page }) => {
  await open(page);
  const outline = page.getByRole("navigation", { name: "Manuscript outline" });
  await page.getByText("First remark.").click();
  await expect(outline.getByRole("link", { name: /Introduction/u })).toHaveAttribute("aria-current", "location");
  await page.getByRole("main", { name: "Manuscript editor" }).evaluate((element) => element.scrollTo({ top: element.scrollHeight }));
  await expect(outline.getByRole("link", { name: /Results/u })).toHaveAttribute("aria-current", "location");
  await expect(outline.getByRole("link", { name: /Introduction/u })).not.toHaveAttribute("aria-current", "location");
});

test("a commenter's name is asked for once, in every thread", async ({ page }) => {
  await open(page, 1100);
  await page.getByRole("button", { name: "Comments (2 open)" }).click();
  const panel = page.getByRole("dialog", { name: "Comments" });
  await expect(panel.getByLabel("Your name")).toHaveCount(2);
  const first = panel.getByRole("region", { name: /^Comment thread/u }).first();
  await first.getByLabel("Your name").fill("Rafael Silva");
  await first.getByRole("textbox", { name: "Reply" }).fill("Agreed.");
  await first.getByRole("button", { name: "Reply", exact: true }).click();
  await expect(first).toContainText("Rafael Silva");
  await expect(panel.getByLabel("Your name")).toHaveCount(0);
});

test("text and placeholders stay readable in both themes", async ({ page }) => {
  await open(page);
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    const low = await page.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
      const light = (name: string) => {
        if (!context) throw new Error("No canvas.");
        context.fillStyle = style.getPropertyValue(name).trim();
        context.fillRect(0, 0, 1, 1);
        const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].map((value) => value / 255)
          .map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const pairs = [["--text", "--surface"], ["--text-soft", "--canvas"], ["--muted", "--canvas"], ["--muted", "--tint"], ["--faint", "--surface"],
        ["--accent", "--surface"], ["--accent", "--accent-soft"], ["--accent-strong", "--accent-soft"], ["--on-accent", "--accent"], ["--ai", "--surface"],
        ["--ai", "--ai-soft"], ["--on-ai", "--ai"], ["--comment-text", "--comment"], ["--text", "--comment"], ["--text", "--comment-active"],
        ["--danger", "--surface"], ["--danger", "--danger-soft"]];
      return pairs.map(([text, back]) => {
        const [a, b] = [light(text), light(back)].sort((x, y) => y - x);
        return [`${text} on ${back}`, (a + 0.05) / (b + 0.05)] as const;
      }).filter(([, ratio]) => ratio < 4.5);
    });
    expect(low, colorScheme).toEqual([]);
  }
});
