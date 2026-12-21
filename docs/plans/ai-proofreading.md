# Plan: AI proofreading with any provider

Superseded (#98): **Chat with AI** replaced **Check with AI**, **Check manuscript with AI**, **Review with AI** and the AI suggestions panel. The chat's agent reads the manuscript with tools, proposes edits and additions as AI suggestions, and comments on passages; a new chat offers ready-made requests for proofreading, clarity and peer review. Connections, AI threads with replies, AI suggestions in the text and the usage log below still apply. This plan is kept as the record of the original design.

Status before that: all four phases were built: connections, checking a selection or section, checking the whole manuscript with an estimate, progress, and the AI suggestions panel, and AI review comments with replies, with a per-document log of each request's tokens and estimated cost (`ai-usage.json`, **AI → AI usage in this document**), priced from a bundled copy of LiteLLM's price list that **Update prices** can refresh. Each adapter uses the provider's own SDK (`@anthropic-ai/sdk`, `openai`, `@google/genai`) or Ollama's REST API, rather than the Vercel AI SDK. Anthropic suggests `claude-opus-5-5`; other providers suggest no model, and the user picks one from the provider's live list.

## Goal

An optional **AI check** that finds what LanguageTool misses, close to what Google Docs offers. That means agreement across words, wrong word forms and pronouns, awkward or ambiguous phrasing, and consistency within a section.

The user chooses the model, and SciDoc is not tied to any one provider:

- **Frontier labs:** Anthropic (Claude), OpenAI and Google (Gemini) natively.
- **Other hosted models:** any **OpenAI-compatible endpoint**. That covers Mistral, xAI, DeepSeek, OpenRouter, Groq, Together, Azure OpenAI, and self-hosted servers such as vLLM, LM Studio and llama.cpp.
- **Ollama** for models on this computer.

LanguageTool stays the always-on checker. The AI check runs only when the user asks.

## Principles

1. **Off until set up.** Nothing is sent anywhere until the user adds a connection and starts a check.
2. **The user always knows where text goes.** Every check names the connection and its host. Local connections (Ollama, `localhost`) are labelled "stays on this computer".
3. **API keys never reach the browser, the manuscript or the project.** They live in the operating system's credential store and are used only by SciDoc's local server.
4. **Send as little as possible.** Only the paragraphs being checked and the document language are sent. Citations, cross-references and maths are replaced with placeholders. References, comments, author details and other paragraphs are never sent.
5. **Suggestions, never silent edits.** Each AI suggestion is accepted or ignored one at a time, or all at once after review.

## Connections

A **connection** is a provider type, its settings and its secret:

| Provider type | Settings | Secret | Model list |
|---|---|---|---|
| Anthropic | model | API key | from the provider's models endpoint |
| OpenAI | model, optional organisation | API key | from the provider's models endpoint |
| Google Gemini | model | API key | from the provider's models endpoint |
| OpenAI-compatible | base URL, model, optional extra headers (for example Azure's `api-key` or an `api-version` query) | optional API key and secret header values | `GET {base}/models` when the server offers it, otherwise typed by hand |
| Ollama | base URL (default `http://localhost:11434`), model | none | `GET /api/tags`, the installed models |

- The user can save several connections and pick one as the default. For example, Claude for final passes and a local Ollama model for drafts.
- Model lists come from each provider when the dialog opens, so new models appear without a SciDoc update. Nothing is hard-coded except a suggested default per provider.
- **Test connection** sends a tiny request and reports success, or an error with the key removed from it.

## Storing keys securely

- **Credential store.** Secrets go into the operating system's credential store:
  - Windows Credential Manager
  - macOS Keychain
  - the Secret Service on Linux, used by GNOME Keyring and KWallet

  SciDoc uses `@napi-rs/keyring`, which ships prebuilt binaries, so no compiler is needed during `npm ci`. Entries are named `SciDoc AI: <connection id>`.
- **Environment variables.** `SCIDOC_ANTHROPIC_API_KEY`, `SCIDOC_OPENAI_API_KEY`, `SCIDOC_GEMINI_API_KEY`, and `SCIDOC_AI_<CONNECTION>_API_KEY` for a custom connection. They override the store, for machines without one (headless Linux, CI) and for people who manage secrets elsewhere. If neither is available, SciDoc says so instead of writing keys to a plain file.
- **Connection settings.** These hold no secrets. They are stored per user, outside every workspace: `%APPDATA%\SciDoc\ai-connections.json`, `~/Library/Application Support/SciDoc/ai-connections.json`, or `~/.config/scidoc/ai-connections.json`. They are therefore never part of a project file, version history or export.
- **Who can change secrets.** The server accepts writes only from SciDoc's own local address, using the same origin check as other writes. A saved key is never read back to the browser; the dialog shows only "Saved · ends in 4f2a" and offers **Replace** and **Remove**.
- **Logs and errors** never include keys or authorisation headers. Provider errors pass through a redaction step before reaching the browser or the console.

## Architecture

```
Browser (editor)                     SciDoc server (127.0.0.1)                  Provider
 Check with AI ─ POST /api/ai/check ─► builds prompt, picks adapter ─ HTTPS ─► Anthropic / OpenAI / Gemini /
 ◄──── suggestions (JSON) ────────────  validates JSON, maps to text            OpenAI-compatible / Ollama
```

- **`server/ai/`** holds one small adapter per provider type behind a shared interface:
  - `listModels()`
  - `check(paragraphs, language, options)`, which returns suggestions
  - `test()`
- **Requests go through the SciDoc server, never straight from the browser.** This keeps keys out of the page, avoids browser cross-origin limits on provider APIs, and puts timeouts, retries and redaction in one place.
- **Library choice (to decide).** Either the Vercel AI SDK (`ai` with `@ai-sdk/anthropic`, `@ai-sdk/openai`, `@ai-sdk/google`, `@ai-sdk/openai-compatible` and an Ollama provider), or hand-written adapters over `fetch`.
  - The AI SDK gives one structured-output call (`generateObject` with a Zod schema) across all of them, plus retries.
  - Hand-written adapters add no dependencies but must handle each provider's JSON mode. This is about 100 lines each.
  - **Recommendation: the AI SDK**, because structured output that works the same way everywhere is the hard part.

## The check

- **Scope.** The user checks the selection, the current section, or the whole manuscript, from:
  - Tools → **Check with AI**
  - the command palette
  - the right-click menu on a selection
- **Batches.** Text goes in batches of whole paragraphs, about 1,500 words each, with two requests at a time. A progress bar shows the batches and has **Cancel**.
- **Prompt.** It asks for a careful copy edit of a scientific manuscript:
  - in the document's language and variant (for example, British spelling in en-GB);
  - without changing meaning, numbers, units, technical terms or placeholders.

  Two levels:
  - **Grammar and spelling**, the default.
  - **Grammar, spelling and clarity**, which also suggests clearer phrasing.
- **Output.** A JSON array of `{ original, replacement, category, explanation }`. `original` must be an exact quote from the paragraph. SciDoc finds each quote in the text and drops any suggestion it can't find or that crosses a placeholder. Models are unreliable with character offsets but good at quoting, so matching by quote is more robust.
- **Validation.** Responses are checked with Zod. A malformed response is retried once, then reported.

## In the editor

- **Underlines.** AI suggestions get a third style, a purple dotted underline, so they are never confused with LanguageTool's red and blue.
- **Right-click** on one shows the explanation, the replacement, **Accept** and **Ignore**, and which connection suggested it.
- **AI suggestions panel**, beside Comments, lists every suggestion in document order with **Accept**, **Ignore**, **Accept all** and **Clear**.
- **When the text changes.** Suggestions follow edits. A suggestion disappears when the text it quotes changes, and it is never saved, shared with collaborators or exported.
- **Before a whole-manuscript check,** SciDoc shows the connection, the model, the number of words and batches, and for hosted providers a rough token count, then asks to continue.

## AI review comments

Beyond copy editing, the user can ask the model to review the content: for example "Critique the methods for rigour and reproducibility" or "Does the discussion follow from the results?". The model answers with **comments** anchored to the passages they are about, in the same comment threads people use, so the user can work through them, reply, resolve, or delete them.

- **Asking.** Tools → **Review with AI…** opens a small dialog with:
  - the request, in the user's own words, with a few examples to start from;
  - what to review: the selection, the current section, or the whole manuscript;
  - which connection to use.

  As with every AI request, it names the connection and its host before sending.
- **What is sent.** The request and the text to review. Placeholders become readable labels, such as the citation's first author and year, or "Figure 2", so the model can follow the argument. For a selection or section, the outline (headings) and the abstract are sent too, for context. References, other comments and author details are never sent.
- **The answer.** A JSON list of `{ quote, comment }`:
  - `quote` must be an exact passage from the text, found the same way as copy-edit suggestions;
  - a comment whose quote is not in the text is attached to the start of the section, with the quote shown.

  At most about 15 comments come back per request, so the review stays readable.
- **How AI comments look.** They are normal threads, with three differences:
  - the author is the connection and model, such as "Claude (claude-opus-5-5)";
  - a mark and an "AI" badge show they came from a model;
  - each records `ai: { connectionId, model }`.

  They are saved and shared like any comment, and never exported.
- **Conversation.** Replying in a thread the model started gets a reply from the same connection, unless the user has turned that off. The user can also ask the model in any thread with **Ask AI**. Each reply request sends:
  - the thread so far;
  - the commented passage as it is **now**;
  - the current text of its section, or the whole manuscript if the user chooses.

  So the model sees edits made since its comment. Replies are labelled while they are being written, and the user can stop them.
- **Collaboration.** Only the person who asks sends text. In a shared live session, other people see the AI comments and replies as they are added, and the AI never acts on its own.
- **Limits.** AI comments never change the manuscript text: suggested rewrites appear in the comment, for the user to apply.
- **Schema.** Threads and comments gain an optional `ai` field. Existing `comments.json` files stay valid.

## Settings UI

Tools → **AI connections…** opens a dialog:

- It lists connections, with each one's provider, model and host, and which one is the default.
- **Add connection** steps through:
  1. Choose the provider type.
  2. Enter the key, base URL and any extra headers, depending on the type.
  3. Pick a model from the provider's list.
  4. **Test connection**.
  5. **Save**.
- Each connection has **Edit**, **Test**, **Replace key**, **Remove** and **Make default**.
- One line explains where keys are kept, for example "Windows Credential Manager".

## Testing

- **A fake provider server** in the test suite answers in the OpenAI-compatible, Anthropic, Gemini and Ollama formats. The tests cover:
  - adding a connection of each type;
  - **Test connection**;
  - a check returning suggestions, with Accept and Ignore;
  - errors (401, 429 with retry, timeouts, malformed JSON).

  No real keys or network access are needed.
- **An in-memory credential store** in tests checks that a key is stored, never returned to the browser, redacted from errors, and overridden by environment variables.
- **Optional live checks** against real providers run only when their keys are present in the environment, never in CI by default.

## Delivery

Each phase is its own PR:

1. **Connections:** provider adapters, credential store, the settings dialog and **Test connection**.
2. **Checking:** checking a selection or section, underlines, and the right-click menu.
3. **Whole manuscript:** the suggestions panel, whole-manuscript checks with the estimate, cancel and progress.
4. **Review comments:** **Review with AI…**, AI-authored comment threads, and replies in those threads that see the current document.

## Decisions for you

For review comments (decided as proposed):

- Replying in an AI thread asks the model automatically, with a per-thread switch (**AI answers replies**); **Ask AI** works in any thread.
- A reply sends the passage's section by default; a per-thread choice sends the whole manuscript instead.


1. **Library:** the Vercel AI SDK (recommended) or hand-written adapters.
2. **What the AI may suggest by default:** grammar and spelling only (recommended), or clarity too.
3. **Fallback when there is no credential store:** environment variables only (recommended), or also an encrypted file protected by a passphrase the user types each session.
4. **Suggested default models** per provider, which users can change. I'd pick a fast, inexpensive model from each lab for proofreading and leave the larger ones as options.
