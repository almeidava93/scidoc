import { expect, test } from "@playwright/test";
import { extractWebpageMetadata, isPublicWebAddress } from "../server/webpage.ts";

test("extracts webpage metadata from Open Graph, citation tags, and JSON-LD", () => {
  const html = Buffer.from(`
    <title>Fallback title</title>
    <meta property="og:title" content="A &amp; B">
    <meta name="citation_publication_date" content="2024/3">
    <script type="application/ld+json">invalid</script>
    <script type="application/ld+json">{"@graph":[
      {"@type":"WebSite","name":"Research Notes"},
      {"@type":"NewsArticle","author":[{"@id":"#author"},{"name":"Calibration Lab"}]},
      {"@id":"#author","@type":"Person","name":"Mira Chen"}
    ]}</script>
  `);
  expect(extractWebpageMetadata(html)).toEqual({
    title: "A & B", site: "Research Notes", author: "Mira Chen\nCalibration Lab", issued: "2024-03",
  });
});

test("rejects private and loopback addresses in webpage lookups", async ({ request }) => {
  for (const ip of ["127.0.0.1", "10.0.0.1", "::1", "::ffff:127.0.0.1", "169.254.169.254", "fd00::1"]) {
    expect(isPublicWebAddress(ip)).toBe(false);
  }
  expect(isPublicWebAddress("8.8.8.8")).toBe(true);
  const response = await request.get("/api/references/webpage", { params: { q: "http://127.0.0.1" } });
  expect(response.status()).toBe(400);
});
