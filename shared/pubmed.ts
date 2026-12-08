const digits = /^[1-9]\d{0,11}$/;
const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

export function pubmedId(value: string) {
  const input = value.trim();
  const identifier = /^(?:pmid\s*:?\s*)?([1-9]\d{0,11})(?:\s*\[pmid\])?$/i.exec(input);
  if (identifier) return identifier[1];

  const address = /^(?:pubmed\.ncbi\.nlm\.nih\.gov|(?:www\.)?ncbi\.nlm\.nih\.gov)\//i.test(input)
    ? `https://${input}` : input;
  const url = URL.parse(address);
  if (!url || !["https:", "http:"].includes(url.protocol)) return;

  const path = url.hostname === "pubmed.ncbi.nlm.nih.gov" ? /^\/([^/]+)\/?$/
    : ["www.ncbi.nlm.nih.gov", "ncbi.nlm.nih.gov"].includes(url.hostname) ? /^\/pubmed\/([^/]+)\/?$/ : null;
  const match = path?.exec(url.pathname);
  return match && digits.test(match[1]) ? match[1] : undefined;
}

export function pubmedUrl(pmid: string) {
  return `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`;
}

export function pubmedDate(value: string) {
  const date = /^(\d{4})(?:\s+([a-z]{3})(?:\s+(\d{1,2})(?!\d))?)?/i.exec(value);
  if (!date) return;
  const parts = [Number(date[1])];
  const month = date[2] ? months.indexOf(date[2].toLowerCase()) + 1 : 0;
  if (month) parts.push(month);
  if (month && date[3]) parts.push(Number(date[3]));
  return { "date-parts": [parts] };
}
