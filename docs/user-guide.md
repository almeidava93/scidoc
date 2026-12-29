# SciDoc user guide

How to write, cite, review and export a manuscript in SciDoc. The same guide is easier to browse and search on [SciDoc's site](https://almeidava93.github.io/scidoc/). For installation see the [desktop guide](desktop.md); to run from source see the [README](../README.md#develop).

## Contents

- [Write and save](#write-and-save)
- [Check spelling and grammar](#check-spelling-and-grammar)
- Work with AI: [connect a model](#connect-an-ai-model), [chat](#chat-with-ai), [dictate](#dictation), and [see what it costs](#what-ai-costs)
- [Edit in two windows](#edit-in-two-windows)
- [Export a manuscript](#export-a-manuscript)
- [Save and compare named versions](#save-and-compare-named-versions)

## Write and save

![The SciDoc editor: the outline on the left, the page in the middle, comments and references in the margin, and the dock of writing tools at the foot](images/editor.png)

### Saving

Type `Methods` in the editor and select **Heading 1** from the text style menu in the dock, the bar of writing tools at the foot of the page (or press Ctrl+Alt+1). Press Enter and try **Bold**, and **Bullets** under **More tools** (⋯), on the next line. Give the manuscript a title.

SciDoc saves on its own about a second and a half after you stop typing, and when you switch to another window; the header shows **Saving…** and then **All changes saved**. Ctrl+S or **File → Save** saves at once and also updates a linked `.scidoc` project file, which autosave leaves alone (the header shows **Project file needs saving** and a **Save** button until you do).

The menus (**File**, **Edit**, **View** and the rest) are behind the button at the top left, or F10. **Help → Keyboard shortcuts** (Ctrl+/) lists every shortcut. The saved manuscript lives in `manuscript.json` in your workspace.

SciDoc never overwrites a newer version saved from another window. If that happens, autosave stops and a notice offers **Discard my edits and reload** or **Replace it with my version**. If a save fails, for example because the workspace is unavailable, the header shows **Not saved. Retrying…** and SciDoc retries every few seconds; a recovery copy of unsaved edits is offered with **Restore draft** the next time you open SciDoc. Live drafts are shared with other editors, so they keep an explicit **Save manuscript**.

### Formatting

Ctrl+. and Ctrl+, toggle superscript and subscript (m², CO₂). Type a formula between dollar signs, such as `$x^2$`, to insert inline math rendered with KaTeX; click it to edit the LaTeX, or use **Insert → Inline math**.

Ctrl+Alt+F inserts a footnote where the cursor is; type its text, then press the right arrow or Escape to continue the sentence.

**Tools → Document language…** sets the language used for spellcheck and for exported documents. In the figure dialog, **Width** sets a figure to 25, 50, or 75 % of the text width. Word, LaTeX, and PDF exports keep all of these as native superscripts, math, footnotes, figure widths, and document language.

Select text to format it from the floating menu, or to cite or link it. Type `/` at the start of a line or word to insert a heading, list, citation, equation, table, figure, or special character, using the arrow keys and Enter. Click a link to open, edit, or remove it. Ctrl+F finds text and Ctrl+H replaces it, with case and whole-word options; matches never include citations or cross-references, and **Replace all** is a single undo step.

The dock holds the tools a manuscript needs most, and **More tools** (⋯) at its end has the rest. In a narrow window the tools that don't fit move there too, so every tool stays a click away; **References**, **Comments** and **Ask** always stay on the dock. Equations show rendered with KaTeX; click one to edit its LaTeX. **More tools** sets font size, text colour, and highlight colour; Ctrl+Shift+H highlights in yellow, and Ctrl+Shift+> and Ctrl+Shift+< step the font size. They export to Word, LaTeX, and PDF.

Pasting from Word, Google Docs, or the web keeps headings, lists, links, and bold, italic, underline, and strikethrough, and drops fonts, colours, and sizes; Ctrl+Shift+V pastes plain text.

### Comments

To comment, select text and press Ctrl+Alt+M (or choose **Comment** in the selection menu or **Insert → Comment**). Threads appear in the margin beside their text when the window is wide enough, and always in the **Comments** panel (the dock's comment button or **View → Comments**), where you can reply, resolve, reopen, or delete them. The **Resolved** list shows the most recently resolved thread first, so one resolved by mistake is easy to reopen. A posted comment is kept as written: it can't be edited or deleted on its own, only with its whole thread. Clicking a thread scrolls its text into view. SciDoc asks for your name with your first comment and remembers it. Comments are saved in `comments.json` beside the manuscript, sync between live draft windows, are kept in named versions and `.scidoc` projects, and are never exported.

### The margin

When there is room beside the page, the margin shows three things next to the text they are about: comments, the references cited, each where it is first cited, and the AI's suggestions, with **Accept** and **Ignore**. The buttons at its top show or hide each kind. Click a reference to change its citation. In a narrower window, the panels hold the same things.

### Navigate the manuscript

The outline on the left marks the section you are reading and, under it, shows the word count, the page layout and the zoom.

Press Ctrl+Shift+P, or click **Search commands** at the top, to search every menu command, and Ctrl+Shift+F for focus mode, which hides everything but the page.

The count under the outline covers the words of the main text, which journals limit: the body's paragraphs, lists, and quotes. It leaves out the title, abstract, section headings, tables, figure and table captions, footnotes, equations and code, citations, the reference list, and the appendix. Click the count, choose **Tools → Word count…**, or press Ctrl+Shift+C to see the main text's characters and the words in each part it leaves out.

Right-click the text for cut, copy, paste, link, comment, cite, and table actions (Shift+right-click opens the browser's menu with spelling suggestions). Hover over a paragraph to show its handle, then drag it to move the block.

**View → Theme** switches between light, dark, and the system setting. **File → New manuscript** starts a blank manuscript, and **File → Open recent** switches back to any manuscript opened or created on this computer.

### Tables

![A table with its row and column handles, the bars that add a row or column, and the floating table toolbar](images/table.png)

Tables work as in Google Docs:

- Hover a cell to show a handle on its row's left edge and its column's top edge. Click a handle to select the row or column and open its options: insert, move, header, or delete. Drag a handle to move the row or column.
- The bars below and beside the table add a row or a column. Drag across cells to select them, then use the button in the cell's corner, or right-click, to merge or split cells.
- While the cursor is in a table, a compact toolbar floats over the page with the same actions as icons. Hover an icon to see its name.
- Type a table's caption on the line above it, after its bold number, such as **Table 1.**
- To write between two tables, press the down arrow on the first table's last row, press the up arrow on the second table's first row, or click in the space between them. A line across the page marks the cursor; type, or press Enter, to start a paragraph there. The same works after a table that ends the document.
- Drag the border between two columns to resize them. The column to the right gives up or takes the room, so the table keeps the page width, and the exports keep each column's share of the width.

### Authors

Type authors under the title and press Enter after each. Click an author to add degrees or titles (such as MD, PhD), email, ORCID iD, and affiliations, to mark the corresponding author, or to change the order. You can also drag an author to a new place, or focus one and press Alt+← or Alt+→. Affiliations are numbered in order of first appearance, and authors who share one get the same number.

### Outline and cross-references

Click a heading in the **Outline** panel to jump to it; the panel highlights the section you are editing. Hover a heading and use the arrows to move a section among its siblings, including its content and subsections. From a body paragraph, use **Cross-reference** to insert a link to a section, equation, figure, or table. Moving sections with the outline preserves link targets and recalculates the visible numbers. Removing a target leaves a visible missing reference.

### Appendix

Choose **Insert → Appendix**, or type `/appendix`, to start the appendix after the paragraph holding the cursor. Everything after it belongs to the appendix: sections are lettered (A, A.1, B), and figures, tables, and equations are numbered within each appendix (Figure A1, Table B2). Cross-references follow, such as Appendix A or Table A1. Click the appendix's title, "Appendix" at first, to rename it, for example to "Supplementary material". A manuscript has one appendix; choosing **Insert → Appendix** again goes to it, and deleting it returns its content to the body. In the outline, sections move within the body or within the appendix, not between them.

Exports put the references before the appendix, then start the appendix on a new page under its title. In Word, appendix letters and A1-style numbers are fields like the rest. In LaTeX, the bibliography is printed before the appendix, and each appendix figure and table sets its counter so LaTeX numbers it the same way.

### Figures

Use **Figure** in the dock to upload a PNG or JPEG (up to 10 MiB) and add alt text and a caption. SciDoc copies the image into the workspace's `figures` directory and keeps its path with the manuscript, Git versions, and exports.
Select a figure in the manuscript and choose **Edit figure** to change its caption, alt text, or image while keeping cross-references to it. The dialog reports missing and unused image files relative to the last saved manuscript; it never deletes files automatically.

### References

Open **References**. The drawer has two tabs: **Library**, with the references the manuscript already has, where you cite them, and **Add references**, with every way to bring new ones in. An empty library opens on **Add references**.

![The reference library with two references ticked and gathered into a new citation](images/references.png)

#### Search and import

On **Add references**, use **Search PubMed** to find a title, author, or keyword, or paste a PMID or PubMed article link. Choose **Add to library** on a result; it is ticked in the library, ready to cite, and you can keep adding others. You can also choose or drop a file on **Import bibliography** for BibTeX and BibLaTeX (`.bib`), RIS (`.ris`), CSL JSON (`.json`), PubMed/MEDLINE (`.nbib`), and EndNote XML (`.xml`) exports, or paste BibTeX, RIS, or CSL JSON into **Paste**: it lists what it would add and what is already in your library before **Add N references**. BibTeX pasted into **Filter library** goes to the paste box. Existing entries keep their citation keys when a duplicate is found. New references show first in the library, marked **New**.

#### Preprints

To cite a preprint, choose **Preprints** from the **Source** menu, and narrow it to arXiv, bioRxiv, or medRxiv if you like; SciDoc remembers the source you last used. Search by title, author, or keyword, or paste an arXiv id (`arXiv:1706.03762`) or link, or a bioRxiv or medRxiv link or DOI; a pasted preprint link works from the PubMed search too. arXiv is searched directly; bioRxiv and medRxiv through Europe PMC. Preprints are saved as such, so citation styles format them as preprints. When a preprint has been published in a journal, the result says where, and **Add published version** adds the journal article instead.

#### Reports, DOIs and webpages

For institutional reports, choose **Report or PDF** in the **Source** menu. Paste a publication page or direct PDF URL, retrieve available metadata, and review the title, institution, place, year, report number, and license before adding it. WHO IRIS PDF links resolve to the repository's report record; a plain PDF without metadata can still be entered manually as a report. Leave **Author or organization** blank when the publication recommends a title-first citation. The license is stored separately from the bibliographic title and citation locator.

For a DOI lookup, choose **DOI** from the **Source** menu, paste the identifier or its `doi.org` link, and add the result to your library. PubMed, preprint, and DOI lookups use the network.

Choose **Webpage** from the **Source** menu in **References** and enter a public page URL. When you leave the URL field, SciDoc fills in the details the page publishes. **Retrieve details** retries the lookup. Review the title, website name, author, publication date, and access date before adding the webpage. You can fill in missing details manually.

#### Find and cite

Press Ctrl+Alt+C (⌘⌥C on a Mac), or choose **Insert → Citation…**, to open the library with the filter ready for typing. The library lists the most recently added entries first, so a reference you have just added is at the top, ready to cite. Each entry says how often the manuscript cites it. Use **Filter library** to find a saved entry by title, author, year, journal, DOI, PMID, or citation key; punctuation and "et al." are ignored, so `Silva et al. (2023)` works.

The pencil button edits an entry's type, title, authors, date, journal, volume, issue, pages, publisher, DOI, PMID, or URL. **Edit as CSL JSON** opens every field, for anything the form doesn't show. The citation key never changes, so citations of the entry stay linked and update at once. The bin button removes an entry from the library; if it is cited, SciDoc says how often and removes it from those citations too.

Each entry shows as its title, then its authors, year, and journal, such as "Chen · 2021 · Example Journal"; hover it for the full author list and citation key.

Tick one or more entries: they gather in the citation bar at the bottom of the drawer, by authors and year ("Chen, 2021"), where you can add a page, chapter, or section to each or take one out, and choose **Insert citation (2)**. **Edit citation** on a citation in the text opens the drawer with that citation's references in the bar; tick others to add them, and choose **Update citation**.

The **Citation style** menu under the drawer's title, or **References → Citation style**, formats citations and the bibliography; the **References** button shows the current style when there is room. The library, citations, and style are saved with the manuscript.

### Reference notes

Keep notes on the references you find, before you know where they fit in the paper. Choose **Notes** at the top of the left panel, press Ctrl+Alt+R, or use **References → Reference notes**; **Manuscript** or Ctrl+Alt+R goes back. When the left panel is hidden or the window is narrow, the switch sits above the page.

![The reference notes, with a note on one of the library's references](images/notes.png)

- **Start a note** with **New note**, then choose a reference or add a new one. In the reference library, the note button beside each reference starts its note or opens the one it has, and **Add note** appears after you add a reference. A citation in the text offers **Open note** when there is one. A reference has one note.
- **Write** with the same formatting as the main text, including tables, figures, equations, footnotes, and citations. Headings, figures, tables, and equations have no numbers in a note, and notes have no appendix, comments, or AI suggestions. Notes save on their own.
- **Cross-reference the manuscript** from **More tools**. The label follows the manuscript's numbering, and clicking it goes to that place. If the target is deleted, it shows as missing.
- **Find a note** with **Search notes** (Ctrl+F), or in the list on the left. The search shows only the notes with at least one of the words you type, best match first, and highlights those words. It looks in the titles, authors, years, journals, and text, matches the beginnings of words, ignores accents, and allows for a typing mistake when nothing else matches. You can also paste a DOI. Clear the search to see every note again. It runs on your computer. The note you edited last comes first; the order is updated each time you open the notes, not while you write.
- **Edit or delete** from the **⋯** menu. **Edit reference** changes the library's entry, and the note's heading follows. **Undo** puts back a note you just deleted.

Removing a reference from the library keeps its note, marked **Not in the library**, and **Add back to library** restores the reference.

Notes are not part of the manuscript: they are never exported or counted, and the AI chat can read them only if you allow it, and add to them only what you accept (see **Chat with AI**). Named versions leave them out, and restoring a version doesn't change them. **A `.scidoc` project file does include them, so anyone you share it with can read your notes.**

## Check spelling and grammar

SciDoc checks spelling and grammar as you type, on this computer only: the text never leaves it, and checking works offline. Spelling mistakes get a red wavy underline and grammar issues a blue one; right-click one for suggestions, **Ignore**, or **Add to dictionary**.

- [LanguageTool](https://languagetool.org) 6.6 (LGPL-2.1) does the checking. In the desktop app, **Tools → Multilingual proofreading** downloads it with a Java runtime ([Eclipse Temurin](https://adoptium.net) 21); from source, `npm ci` does. It starts on the first check, which takes a few seconds. It checks about 30 languages, including English, Portuguese, Spanish, French, German, Italian, and Dutch.
- [Harper](https://writewithharper.com) (Apache-2.0) comes with SciDoc and checks English while LanguageTool starts, or when it is not installed. From source, set `SCIDOC_SKIP_LANGUAGETOOL=1` before `npm ci` to skip LanguageTool and use Harper alone.
- `SCIDOC_LANGUAGETOOL_URL` points SciDoc at a LanguageTool server you already run, such as `http://localhost:8081`, instead of the bundled one.
- The checker follows **Tools → Document language…**, a searchable list that also says which languages have spelling and grammar checks. For a language neither checker covers, the browser's own spellcheck stays on.
- Citations, cross-references, maths, code, and figure files are not checked. Acronyms, codes with digits (HbA1c, SGLT2), initials, and names and words from the reference library and author details are accepted.
- The personal dictionary and the on/off setting (**Tools → Check spelling and grammar**) belong to this browser. Underlines are never saved, shared, or exported.

## Connect an AI model

The AI chat sends text to a model you choose. Connections only say where text may go; nothing is sent until you send a message or ask for a reply. Open **AI → AI connections…** to add one:

- **Anthropic**, **OpenAI**, or **Google Gemini** with an API key. A base URL is optional, for a gateway or proxy.
- **OpenAI-compatible endpoint**: any server that speaks the OpenAI API, such as Mistral, OpenRouter, Azure OpenAI, vLLM, or LM Studio. Give its base URL, a key if it needs one, and any extra headers it requires.
- **Ollama** on this computer, at `http://localhost:11434` by default. Connections to this computer are marked **On this computer**.

**Load models** lists the models the provider offers, and **Test connection** checks the key, address, and model without sending any text: it lists the models instead, or sends one tiny request to endpoints that list none.

API keys and header values are kept in the operating system's credential store (Windows Credential Manager, macOS Keychain, or the Secret Service on Linux) and are never shown again or sent back to the page. The other settings are stored in `ai-connections.json` in `%APPDATA%\SciDoc`, `~/Library/Application Support/SciDoc`, or `~/.config/scidoc`, outside every project, so they never enter a project, its history, or an export. Environment variables override saved keys, for computers without a credential store: `SCIDOC_ANTHROPIC_API_KEY`, `SCIDOC_OPENAI_API_KEY`, `SCIDOC_GEMINI_API_KEY`, or `SCIDOC_AI_<CONNECTION>_API_KEY` for one connection; the dialog shows each connection's variable. `SCIDOC_AI_CONFIG_DIR` moves the settings file.

## Chat with AI

**AI → Chat with AI** (Ctrl+Alt+J) opens a conversation about the manuscript beside the editor, with the cursor in the message box; with the chat already open, the shortcut brings the cursor back to it. It is the one place to work with AI: proofreading, clearer wording, a peer review, drafting new sections, or questions about the text.

![The AI chat beside the manuscript: the steps it took, its answer, and a suggested edit to accept or ignore](images/chat.png)

Ask questions, such as "Does the discussion answer the questions raised in the introduction?", or ask for changes, such as "Tighten the selected paragraph". Press Enter to send, or Shift+Enter for a new line. With text selected, **Ask AI about this** in the right-click menu opens the chat, and the box shows how many words of the selection go with your message.

- **Starting a chat.** Opening the panel starts a new chat; earlier ones are in **History**. Suggestions from the last chat stay in the text, and if an answer is still being written, the panel opens on that chat instead. A new chat offers ready-made requests: **Proofread**, **Improve clarity**, **Review as a peer reviewer**, **Check consistency**, **Check citations** and **Summarize**, and, with text selected, **Improve the selection** and **Explain the selection**. A click sends the request as written. In an empty manuscript the chat offers to outline a manuscript, write an abstract, choose a reporting guideline, or draft from your notes; that one puts the request in the box for you to paste your notes under.
- **The panel.** Your messages show in tinted bubbles and the answers as plain text, with the steps the model took above each answer (long lists fold into one line; click to open it), and **Copy** and **Add as comment** under it. Suggested edits and additions show as plum cards. The header has **History**, **New chat**, and a **⋯** menu with **AI connections…** and **AI usage in this document…**. Under the box are the model's name and an estimate of what the next message costs.

- **What is sent.** The manuscript isn't pasted into the conversation. Each message sends a short context: the title, which paragraph and section your cursor is in, the text you've selected, and which suggested edits you accepted or ignored. It also says what changed in the manuscript since the last answer: each paragraph, table or caption you edited, added or removed (your edits, and the model's edits you accepted), with its number as it is now and its new text, so the model reads it again rather than editing text that is no longer there. After a chat is reopened, the model is told what changed is not known. The model reads the rest with its tools, as it needs it.
- **What the model can do.** While it works on an answer, the model can:
  - find its way with the outline (sections with numbered paragraphs, figures, tables, equations), the title, abstract, authors' names and word counts, and the comment threads, resolved ones included;
  - read a section by title or number, or specific paragraphs by number, and search for every place a phrase appears in the text, table cells and captions;
  - read a table as rows and columns, and look at a figure's image (models that accept images);
  - search the reference library by title, author, year, journal or abstract, best match first and allowing for typing mistakes, and see how each reference is cited and how often, which are never cited, and which cited keys are missing;
  - read the abstracts of your references, to check whether a citation supports what the text says. If the library has no abstract, SciDoc looks it up in PubMed or by DOI, which sends them the PMID or DOI. The model never sees full papers;
  - search PubMed for papers, such as to support a claim without a citation, and suggest some for your library. Each shows under the answer with why it fits and a link to PubMed: choose **Add to library** or **Ignore**. Nothing is added until you do, a paper can only be cited once it is in your library, and its details always come from PubMed, not from the model. The search words go to PubMed, and the answer lists them; the model is told never to send sentences or unpublished results from your manuscript. PubMed covers medicine and the life sciences;
  - write reference notes for later use, when you ask for them. For example: "Explore the literature on sleep and memory in older adults, and suggest the most relevant papers with notes on why they matter here." A suggested paper then shows with its note: choose **Add with note**, **Add without note** or **Ignore**. It can also suggest a note on a reference you already have, an addition to the end of a note, or a change to a passage of one. Nothing is written until you accept it, added text starts with **From AI** and the date, and **Open note** takes you to it. To change a passage it has to read your notes, so that needs the setting below; adding doesn't, and the model is only told that a note exists, not what it says;
  - read your reference notes, only if you turn on **Let AI read my reference notes** in the chat's **⋯** menu. It is off until you do, for each document and on this computer. While it is on, the line under the message box says so. Turning it off also takes the notes it read out of what the chat sends from then on, though its earlier answers may still mention them;
  - propose edits to existing text, add new text (paragraphs, sections and subsections, lists, tables with captions and equations, with bold, italic and other formatting, citations from your library, cross-references and footnotes; for example a first draft in an empty manuscript), comment on passages, and reply in open comment threads.

  The panel shows each step as it happens, and the answer lists what it read, commented and replied. It takes at most 20 steps per answer, and is told how many it has left. If a step fails after others have run, what they did stays and the answer says it stopped early. Comments and replies are posted right away with the model as author and an **AI** badge; delete a thread you don't want. It never resolves or deletes threads. Author emails, ORCIDs and affiliations are never sent.
- **Models without tools.** Some models and endpoints, such as many small models on Ollama, can't use tools. With those, each message sends the manuscript's text with your question, and the chat asks for an answer and its edits in one go, without reading, commenting or replying.
- **Suggested edits.** An answer can propose several edits. Each shows under the answer and in the manuscript as an AI suggestion, with a plum dotted underline; right-click it in the text to see why, then **Change to …** or **Ignore**. Accept or ignore each one under the answer, or use **Accept all** (one undo reverts them) and **Ignore all**. Accepting or ignoring an edit in the text updates the chat too. SciDoc keeps an edit only if it quotes the text exactly and keeps every citation and equation, so accepting one never removes or moves them. Suggestions are never saved, shared with collaborators or exported.
- **Title and abstract.** The model can propose changes to the title and abstract too, or fill them in when they are empty. They are plain text, so their suggestions show under the field, the old text struck through and the new text, with **Accept** and **Ignore**, as well as in the chat marked **Title** or **Abstract**. Editing the field first drops a suggestion whose text you changed.
  - Edits whose text isn't in the manuscript are left out, and the answer says how many. The model is told at once, so it can read the text again and retry.
  - An edit whose text you changed before accepting it drops out of the text, and its card says **Dropped: the text it changes was edited**. In a reopened chat, edits still waiting say **Not in the text: from an earlier session**. Either way, your next message tells the model, once, so it can propose them again against the text as it is now.
  - The next message tells the model which edits you accepted or ignored.
  - An edit can add formatting, citations from your library, cross-references (such as to **Appendix B**) and footnotes to existing text, not only new words; the card shows the new text as it will read, and accepting it links them. A label or citation that doesn't exist is refused, and the model is told why.
  - New text the model adds shows as a **Suggested addition**: a preview where it would go, in the text and under the answer. Nothing is added until you accept it. Headings get their numbers when you accept them. The model can only cite references in your library and refer to figures, tables and sections that exist; anything else is refused and it is told why.
- **Quoting an answer.** Select part of an answer and click **Quote**, as in Claude: the passage goes above the box with room for your comment or question on it. Quote as many passages as you like, each with its own comment (or none), add anything else in the box, and send them together. The model gets each passage as a Markdown quote followed by your comment, and is told to answer each one; your message shows the quotes set apart. Remove a quote with its ×. Quotes stay with their chat, and a message that fails or is stopped comes back with them.
- **Add as comment** saves an answer as an AI comment on the selected text, so a note for co-authors outlives the chat.
- **AI threads.** Comments the model writes are ordinary comment threads, saved and shared with the manuscript and never exported. The author is the connection and model, such as "Claude (claude-opus-5-5)", and an **AI** badge marks each comment a model wrote. A comment can propose an edit, shown in the comment as the old text struck through and the new text, and in the manuscript as an AI suggestion; the comment records whether it was accepted or ignored, and accepting an edit resolves its thread.
- **@ai in a comment.** Select text, add a comment, and mention `@ai` with what you want, such as "@ai suggest a version of this paragraph that is clearer to the reader". Typing `@` offers `@ai` (Tab or Enter completes it), and the button becomes **Comment and ask AI**. The AI answers in the thread, not the chat, reading the commented passage and its section as they are now; when you ask for a change it proposes an edit you can accept in the comment, which can be a whole paragraph if you asked for one. `@ai` in a reply asks again, in any thread.
- **Replies.** Replying in an AI thread gets an answer from the same connection. To stop that for a thread, untick **AI answers replies**. Mention `@ai` in a reply to get an answer in any other thread, including your own. Each reply sends the thread, the commented passage as it is now, and its section; choose **Sees: the whole manuscript** to send everything. Replies can propose edits too, for example after "Rewrite it, please". A reply being written shows "… is replying" with **Stop**.
- **Chat history.** Each conversation is saved as it goes, in the workspace's `chats` folder, never in versions, `.scidoc` projects, live drafts or exports. **History** swaps the conversation for the list of this manuscript's chats, grouped by date (Today, Yesterday, Previous 7 days and so on) and searchable by title: open one to carry on (its edits still waiting in the text can be accepted or ignored there; after SciDoc is reloaded they are no longer suggestions), or delete it. **New chat** starts over and removes the current chat's remaining suggestions. **Stop** cancels an answer and puts your message back in the box; its suggestions are removed, and any comments or replies it already posted stay.
- **Panel width.** Drag the panel's left edge to make it wider or narrower, or focus the edge and use the arrow keys (Shift for bigger steps). Double-click the edge to reset it. The width is kept for next time.
- **Answers** show Markdown: headings, lists, quotes, code, tables, and bold, italic and links.
- **Dictation.** Press the microphone beside the box to speak instead of typing, then **✓** to stop, or use Ctrl+Alt+V for both, from anywhere in the document: it opens the chat if needed, and once the words are in, Enter sends them; the words appear at the cursor as you speak, to check and edit before you send them. **×** or Esc cancels and sends nothing. Recordings are never saved, and can be up to ten minutes long. See [Dictation](#dictation).
- **Cost.** Each message sends the conversation so far, exactly as before, followed by what is new; each step of an answer is a request of its own, logged separately. With Anthropic, the conversation is marked for prompt caching, so earlier messages cost about a tenth of the full price; other providers cache long repeated prompts on their own. Under the box, SciDoc estimates the tokens the next message sends before the model reads anything (what it reads comes on top), and warns when the conversation gets long for most models. Usage is logged as **Chat** in **AI → AI usage in this document**.

### Dictation

**AI → Dictation…** (or **⋯ → Dictation…** in the chat) chooses where your voice is turned into text:

- **On this computer.** SciDoc downloads a speech model from [Hugging Face](https://huggingface.co) once and runs it itself, so your voice never leaves the computer and dictation works offline. It suggests four of OpenAI's Whisper models, from **Whisper Tiny** (about 70 MB, fastest) to **Whisper Large v3 Turbo** (about 765 MB, most accurate, best with a graphics card). Any other Whisper or Moonshine model converted for transformers.js can be added by its Hugging Face name, such as `distil-whisper/distil-small.en` or a model fine-tuned for your language or field. SciDoc checks every file against the checksum Hugging Face publishes for it and refuses anything else. Models are kept in a `speech-models` folder beside `ai-connections.json`, never in a project; **Remove** deletes one. They run with WebGPU on a graphics card when there is one, and on the processor otherwise.
- **Through an AI connection.** OpenAI (`gpt-live-transcribe`, which streams, or `gpt-4o-mini-transcribe`, `gpt-4o-transcribe`, `whisper-1`), Google Gemini, or any OpenAI-compatible endpoint with a `/audio/transcriptions` API, such as Groq. That includes speech servers on this computer, such as [Speaches](https://speaches.ai), [LocalAI](https://localai.io) or whisper.cpp's server: add one as an OpenAI-compatible connection with its address, for example `http://localhost:8000/v1`, and it is marked **On this computer**. The recording goes to the provider, which may charge for it; Anthropic and Ollama have no speech-to-text API.

**Live words.** With `gpt-live-transcribe`, the audio streams to OpenAI as you speak and the words come back as they are recognised; SciDoc's server holds the connection, so the API key never reaches the page. With a model on this computer, SciDoc transcribes what you have said so far every couple of seconds, and fixes the text in stretches of about 20 seconds, cut at a pause; untick **Show the words as I speak** to transcribe once, when you stop, and spare the processor. Other connections transcribe when you stop. The box is locked while you dictate; **×** puts it back as it was.

Dictation follows the document's language unless you choose another, or let the model detect it. In the desktop app, SciDoc asks for the microphone the first time; on a Mac, allow it in **System Settings → Privacy & Security → Microphone**. Dictation through a connection is logged as **Dictation** in the usage log, priced per minute of audio (or per audio token for Gemini) from the price list; a model on this computer is free.

### What AI costs

Each answer shows how many tokens it used and about what it cost, and so does each AI reply in a comment thread. **AI → AI usage in this document** shows the document's total, the totals per provider and per model, and the recent requests.

- **Log.** Every request, including failed ones and retries, is logged in `ai-usage.json` beside the manuscript and saved in the project file. The log keeps token counts, model, connection, time, and cost, never any text.
- **Prices.** SciDoc estimates costs from [LiteLLM](https://github.com/BerriAI/litellm)'s community price list (MIT licence), which covers thousands of text models from OpenAI, Anthropic, Google, and many gateways, including cheaper rates for cached input. A copy ships with SciDoc, so prices work offline. **AI → AI connections → Update prices** downloads the latest list from GitHub; that is the only request SciDoc makes for prices, and it sends nothing about you or your documents.
- **Your own price.** For a model the list doesn't know, or a negotiated rate, enter the price per million input and output tokens on the connection. It takes precedence over the list. Without either, SciDoc logs the tokens but not the cost. Models on this computer count as free.
- **Refreshing the bundled copy.** Run `npm run prices` before a release.
- **Estimates.** Each cost uses the price set when the request was made, so later price changes don't rewrite the log. Your provider's bill is the final word.

On Anthropic's own API, requests to Claude Fable 5.2, Fable 5.1, Opus 5.5, Opus 5, or Sonnet 5.5 use server-side fallbacks: if the model declines a request, Anthropic retries it on another model.

## Edit in two windows

Save the manuscript, then choose **Edit together** at the top. Open the same live draft URL in a second browser window. The header shows the number of connected editors, and both windows share edits to the manuscript, metadata, citation style, and reference library.

SciDoc starts the live draft from the saved manuscript and persists collaborative changes in `live-draft.sqlite` inside the workspace. Reopen the live draft URL after restarting SciDoc to resume the draft. Choose **Save manuscript** in the live draft to update the saved snapshot and enable export. Normal editor sessions continue to open the saved snapshot. If a normal session has saved a newer snapshot, the version check protects it from an older live draft.

## Export a manuscript

SciDoc brings its own export tools: [Pandoc](https://pandoc.org/) and [Tectonic](https://tectonic-typesetting.github.io/). The desktop app includes them, ready to use offline. From source, `npm ci` (or `npm install`) downloads Pandoc 3.9.0.2 and Tectonic 0.17.0 for Windows (x64), macOS (Apple silicon and Intel), or Linux (x64 and arm64) from their official GitHub releases. It checks each one against a pinned SHA-256 and keeps them in `.tools/`, without changing anything else on the computer. It then exports a sample manuscript once, so Tectonic fetches the TeX packages PDF export uses; after that, exports work offline. It also installs LanguageTool and a Java runtime for spelling and grammar checking (see [Check spelling and grammar](#check-spelling-and-grammar)). The first install downloads about 360 MB, uses about 860 MB of disk, and takes a few minutes; later runs of `npm ci` reuse what is installed.

If the download fails, the editor still works; run `npm run tools` to try again. Set `SCIDOC_SKIP_TOOLS=1` before `npm ci` to skip the download and use Pandoc and Tectonic from PATH instead; SciDoc also falls back to PATH when `.tools/` has no copy, as on other platforms. A manuscript in a language other than English may need a few more TeX packages on its first PDF export, which Tectonic downloads then.

Open **File** and choose **Word (DOCX)**, **LaTeX (ZIP)**, or **PDF** under **Export**; SciDoc saves pending edits first. Figure paths must point to PNG or JPEG files inside the workspace. The LaTeX archive contains `main.tex`, `references.bib`, and its figures. Citations stay live in LaTeX: `main.tex` uses `\autocite` commands keyed to `references.bib` and prints the bibliography with BibLaTeX. Compile it from the extracted directory with Biber, for example `latexmk -pdf main.tex` or by uploading the archive to Overleaf. SciDoc turns reference IDs such as `doi:10.1234/abc` into BibTeX keys such as `doi_10_1234_abc`.

Word and PDF exports render citations and the bibliography with the citation style, and each in-text citation links to its bibliography entry. Word exports use SEQ fields for section and caption numbers and REF fields for cross-references. Update all fields in Word after moving sections, figures, tables, or equations. Word citation text remains fixed at export time.

The default style uses the manuscript's citation style and SciDoc's house style: a serif body (TeX Gyre Pagella in LaTeX and PDF, Palatino in Word) with sans-serif headings in SciDoc green, 11 pt text on A4, and a journal-style title block with authors, numbered affiliations, ORCID iDs, the corresponding author, and the abstract. Tables span the text width, with columns as wide as in the editor and a thin rule around every cell, a bold, shaded header row repeated on each page, and a bold label such as **Table 1.** before the caption, in Word, LaTeX, and PDF alike; merged cells carry over. In LaTeX a table whose cells hold lists or other blocks uses Pandoc's own table layout. A style's own `wordReference` or `latexTemplate` replaces the house style for that format. Custom LaTeX templates can read `scidoc-authors` (each with `name`, `marks`, and `orcid`), `scidoc-affiliations` (`number`, `name`), and `scidoc-correspondence`. File paths in a style are absolute or relative to the workspace, and an explicit CSL file takes precedence over the citation style.

### Styles

![Creating a style: its name, a journal's LaTeX files, and the look of fonts, spacing, paper and margins](images/styles.png)

A style sets how a manuscript looks in the editor and in exports. **File → Styles** lists the manuscript's styles and marks the one in use. Choose another to switch at once; the **Export** menu lists them too.

- **SciDoc default** is always there and can't be changed or deleted. Exports use the [house style](#export-a-manuscript), and the editor keeps its own look.
- **New style** starts as a copy of the default. Give it a name, change what you like, and choose **Create style**. The manuscript then uses it.
- **Import journal style** creates a style from the LaTeX files a journal or conference gives authors.
- **Edit** changes a style or its name. The editor shows your changes as you make them, but only **Save changes** keeps them; **Cancel** drops them. Editing a style doesn't switch to it.
- **Delete** asks first. If the style was in use, the manuscript goes back to the default.

SciDoc stores the styles in `profiles.json`, includes them in named versions, and packs them in the project file. If you had changed the default in an earlier version of SciDoc, those settings are now a style of their own, called **My style** unless you had renamed it.

### Set the look

Under **Look**, start from a preset (**Double-spaced submission**, **Classic LaTeX**, or **Modern sans**), or set the fonts, text size, line spacing, paper, margins, colors, and headings yourself.

Under **Headings**, each of the three levels has its own size, bold, italic, small caps, and position. An **Auto** size follows the text size. Main headings also set the look of the References and appendix headings. The title and authors are not affected.

The fonts are ones that exist in every format, so names differ slightly: Times is Times New Roman in Word and TeX Gyre Termes in LaTeX and PDF. Latin Modern is Cambria in Word, and the editor uses Cambria unless Latin Modern is installed. The editor approximates the page: it does not split it into pages, and lines may break elsewhere in exports. In narrow windows it uses smaller margins. In the installed app, the first PDF export in Latin Modern fetches its math font; without a connection, equations use Pagella's.

### Import a journal or conference style

Choose **File → Styles → Import journal style**, then the ZIP you downloaded, or its `.sty`, `.cls`, and `.bst` files.

- **PDF and LaTeX** use the original files, unchanged. They set the page, fonts, headings, numbering, captions, and references.
- **Word and the editor** can't run LaTeX, so they use the closest look. You can adjust it under **Look** without affecting PDF and LaTeX.

SciDoc then exports a sample paper and compares it with the files on their own: page size, margins, columns, fonts, headings, captions, and spacing. It says either that they match or what differs. **Check exports** repeats this after you change something.

**Which version of the paper?** lists the choices the journal's own files offer, such as a preprint or the final version of an accepted paper. SciDoc starts with those in the files' own example, and explains the common ones. Tick only what the journal asks for. When the files need exactly one of several options, such as a conference's tracks, SciDoc lists them together and starts with the first. Older styles, and some current ones such as ICLR's, mark the final version with a command instead of an option; SciDoc finds that too.

Import the full ZIP when you can. Its example paper shows which fonts and options go with the style, and SciDoc follows it.

A table too tall for one page continues on the next, with its header row repeated. In two-column styles it becomes several tables across both columns, marked "(continued)". After a PDF export, SciDoc warns you if anything still runs past the margin or off the page.

The check covers the look, not the rules: page limits, required checklists, and anonymity in your text are still yours to verify. SciDoc has been tried with NeurIPS 2026, IEEE conference (IEEEtran), and Elsevier (elsarticle). Styles with their own title commands, such as ICML's, aren't fully supported, and the check says so. PDF uses XeTeX with equivalent fonts, so line breaks can differ slightly from pdfLaTeX. The first check may need a connection to download LaTeX packages.

### Citations and templates

A style can also set the citation style of exports, a Word reference document, a LaTeX template, and a CSL file. A Word reference or LaTeX template replaces the look for the exports it covers. Without a `profiles.json`, SciDoc reads these fields from an `export-profile.json` in the workspace, as a style of its own:

```json
{
  "wordReference": "journal/reference.docx",
  "latexTemplate": "journal/submission.latex",
  "citationStyle": "ieee",
  "cslFile": "journal/submission.csl",
  "latexCitations": "natbib",
  "latexBibliographyStyle": "unsrtnat"
}
```

`latexCitations` chooses `biblatex` (the default) or `natbib` for the LaTeX archive. `latexBibliographyStyle` names the BibLaTeX style or BibTeX `.bst` file to use. Without it, SciDoc picks a style that matches the citation style, such as `vancouver`, `ieee`, `apa`, or `numeric-comp` for AMA. A custom CSL file maps to `numeric-comp` or `authoryear` (`unsrtnat` or `plainnat` with natbib).

Use a Pandoc-compatible template for LaTeX and PDF. The built-in style IDs are `apa`, `vancouver`, `american-medical-association`, `ieee`, `nature`, `american-chemical-society`, `elsevier-harvard`, `chicago-author-date`, and `modern-language-association`.

### Project files

Open **File** and use **Save project** to write a portable `.scidoc` file. SciDoc saves current edits first. When the browser grants a file handle, later saves also update that `.scidoc` file.

**Open project** checks the file's manifest and assets and opens it in a fresh local workspace while leaving the previous workspace on disk. Browsers without writable file handles download a new `.scidoc` copy on each save; replace the older file with that download before reopening it.

The project contains the saved manuscript, referenced figures and profile files, and named Git history. SciDoc also keeps a temporary recovery copy in the local workspace while you edit. If the window closes before you save, reopen the workspace and choose **Restore draft**. Recovery copies are separate from portable `.scidoc` files. See [the project file format](project-format.md).

## Save and compare named versions

The desktop app includes Git; from source, SciDoc uses the Git on your PATH. Choose **File → Version history**, enter a name, and choose **Create version**. SciDoc stores versions in `versions.git` inside the workspace. Each version captures the saved manuscript, references, citation style, referenced figures, and export profile files.

Choose **Compare** next to a version to compare it with the saved manuscript, or **Compare two versions…** to start from the two newest versions. The comparison opens full screen, like a code review:

![Two versions side by side, with removed words struck through in red and added words underlined in green](images/compare.png)

- Pick any two versions, or the current manuscript, in **From** and **To**, and swap them with the arrows between the lists.
- Read the changes **Side by side** or in **One column**. Changed paragraphs mark removed words with a strikethrough and added words with an underline, and every changed line carries a − or + marker, so the highlights don't rely on colour alone.
- Sections are marked as added, removed, moved (with their old and new numbers) or edited. A paragraph removed in one place and added in another is marked as moved, and a paragraph whose text is unchanged but whose formatting, figure or links changed says so.
- Unchanged paragraphs fold into a **Show N unchanged paragraphs** line and unchanged sections into one line, until you open them. **Show unchanged sections** opens all of them.
- The **What changed** list jumps to each changed section. The arrow buttons, or N and P, step from change to change.
- Changes to the title, abstract, language and authors (added, removed, reordered, or with new details) and to the reference library (added, removed, and edited fields) are shown in detail, as is a change of citation style.

The current manuscript means the last saved copy: save any edits you want included in the comparison.

Choose **Restore** next to a version to make it the saved manuscript again. The restore creates another Git commit and reopens the editor. Open live drafts must be reloaded after a restore.
