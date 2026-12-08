import { expect, test } from "@playwright/test";
import { newManuscript } from "../shared/manuscript.ts";
import { extractReportLanding, lookupIrisReport } from "../server/report.ts";

const direct = "https://iris.who.int/server/api/core/bitstreams/c0b312f6-4877-4d2a-aa66-769e84625226/content";
const landing = "https://www.who.int/europe/publications/i/item/WHO-EURO-2022-6810-46576-67595";
const report = {
  type: "report", title: "Equity within digital health technology within the WHO European Region: a scoping review",
  author: "", publisher: "WHO Regional Office for Europe", place: "Copenhagen", issued: "2022",
  number: "WHO/EURO:2022-6810-46576-67595", url: "https://iris.who.int/handle/10665/365326",
  sourceUrl: direct, license: "CC BY-NC-SA 3.0 IGO", licenseURL: "https://creativecommons.org/licenses/by-nc-sa/3.0/igo",
};

test("resolves WHO repository PDF metadata without turning its license into citation text", async () => {
  const id = "c0b312f6-4877-4d2a-aa66-769e84625226";
  const fetcher = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith(`/bitstreams/${id}`)) return Response.json({ _links: { bundle: { href: `${url}/bundle` } } });
    if (url.endsWith(`/bitstreams/${id}/bundle`)) return Response.json({ _links: { item: { href: "https://iris.who.int/server/api/core/bundles/3e8769c1-907c-41d1-bb9a-5d83196f078b/item" } } });
    return Response.json({ handle: "10665/365326", metadata: {
      "dc.title": [{ value: report.title }], "dc.date.issued": [{ value: "2022-12-14" }],
      "dc.publisher": [{ value: "World Health Organization. Regional Office for Europe" }],
      "dc.contributor.author": [{ value: "World Health Organization. Regional Office for Europe" }],
      "dc.coverage.spatial": [{ value: "Copenhagen" }], "dc.identifier.govdoc": [{ value: report.number }],
      "dc.identifier.uri": [{ value: report.url }], "dc.rights": [{ value: report.license }],
      "dc.rights.uri": [{ value: report.licenseURL }],
    } });
  }) as typeof fetch;
  expect(await lookupIrisReport(id, direct, undefined, fetcher)).toEqual(report);
  const html = Buffer.from(`<html><meta property="og:title" content="${report.title}"><a href=${direct}>Download</a></html>`);
  expect(extractReportLanding(html, new URL(landing)).pdfId).toBe(id);
});

test("adds an editable title-first report from a direct PDF URL", async ({ page, request }) => {
  const current = await request.get("/api/manuscript");
  expect((await request.put("/api/manuscript", { headers: { "If-Match": current.headers().etag }, data: newManuscript() })).ok()).toBe(true);
  await page.route("**/api/references/report?*", (route) => route.fulfill({ json: report }));
  await page.goto("/");
  await page.getByRole("button", { name: "References" }).click();
  const dialog = page.getByRole("dialog", { name: "Reference library" });
  await dialog.getByLabel("Source").selectOption("report");
  await dialog.getByLabel("Report or PDF URL").fill(direct);
  await dialog.getByRole("button", { name: "Retrieve details" }).click();
  await expect(dialog.getByLabel("Report title")).toHaveValue(report.title);
  await expect(dialog.getByLabel("Institution or publisher")).toHaveValue(report.publisher);
  await expect(dialog.getByLabel("Report number")).toHaveValue(report.number);
  await expect(dialog.getByLabel("License or rights")).toHaveValue(report.license);
  await expect(dialog.getByLabel("Author or organization (optional; leave blank for title-first citation)")).toBeEmpty();
  await dialog.getByRole("button", { name: "Add report to library" }).click();
  await expect(dialog.getByText(report.title, { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("No unsaved changes")).toBeVisible();
  const snapshot = await (await request.get("/api/manuscript")).json();
  expect(snapshot.references).toHaveLength(1);
  expect(snapshot.references[0]).toMatchObject({ type: "report", title: report.title, publisher: report.publisher,
    "publisher-place": report.place, number: report.number, URL: report.url, license: report.license, sourceURL: direct });
  expect(snapshot.references[0].author).toBeUndefined();
});
