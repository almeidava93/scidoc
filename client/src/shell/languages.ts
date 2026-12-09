/** Document languages offered in Tools → Document language…. Spellcheck and exports follow the choice. */
const languages: [tag: string, name: string][] = [
  ["en-US", "English (United States)"],
  ["en-GB", "English (United Kingdom)"],
  ["pt-BR", "Portuguese (Brazil)"],
  ["pt-PT", "Portuguese (Portugal)"],
  ["es", "Spanish"],
  ["fr", "French"],
  ["de", "German"],
  ["it", "Italian"],
  ["nl", "Dutch"],
];

/** The offered languages, plus the manuscript's own language when it is not one of them. */
export function documentLanguages(current: string): [string, string][] {
  return languages.some(([tag]) => tag === current) ? languages : [...languages, [current, current]];
}
