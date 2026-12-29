// Theme: follows the system unless the reader chooses, as View → Theme does in the editor.
const themes = ["system", "light", "dark"];
const themeButton = document.querySelector(".theme-button");
function showTheme() {
  themeButton.querySelector(".theme-name").textContent = document.documentElement.dataset.theme ?? "system";
}
themeButton.addEventListener("click", () => {
  const next = themes[(themes.indexOf(document.documentElement.dataset.theme ?? "system") + 1) % themes.length];
  if (next === "system") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = next;
  try {
    if (next === "system") localStorage.removeItem("scidoc-site-theme");
    else localStorage.setItem("scidoc-site-theme", next);
  } catch { /* The choice lasts for this page. */ }
  showTheme();
});
showTheme();

// The contents, behind the menu button in a narrow window.
const menu = document.querySelector(".main-menu-button");
const outline = document.querySelector(".outline-panel");
function openOutline(open) {
  document.body.classList.toggle("outline-open", open);
  menu.setAttribute("aria-expanded", String(open));
}
menu.addEventListener("click", () => openOutline(menu.getAttribute("aria-expanded") !== "true"));
outline.addEventListener("click", (event) => { if (event.target.closest("a")) openOutline(false); });
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && document.body.classList.contains("outline-open")) { openOutline(false); menu.focus(); }
});
document.querySelector(".canvas").addEventListener("click", () => openOutline(false));

// The outline marks the section being read.
const rows = [...outline.querySelectorAll('a[href^="#"]')].map((link) => ({ link, heading: document.getElementById(link.hash.slice(1)) })).filter(({ heading }) => heading);
const pageRow = outline.querySelector("a[aria-current]");
function follow() {
  const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
  const passed = rows.filter(({ heading }) => heading.getBoundingClientRect().top < 140);
  const reading = (atEnd && window.scrollY > 0 ? rows.at(-1) : passed.at(-1))?.link ?? pageRow;
  for (const link of [pageRow, ...rows.map((row) => row.link)]) {
    if (!link) continue;
    link.parentElement.classList.toggle("current", link === reading);
    if (link !== pageRow) link.toggleAttribute("aria-current", link === reading);
  }
}
let waiting = false;
document.addEventListener("scroll", () => {
  if (waiting) return;
  waiting = true;
  requestAnimationFrame(() => { waiting = false; follow(); });
}, { passive: true });
follow();
outline.querySelector(".current")?.scrollIntoView({ block: "nearest" });

// Search
const palette = document.querySelector(".command-palette");
const input = palette.querySelector("input");
const list = palette.querySelector(".command-list");
const empty = palette.querySelector(".command-empty");
let sections;
let selected = 0;
const normal = (value) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

async function openSearch() {
  if (palette.open) return;
  openOutline(false);
  palette.showModal();
  input.select();
  if (sections) return;
  try {
    const response = await fetch("search.json");
    if (!response.ok) throw new Error(String(response.status));
    sections = await response.json();
    search();
  } catch { empty.textContent = "Could not load the search. Reload the page to try again."; }
}

function extract(text, word) {
  const span = document.createElement("span");
  span.className = "command-text";
  const at = word ? text.toLowerCase().indexOf(word) : -1;
  const start = Math.max(0, at - 30);
  if (at < 0) { span.textContent = text.slice(0, 120); return span; }
  const mark = document.createElement("mark");
  mark.textContent = text.slice(at, at + word.length);
  span.append(`${start ? "…" : ""}${text.slice(start, at)}`, mark, text.slice(at + word.length, at + 120));
  return span;
}

function search() {
  if (!sections) return;
  const words = normal(input.value).split(/\s+/u).filter(Boolean);
  const found = sections.map((section) => {
    const title = normal(`${section.title} ${section.page}`);
    const text = normal(section.text);
    if (!words.every((word) => title.includes(word) || text.includes(word))) return null;
    return { section, score: words.reduce((sum, word) => sum + (normal(section.title).includes(word) ? 10 : title.includes(word) ? 4 : 0) + Math.min(text.split(word).length - 1, 3), 0) };
  }).filter(Boolean);
  if (words.length) found.sort((a, b) => b.score - a.score);
  const shown = words.length ? found.slice(0, 12) : found.filter(({ section }) => section.title === section.page);
  selected = 0;
  list.replaceChildren(...shown.map(({ section }, index) => {
    const link = document.createElement("a");
    link.href = section.url;
    link.id = `result-${index}`;
    link.setAttribute("role", "option");
    link.tabIndex = -1;
    const label = document.createElement("span");
    label.className = "command-label";
    label.textContent = section.title;
    link.append(label);
    if (section.page !== section.title) {
      const group = document.createElement("span");
      group.className = "command-group";
      group.textContent = section.page;
      link.append(group);
    }
    if (words.length && section.text) link.append(extract(section.text, words.find((word) => section.text.toLowerCase().includes(word))));
    link.addEventListener("mousemove", () => select(index));
    link.addEventListener("click", () => palette.close());
    return link;
  }));
  empty.textContent = shown.length ? "" : "Nothing found. Try another word.";
  select(0);
}
function select(index) {
  selected = Math.max(0, Math.min(index, list.children.length - 1));
  [...list.children].forEach((link, position) => { link.setAttribute("aria-selected", String(position === selected)); });
  if (list.children.length) input.setAttribute("aria-activedescendant", `result-${selected}`);
  else input.removeAttribute("aria-activedescendant");
}
input.addEventListener("input", search);
input.addEventListener("keydown", (event) => {
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    select(selected + (event.key === "ArrowDown" ? 1 : -1));
    list.children[selected]?.scrollIntoView({ block: "nearest" });
  }
  if (event.key === "Enter") { event.preventDefault(); list.children[selected]?.click(); }
});
palette.addEventListener("click", (event) => { if (event.target === palette) palette.close(); });
document.querySelector(".command-search").addEventListener("click", openSearch);
document.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") { event.preventDefault(); openSearch(); }
});
