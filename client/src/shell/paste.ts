import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";

const bullet = /^[\s ]*(?:[•·▪◦o§\-–*]|\d+[.)]|[a-z][.)]|[ivx]+[.)])[\s ]+/iu;

/**
 * Turns Word's list paragraphs (MsoListParagraph… with mso-list styles) into real lists, since Word
 * pastes list items as styled paragraphs with a literal bullet or number in front.
 */
function wordLists(body: HTMLElement) {
  const paragraphs = [...body.querySelectorAll<HTMLElement>("p")];
  let list: HTMLElement | null = null;
  for (const paragraph of paragraphs) {
    const style = paragraph.getAttribute("style") ?? "";
    const isItem = /MsoListParagraph/u.test(paragraph.className) || /mso-list:\s*l\d/u.test(style);
    if (!isItem) { list = null; continue; }
    for (const marker of paragraph.querySelectorAll("[style*='mso-list:Ignore'], [style*='mso-list: Ignore']")) marker.remove();
    const text = paragraph.textContent ?? "";
    const ordered = /^[\s ]*(?:\d+|[a-z]|[ivx]+)[.)]/iu.test(text);
    const first = paragraph.firstChild;
    if (first?.nodeType === Node.TEXT_NODE) first.textContent = (first.textContent ?? "").replace(bullet, "");
    const tag = ordered ? "OL" : "UL";
    if (!list || list.tagName !== tag || list.nextElementSibling !== paragraph) {
      list = paragraph.ownerDocument.createElement(tag);
      paragraph.before(list);
    }
    const item = paragraph.ownerDocument.createElement("li");
    const content = paragraph.ownerDocument.createElement("p");
    content.append(...paragraph.childNodes);
    item.append(content);
    list.append(item);
    paragraph.remove();
  }
}

/** Removes the markup Word, Google Docs, and web pages add, keeping structure and semantic marks. */
export function cleanPastedHtml(html: string) {
  const document = new DOMParser().parseFromString(html.replace(/<!--\[if[\s\S]*?<!\[endif\]-->/gu, ""), "text/html");
  const { body } = document;
  for (const element of body.querySelectorAll("style, meta, link, script, title, xml, o\\:p")) element.remove();
  wordLists(body);
  for (const element of body.querySelectorAll<HTMLElement>("*")) {
    const style = element.style;
    // Keep inline emphasis expressed as styles (Google Docs), drop everything else visual.
    const keep = [
      style.fontWeight && /^(bold|[6-9]00)$/u.test(style.fontWeight) ? `font-weight:${style.fontWeight}` : "",
      style.fontStyle === "italic" ? "font-style:italic" : "",
      /underline/u.test(style.textDecoration || style.textDecorationLine) ? "text-decoration:underline" : "",
      /line-through/u.test(style.textDecoration || style.textDecorationLine) ? "text-decoration:line-through" : "",
    ].filter(Boolean).join(";");
    if (keep) element.setAttribute("style", keep);
    else element.removeAttribute("style");
    element.removeAttribute("class");
    element.removeAttribute("lang");
    element.removeAttribute("color");
    element.removeAttribute("face");
  }
  return body.innerHTML;
}

export const PasteCleanup = Extension.create({
  name: "pasteCleanup",
  addProseMirrorPlugins() {
    return [new Plugin({ key: new PluginKey("pasteCleanup"), props: { transformPastedHTML: cleanPastedHtml } })];
  },
});
