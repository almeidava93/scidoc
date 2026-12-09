import { expect, test } from "@playwright/test";
import { lookupDoi, parseDoi } from "../server/doi.ts";

test("normalizes DOI links and falls back to DataCite metadata", async () => {
  expect(parseDoi("https://doi.org/10.5284%2F1015681?source=test")).toBe("10.5284/1015681");
  expect(parseDoi("https://example.org/10.5284/1015681")).toBeUndefined();
  const hosts: string[] = [];
  const result = await lookupDoi("10.5284/1015681", async (input) => {
    const host = new URL(input.toString()).hostname;
    hosts.push(host);
    return host === "api.crossref.org" ? new Response(null, { status: 404 })
      : Response.json({ title: "Archive dataset", type: "dataset", issued: { "date-parts": [[2020]] },
        license: [{ URL: "https://example.org/license" }], reference: [{ key: "registry-only" }] });
  });
  expect(hosts).toEqual(["api.crossref.org", "data.crosscite.org"]);
  expect(result).toMatchObject({ id: "doi:10.5284/1015681", DOI: "10.5284/1015681", type: "dataset" });
  expect(result).not.toHaveProperty("license");
  expect(result).not.toHaveProperty("reference");
});
