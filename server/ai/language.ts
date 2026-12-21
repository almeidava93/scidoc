/** A language tag's English name for prompts, such as "Portuguese (Brazil)" for pt-BR. */
export function languageName(tag: string) {
  try {
    const [language, region] = tag.split("-");
    const name = new Intl.DisplayNames(["en"], { type: "language" }).of(language) ?? tag;
    const place = region ? new Intl.DisplayNames(["en"], { type: "region" }).of(region.toUpperCase()) : "";
    return place ? `${name} (${place})` : name;
  } catch {
    return tag;
  }
}
