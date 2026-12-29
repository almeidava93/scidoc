import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { Marked } from "marked";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Icon, type IconName, Logo } from "../client/src/shell/Icon.tsx";
import { groups as shortcuts } from "../client/src/shell/ShortcutsDialog.tsx";
import pkg from "../package.json" with { type: "json" };
import { chapters, features, type Page, sideNotes } from "./content.ts";

/**
 * Builds the website into dist-site: a home page and the documentation, which is the Markdown in docs/ divided
 * into pages. The colours, fonts, logo, icons and shortcuts are the editor's own, read from its source, so the
 * site always looks like the app. A link or section that leads nowhere fails the build.
 */
const out = "dist-site";
const repository = "https://github.com/almeidava93/scidoc";
/** The release to offer. When publishing, the workflow sets the latest published one, so its files exist. */
const version = (process.env.SCIDOC_RELEASE || `v${pkg.version}`).replace(/^v/u, "");
if (!/^\d+\.\d+\.\d+(-beta\.\d+)?$/u.test(version)) throw new Error(`Unexpected release ${version}`);
const file = (name: string) => `${repository}/releases/download/v${version}/SciDoc-${version}-${name}`;

const escapeHtml = (value: string) => value.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").replace(/"/gu, "&quot;");
const icon = (name: IconName, size = 18) => renderToStaticMarkup(createElement(Icon, { name, size }));
const logo = (size = 26) => renderToStaticMarkup(createElement(Logo, { size }));
const slugify = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, "").trim().replace(/\s/gu, "-");

