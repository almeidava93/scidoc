import { expect, test } from "@playwright/test";
import { createAbstractLookup, pubmedAbstract } from "../server/abstracts.ts";
import { createNcbi } from "../server/pubmed.ts";

const article = `<PubmedArticleSet><PubmedArticle><MedlineCitation><PMID Version="1">123</PMID><Article><ArticleTitle>T</ArticleTitle>
<ELocationID EIdType="doi">10.1000/ABC</ELocationID><Abstract><AbstractText Label="AIM &amp; SCOPE">To <i>test</i> x &lt; 5.</AbstractText>
<AbstractText Label="RESULTS">It   worked.</AbstractText></Abstract></Article></MedlineCitation>
<PubmedData><ReferenceList><Reference><ArticleIdList><ArticleId IdType="doi">10.1000/cited</ArticleId></ArticleIdList></Reference></ReferenceList></PubmedData>
</PubmedArticle></PubmedArticleSet>`;
const expected = "AIM & SCOPE: To test x < 5.\nRESULTS: It worked.";

function lookup(answer: (url: URL) => Response) {
  const urls: string[] = [];
  const fetcher = (async (input: string | URL) => {
    const url = new URL(input);
    urls.push(`${url.hostname}${url.pathname}`);
    return answer(url);
  }) as typeof fetch;
  return { urls, find: createAbstractLookup(fetcher, createNcbi(fetcher)) };
}

test("reads a structured abstract, of the article asked for only", () => {
  expect(pubmedAbstract(article, { pmid: "123" })).toBe(expected);
  expect(pubmedAbstract(article, { pmid: "123", doi: "10.1000/abc" })).toBe(expected);
  expect(pubmedAbstract(article, { pmid: "999" })).toBeNull();
  // A DOI among the papers it cites is not its own.
  expect(pubmedAbstract(article, { pmid: "123", doi: "10.1000/cited" })).toBeNull();
});

test("looks an abstract up in PubMed, then with the DOI registries", async () => {
  const pubmed = lookup(() => new Response(article));
  expect(await pubmed.find({ pmid: "123", doi: "10.1000/abc" })).toEqual({ abstract: expected, source: "PubMed" });
  expect(pubmed.urls).toHaveLength(1);

  const byDoi = lookup((url) => url.pathname.endsWith("esearch.fcgi") ? Response.json({ esearchresult: { idlist: ["123"] } }) : new Response(article));
  expect(await byDoi.find({ doi: "10.1000/abc" })).toEqual({ abstract: expected, source: "PubMed" });

  const none = Response.json({ esearchresult: { idlist: [] } });
  const crossref = lookup((url) => url.hostname === "api.crossref.org"
    ? Response.json({ message: { abstract: "<jats:title>Abstract</jats:title><jats:sec><jats:title>Aim</jats:title><jats:p>To see.</jats:p></jats:sec>" } }) : none.clone());
  expect(await crossref.find({ doi: "10.1000/abc" })).toEqual({ abstract: "Aim: To see.", source: "Crossref" });

  const datacite = lookup((url) => url.hostname === "api.datacite.org"
    ? Response.json({ data: { attributes: { descriptions: [{ description: "A preprint.", descriptionType: "Abstract" }] } } })
    : url.hostname === "api.crossref.org" ? new Response("", { status: 404 }) : none.clone());
  expect(await datacite.find({ doi: "10.48550/arxiv.1" })).toEqual({ abstract: "A preprint.", source: "DataCite" });
});

test("tells an abstract that doesn't exist from one that couldn't be looked up", async () => {
  const missing = lookup((url) => url.hostname.includes("ncbi") ? Response.json({ esearchresult: { idlist: [] } }) : new Response("", { status: 404 }));
  expect(await missing.find({ doi: "10.1000/abc" })).toBeNull();
  const down = lookup(() => new Response("", { status: 503 }));
  await expect(down.find({ doi: "10.1000/abc" })).rejects.toThrow("503");
});

test("refuses a request without a usable identifier", async ({ request }) => {
  expect((await request.get("/api/references/abstract?pmid=abc")).status()).toBe(400);
  expect((await request.post("/api/references/abstract?pmid=123")).status()).toBe(405);
});
