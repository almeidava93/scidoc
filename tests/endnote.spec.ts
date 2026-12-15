import { expect, test } from "@playwright/test";
import { newManuscript } from "../shared/manuscript.ts";

test("imports EndNote XML with styled fields and filters duplicates", async ({ page, request }) => {
  const current = await request.get("/api/manuscript");
  await request.put("/api/manuscript", { headers: { "If-Match": current.headers().etag }, data: newManuscript() });
  await page.goto("/");
  await page.getByRole("button", { name: "References", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Reference library" });
  const xml = `<?xml version="1.0"?>
<xml><records>
<record><ref-type name="Journal Article">17</ref-type><contributors><authors>
<author><style>Chen, Mira</style></author><author>Silva, Rafael</author>
</authors></contributors><titles><title><style>Calibrating measurements</style></title>
<secondary-title>Example Journal</secondary-title></titles><dates><year>2024</year></dates>
<volume>8</volume><number>2</number><pages>12-20</pages>
<electronic-resource-num>doi:10.1000/example</electronic-resource-num></record>
<record><ref-type name="Web Page">12</ref-type><titles><title>Laboratory guide</title></titles>
<urls><related-urls><url>https://example.org/guide</url></related-urls></urls></record>
</records></xml>`;
  const input = dialog.getByLabel("Import bibliography");
  const file = { name: "endnote.xml", mimeType: "application/xml", buffer: Buffer.from(xml) };
  await input.setInputFiles(file);
  await expect(dialog.getByText("Imported 2 references.")).toBeVisible();
  await input.setInputFiles(file);
  await expect(dialog.getByText("Imported 0 references.")).toBeVisible();
  await expect(dialog.getByRole("checkbox")).toHaveCount(2);
  await dialog.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  // Save and autosave both persist asynchronously. Read back the completed import.
  await expect.poll(async () => (await (await request.get("/api/manuscript")).json()).references).toMatchObject([
    { type: "article-journal", title: "Calibrating measurements", "container-title": "Example Journal",
      author: [{ family: "Chen", given: "Mira" }, { family: "Silva", given: "Rafael" }],
      DOI: "10.1000/example", issued: { "date-parts": [[2024]] }, volume: "8", issue: "2", page: "12-20" },
    { type: "webpage", title: "Laboratory guide", URL: "https://example.org/guide" },
  ]);
  await page.getByRole("button", { name: "References", exact: true }).click();
  await dialog.getByLabel("Import bibliography").setInputFiles({
    name: "invalid.xml", mimeType: "application/xml", buffer: Buffer.from("<!DOCTYPE xml><xml/>"),
  });
  await expect(dialog.getByRole("alert")).toContainText("EndNote XML cannot contain");
});