type Heading = { level: number; title: string; slug: string; body: string };
/** Divides a document into its headings, each with the text up to the next one. */
function split(markdown: string): Heading[] {
  const sections: Heading[] = [];
  let fenced = false;
  for (const line of markdown.split(/\r?\n/u)) {
    if (line.startsWith("```")) fenced = !fenced;
    const match = fenced ? null : /^(#{1,4}) (.+)$/u.exec(line);
    if (match) sections.push({ level: match[1].length, title: match[2], slug: slugify(match[2]), body: "" });
    else if (sections.length) (sections.at(-1) as Heading).body += `${line}\n`;
  }
  return sections;
}

const sources = new Map<string, Heading[]>();
for (const source of new Set(chapters.flatMap(({ pages }) => pages.flatMap(({ from }) => from ? [from.file] : [])))) {
  sources.set(source, split(await readFile(source, "utf8")));
}
const claimed = new Set<Heading>();
/** The headings a page shows: each one it names, with those under it unless another page names them. */
function sectionsOf(page: Page) {
  if (!page.from) return [];
  const all = sources.get(page.from.file) ?? [];
  const named = new Set(chapters.flatMap(({ pages }) => pages.flatMap(({ from }) => from?.file === page.from?.file ? from?.headings ?? [] : [])));
  return page.from.headings.flatMap((title) => {
    const start = all.findIndex((entry) => entry.title === title);
    if (start < 0) throw new Error(`${page.from?.file} has no heading “${title}”`);
    const group = [all[start]];
    let elsewhere = Number.POSITIVE_INFINITY;
    for (const entry of all.slice(start + 1)) {
      if (entry.level <= all[start].level) break;
      // Skip what another page shows, and the headings under it.
      if (entry.level > elsewhere) continue;
      elsewhere = named.has(entry.title) ? entry.level : Number.POSITIVE_INFINITY;
      if (elsewhere === Number.POSITIVE_INFINITY) group.push(entry);
    }
    for (const entry of group) claimed.add(entry);
    return group;
  });
}

const pages = chapters.flatMap(({ pages }) => pages).map((page, index) => ({ ...page, number: index + 1, sections: sectionsOf(page) }));
for (const { title, level, body } of sources.get("docs/user-guide.md") ?? []) {
  const entry = sources.get("docs/user-guide.md")?.find((heading) => heading.title === title);
  if (level > 1 && title !== "Contents" && body.trim() && entry && !claimed.has(entry)) throw new Error(`No page shows the guide's section “${title}”`);
}
const slugs = new Set(pages.map(({ slug }) => slug));
/** Where each heading of a document ended up on the site. */
const places = new Map(pages.flatMap((page) => page.sections.map((entry, index) =>
  [`${page.from?.file}#${entry.slug}`, index === 0 ? `${page.slug}.html` : `${page.slug}.html#${entry.slug}`] as const)));

function resolveLink(href: string, source: string) {
  if (/^(https?:|mailto:)/u.test(href)) return href;
  const [path, anchor] = href.split("#");
  const target = path ? posix.normalize(posix.join(posix.dirname(source), path)) : source;
  if (anchor) {
    const place = places.get(`${target}#${anchor}`);
    if (place) return place;
    if (sources.has(target)) throw new Error(`${source} links to ${href}, which no page shows`);
  }
  const page = pages.find(({ from }) => from?.file === target);
  if (page && !anchor) return `${page.slug}.html`;
  return `${repository}/blob/main/${target}${anchor ? `#${anchor}` : ""}`;
}

const keys = /\b((?:Ctrl|Alt|Shift)\+(?:(?:Alt|Shift)\+)?(?:Enter|[A-Z]\b|[0-9]\b|[.,/<>]|[←→])|F10\b)/gu;
let figures = 0;
function render(markdown: string, source: string) {
  const marked = new Marked({ gfm: true });
  marked.use({ renderer: {
    link({ href, tokens }) { return `<a href="${escapeHtml(resolveLink(href, source))}">${this.parser.parseInline(tokens)}</a>`; },
    image({ href, text }) {
      figures++;
      const name = posix.basename(href);
      return `<figure><img src="images/${escapeHtml(name)}" alt="${escapeHtml(text)}" width="2160" height="1350" loading="lazy"><figcaption><strong>Figure ${figures}.</strong> ${escapeHtml(text)}.</figcaption></figure>`;
    },
    paragraph({ tokens }) {
      const html = this.parser.parseInline(tokens);
      return html.startsWith("<figure>") ? `${html}\n` : `<p>${html}</p>\n`;
    },
    table(token) {
      const row = (cells: typeof token.header, tag: string) => `<tr>${cells.map(({ tokens }) => `<${tag}>${this.parser.parseInline(tokens)}</${tag}>`).join("")}</tr>`;
      return `<div class="table-scroll" tabindex="0" role="region" aria-label="Table"><table><thead>${row(token.header, "th")}</thead><tbody>${token.rows.map((cells) => row(cells, "td")).join("")}</tbody></table></div>\n`;
    },
    text(token) {
      if ("tokens" in token && token.tokens) return this.parser.parseInline(token.tokens);
      return ("escaped" in token && token.escaped ? token.text : escapeHtml(token.text)).replace(keys, "<kbd>$1</kbd>");
    },
  } });
  return marked.parse(markdown, { async: false });
}

const shortcutTables = shortcuts.map(([name, entries]) => ({ level: 3, title: name, slug: slugify(name), html:
  `<dl class="shortcuts">${entries.map(([action, value]) => `<div><dt>${escapeHtml(action)}</dt><dd><kbd>${escapeHtml(value)}</kbd></dd></div>`).join("")}</dl>` }));

type Shown = { level: number; title: string; slug: string; html: string; number: string };
function contents(page: (typeof pages)[number]): { intro: string; shown: Shown[] } {
  figures = 0;
  const source = page.from?.file ?? "";
  const list = page.slug === "shortcuts" ? shortcutTables : page.sections.map((entry) => ({ ...entry, html: render(entry.body, source) }));
  // A page named after its first heading shows that heading's text as its introduction.
  const lead = page.slug !== "shortcuts" && (page.from?.headings.length === 1 || page.from?.headings[0] === page.title);
  const rest = lead ? list.slice(1) : list;
  const top = Math.min(...rest.map(({ level }) => level));
  const counts = [0, 0, 0];
  const shown = rest.map(({ level, title, slug, html }) => {
    const depth = Math.min(level - top, 2);
    counts[depth]++;
    counts.fill(0, depth + 1);
    return { level: depth + 2, title, slug, html, number: [page.number, ...counts.slice(0, depth + 1)].join(".") };
  });
  return { intro: page.intro ? `<p>${escapeHtml(page.intro)}</p>` : lead ? list[0].html : "", shown };
}

/** An outline row, as in the editor's panel. */
const row = (level: number, href: string, number: string, title: string, current = false) =>
  `<li data-level="${level}"${current ? ' class="current"' : ""}><a href="${href}"${current ? ' aria-current="true"' : ""}>${number ? `<span class="outline-number">${number}</span> ` : ""}${escapeHtml(title)}</a></li>`;

function outline(current?: string, sections: Shown[] = []) {
  return chapters.map(({ title, pages: listed }) => `<h2 class="outline-group">${escapeHtml(title)}</h2><ul>${listed.map((entry) => {
    const page = pages.find(({ slug }) => slug === entry.slug);
    const open = entry.slug === current;
    return row(1, `${entry.slug}.html`, current ? String(page?.number) : "", entry.title, open)
      + (open ? sections.filter(({ level }) => level === 2).map(({ slug, number, title: name }) => row(2, `#${slug}`, number, name)).join("") : "");
  }).join("")}</ul>`).join("");
}

function shell({ title, description, nav, main, home = false }: { title: string; description: string; nav: string; main: string; home?: boolean }) {
  const mark = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#2340c4"/><g transform="translate(5.6 5.6) scale(.65)" fill="none" stroke-width="3.4"><path d="M11 5H5v22h6M21 5h6v22h-6" stroke="#fff"/><path d="M16 10v12" stroke="#ffd25e"/></g></svg>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:image" content="https://almeidava93.github.io/scidoc/images/editor.png">
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,${encodeURIComponent(mark)}">
<script>try{const t=localStorage.getItem("scidoc-site-theme");if(t)document.documentElement.dataset.theme=t}catch{}</script>
<link rel="stylesheet" href="fonts/fonts.css">
<link rel="stylesheet" href="site.css">
<script src="site.js" defer></script>
</head>
<body${home ? ' class="home"' : ""}>
<a class="skip-link" href="#main">Skip to the text</a>
<header class="app-bar">
<button type="button" class="icon-button main-menu-button" aria-label="Contents" aria-expanded="false" aria-controls="outline">${icon("menu", 20)}</button>
<a class="brand" href="index.html">${logo()}<span>SciDoc</span></a>
<span class="draft-status">${home ? `Version ${version}` : "Documentation"}</span>
<button type="button" class="command-search" aria-keyshortcuts="Control+K">${icon("search", 16)}<span>Search the documentation</span><kbd>Ctrl+K</kbd></button>
<div class="app-bar-actions">
<button type="button" class="live-link theme-button" title="Change the theme">Theme: <span class="theme-name">system</span></button>
${home ? `<a class="live-link" href="install.html">Documentation</a>` : ""}
<a class="live-link" href="${repository}">GitHub</a>
<a class="save-button" href="${home ? "#download" : "index.html#download"}">Download</a>
</div>
</header>
<div class="workspace-body">
<nav class="outline-panel" id="outline" aria-label="Contents"><div class="outline">${nav}</div></nav>
<main class="canvas" id="main" tabindex="-1">${main}</main>
</div>
<dialog class="command-palette" aria-label="Search the documentation">
<input type="search" role="combobox" aria-label="Search the documentation" aria-expanded="true" aria-controls="results" aria-autocomplete="list" placeholder="Search the documentation…" autocomplete="off" spellcheck="false">
<div role="listbox" id="results" aria-label="Results" class="command-list"></div>
<p class="command-empty" role="status"></p>
</dialog>
</body>
</html>
`;
}

