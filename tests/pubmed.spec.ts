import { expect, test } from "@playwright/test";
import { createPubMedSearch } from "../server/pubmed.ts";

const summary = {
  result: {
    "30692601": {
      title: "Study of CuO Nanowire Growth on Different Copper Surfaces.",
      authors: [{ name: "Fritz-Popovski G", authtype: "Author" }],
      pubdate: "2019 Jan 28",
      fulljournalname: "Scientific reports",
      articleids: [{ idtype: "doi", value: "10.1038/s41598-018-37172-8" }],
    },
  },
};

test("PubMed accepts bare PMIDs and current and legacy article links", async () => {
  for (const query of [
    "30692601", "PMID: 30692601", "https://pubmed.ncbi.nlm.nih.gov/30692601/?from=test",
    "pubmed.ncbi.nlm.nih.gov/30692601", "https://www.ncbi.nlm.nih.gov/pubmed/30692601",
  ]) {
    const urls: URL[] = [];
    const search = createPubMedSearch(async (input) => {
      urls.push(new URL(input.toString()));
      return Response.json(summary);
    });
    expect(await search(query)).toMatchObject([{
      id: "pmid:30692601", PMID: "30692601", URL: "https://pubmed.ncbi.nlm.nih.gov/30692601/",
      author: [{ family: "Fritz-Popovski", given: "G." }], issued: { "date-parts": [[2019, 1, 28]] },
    }]);
    expect(urls).toHaveLength(1);
    expect(urls[0].pathname).toBe("/entrez/eutils/esummary.fcgi");
    expect(urls[0].searchParams.get("id")).toBe("30692601");
  }
});

test("PubMed keyword search fetches metadata only for matching results", async () => {
  const urls: URL[] = [];
  const search = createPubMedSearch(async (input) => {
    const url = new URL(input.toString());
    urls.push(url);
    return Response.json(url.pathname.endsWith("esearch.fcgi")
      ? { esearchresult: { idlist: ["30692601"] } } : summary);
  });
  expect(await search("CuO nanowire")).toHaveLength(1);
  expect(urls.map((url) => url.searchParams.get("db"))).toEqual(["pubmed", "pubmed"]);
  expect(urls[0].searchParams.get("term")).toBe("CuO nanowire");
  expect(urls[1].searchParams.get("id")).toBe("30692601");
  await expect(search("https://example.com/30692601")).rejects.toThrow("Paste a PubMed article link");
  expect(urls).toHaveLength(2);
});
