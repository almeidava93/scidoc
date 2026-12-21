/** The preprint servers SciDoc searches (server/preprints.ts). */
export const preprintServers = ["arxiv", "biorxiv", "medrxiv"] as const;
export type PreprintServer = (typeof preprintServers)[number];

export const preprintServerLabels: Record<PreprintServer, string> = { arxiv: "arXiv", biorxiv: "bioRxiv", medrxiv: "medRxiv" };

/** The journal article a preprint became: by PMID from Europe PMC, or by DOI from arXiv. */
export type PublishedVersion = { pmid?: string; doi?: string; label: string };

/** Whether text is an arXiv id or link, or a bioRxiv or medRxiv DOI or link, rather than words to search for. */
export function looksLikePreprintId(text: string) {
  const value = text.trim();
  return /^(?:arxiv:\s*)?\d{4}\.\d{4,5}(?:v\d+)?$/iu.test(value)
    || /^(?:https?:\/\/)?(?:www\.)?(?:arxiv\.org\/(?:abs|pdf|html)\/|(?:bio|med)rxiv\.org\/content\/)/iu.test(value)
    || /^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)?10\.(?:1101|64898)\/\d{4}\.\d{2}\.\d{2}\.\d+/iu.test(value);
}