const dock = (index: number) => {
  const [before, after] = [pages[index - 1], pages[index + 1]];
  return `<nav class="toolbar" aria-label="Pages">${before ? `<a href="${before.slug}.html">${icon("chevronLeft", 16)}<span><small>Previous</small> ${escapeHtml(before.title)}</span></a>` : ""}${
    after ? `<a class="next" href="${after.slug}.html"><span><small>Next</small> ${escapeHtml(after.title)}</span>${icon("chevronRight", 16)}</a>` : ""}</nav>`;
};

const index: { page: string; title: string; url: string; text: string }[] = [];
const plain = (html: string) => html.replace(/<figure>[\s\S]*?<\/figure>/gu, " ").replace(/<[^>]+>/gu, "").replace(/&amp;/gu, "&").replace(/&lt;/gu, "<").replace(/&gt;/gu, ">").replace(/&quot;/gu, '"').replace(/&#39;/gu, "'").replace(/\s+/gu, " ").trim();

await rm(out, { recursive: true, force: true });
await mkdir(join(out, "fonts"), { recursive: true });
const output = new Map<string, string>();
pages.forEach((page, position) => {
  const { intro, shown } = contents(page);
  index.push({ page: page.title, title: page.title, url: `${page.slug}.html`, text: plain(intro) });
  for (const { title, slug, html } of shown) index.push({ page: page.title, title, url: `${page.slug}.html#${slug}`, text: plain(html) });
  const notes = (sideNotes[page.slug] ?? []).map(({ kind, title, text, link }) => {
    if (link && !slugs.has(link)) throw new Error(`No page called ${link}`);
    const label = link ? `<a href="${link}.html">${escapeHtml(title)}</a>` : escapeHtml(title);
    return `<div class="margin-note" data-kind="${kind}"><strong>${label}</strong><p>${render(text, "docs/user-guide.md").replace(/^<p>|<\/p>\s*$/gu, "")}</p></div>`;
  }).join("");
  const text = shown.map(({ level, title, slug, number, html }) =>
    `<section><h${level} id="${slug}"><a class="heading-link" href="#${slug}"><span class="section-number">${number}</span> ${escapeHtml(title)}</a></h${level}>${html}</section>`).join("\n");
  const edit = page.from ? `<p class="page-source"><a href="${repository}/blob/main/${page.from.file}">Suggest a change to this page</a></p>` : "";
  output.set(`${page.slug}.html`, shell({ title: `${page.title} · SciDoc`, description: page.description, nav: outline(page.slug, shown),
    main: `<div class="sheet"><article class="page"><h1 class="page-title">${escapeHtml(page.title)}</h1>${intro}${text}${edit}${dock(position)}</article><aside class="margin-rail" aria-label="In the margin">${notes}</aside></div>` }));
});

const shot = (name: string, alt: string) => `<img src="images/${name}.png" alt="${escapeHtml(alt)}" width="2160" height="1350"`;
const homeRows = [...features.map(({ slug, title }) => ({ slug, title })), { slug: "download", title: "Download" }];
const downloads = [["Windows x64", "Installer", "win-x64.exe"], ["Linux x64", "AppImage", "linux-x86_64.AppImage"], ["Linux x64", "Debian package", "linux-amd64.deb"],
  ["Linux ARM64", "AppImage", "linux-arm64.AppImage"], ["Linux ARM64", "Debian package", "linux-arm64.deb"]];
output.set("index.html", shell({ home: true, title: "SciDoc: a desktop editor for scientific manuscripts",
  description: "Write, cite, review and export scientific manuscripts on your own computer. Free and open source, for Windows and Linux.",
  nav: `<ul>${homeRows.map(({ slug, title }, position) => row(1, `#${slug}`, String(position + 1), title)).join("")}</ul>${outline()}`,
  main: `<div class="sheet"><article class="page">
<h1 class="page-title">A desktop editor for scientific manuscripts</h1>
<p class="lead">SciDoc numbers your sections, formats your citations and exports to Word, LaTeX and PDF. It runs on your computer, needs no account, and is free and open source.</p>
<p class="actions"><a class="save-button" href="${file("win-x64.exe")}">Download for Windows</a><a class="secondary-button" href="#download">Linux downloads</a><a class="live-link" href="install.html">Read the documentation</a></p>
<p class="small">Version ${version} is an unsigned beta: keep a separate backup of your manuscript. There is no macOS download yet.</p>
<figure class="hero">${shot("editor", "The SciDoc editor with a manuscript, its outline, and comments and references in the margin")} class="light-only" fetchpriority="high">${shot("editor-dark", "The SciDoc editor in its dark theme")} class="dark-only"><figcaption><strong>Figure 1.</strong> A manuscript in SciDoc, with its outline, and its comments and references in the margin.</figcaption></figure>
${features.map(({ slug, title, body, image, alt, link, linkText, note }, position) => {
    if (!slugs.has(link)) throw new Error(`No page called ${link}`);
    return `<section class="feature"><div><h2 id="${slug}"><span class="section-number">${position + 1}</span> ${escapeHtml(title)}</h2>${render(body, "docs/user-guide.md")}<p><a href="${link}.html">${escapeHtml(linkText)}</a></p>${
      image ? `<figure>${shot(image, alt ?? "")} loading="lazy"><figcaption>${escapeHtml(alt ?? "")}.</figcaption></figure>` : ""}</div>${
      note ? `<aside class="margin-note" data-kind="${note.kind}"><strong>${escapeHtml(note.title)}</strong><p>${escapeHtml(note.text)}</p></aside>` : ""}</section>`;
  }).join("\n")}
<section><h2 id="download"><span class="section-number">${features.length + 1}</span> Download</h2>
<p>SciDoc ${version} is an unsigned beta, so Windows may warn about an unknown publisher. Check the file against <a href="${repository}/releases/download/v${version}/SHA256SUMS">SHA256SUMS</a> before opening it, and leave your security protections on.</p>
<div class="table-scroll" tabindex="0" role="region" aria-label="Downloads"><table><thead><tr><th>Computer</th><th>Kind</th><th>File</th></tr></thead><tbody>${
  downloads.map(([computer, kind, name]) => `<tr><td>${computer}</td><td>${kind}</td><td><a href="${file(name)}">SciDoc-${version}-${name}</a></td></tr>`).join("")}</tbody></table></div>
<p><a href="${repository}/releases/tag/v${version}">Release notes</a> · <a href="install.html">Install or remove SciDoc</a> · <a href="${repository}#develop">Run from source</a></p></section>
<footer class="page-source"><a href="${repository}">Source code</a> under the MIT License · <a href="privacy.html">Privacy policy</a> · <a href="${repository}/blob/main/docs/distribution.md">Third-party software</a> · <a href="${repository}/issues">Report a problem</a></footer>
</article></div>` }));

// Every link and image inside the site must lead somewhere.
const problems: string[] = [];
for (const [name, html] of output) {
  const ids = [...html.matchAll(/ id="([^"]+)"/gu)].map(([, id]) => id);
  for (const id of ids) if (ids.indexOf(id) !== ids.lastIndexOf(id)) problems.push(`${name}: #${id} appears twice`);
  for (const [, href] of html.matchAll(/ href="([^"]+)"/gu)) {
    if (/^(https?:|mailto:|data:|fonts\/|site\.css)/u.test(href)) continue;
    const [path, anchor] = href.split("#");
    const target = output.get(path || name);
    if (!target || (anchor && !target.includes(` id="${anchor}"`))) problems.push(`${name}: ${href} leads nowhere`);
  }
  await writeFile(join(out, name), html);
}
if (problems.length) throw new Error(`Broken links:\n${[...new Set(problems)].join("\n")}`);

// The editor's colours and fonts: everything in its stylesheet up to the end of its themes.
const styles = await readFile("client/src/styles.css", "utf8");
const end = styles.indexOf("/* Highlighted text keeps");
if (end < 0) throw new Error("The editor's theme colours moved: update site/build.ts");
await writeFile(join(out, "site.css"), `/* From client/src/styles.css */\n${styles.slice(0, end)}\n${await readFile("site/site.css", "utf8")}`);
let fontStyles = "";
for (const family of ["ibm-plex-sans", "stix-two-text"]) {
  const folder = `node_modules/@fontsource-variable/${family}`;
  for (const style of ["wght", "wght-italic"]) {
    const css = await readFile(`${folder}/${style}.css`, "utf8");
    fontStyles += css.replace(/\.\/files\//gu, "");
    for (const [, name] of css.matchAll(/files\/([\w-]+\.woff2)/gu)) await cp(`${folder}/files/${name}`, join(out, "fonts", name));
  }
  await cp(`${folder}/LICENSE`, join(out, "fonts", `${family}-LICENSE.txt`));
}
await writeFile(join(out, "fonts/fonts.css"), fontStyles);
await cp("docs/images", join(out, "images"), { recursive: true });
await cp("site/site.js", join(out, "site.js"));
await writeFile(join(out, "search.json"), JSON.stringify(index));
await writeFile(join(out, ".nojekyll"), "");
console.log(`Built ${output.size} pages for SciDoc ${version} in ${out}`);
