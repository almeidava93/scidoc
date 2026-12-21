# SciDoc privacy policy

SciDoc is a local manuscript editor. You can write, save and version a manuscript without a SciDoc account. The editor and its workspace service communicate on the same computer. SciDoc does not include an analytics service.

## Data on this computer

The working directory holds the manuscript, references, figures, comments, journal profiles, named Git versions, recovery data and live drafts. The desktop profile also stores preferences, dictionary entries, the comment author, file locations, AI connection and dictation settings, and any speech models you download. API keys and secret header values use the operating system credential store or environment variables. The [desktop guide](https://github.com/almeidava93/scidoc/blob/main/docs/desktop.md) explains where to find the profile.

A portable `.scidoc` file is a ZIP archive. It can include **earlier manuscript versions, comments and AI usage records**, including the connection name, provider, host, model, timestamps, token counts and estimated costs. The usage log does not contain prompt or response text. Chat history stays in the open window, but comments, replies and accepted edits can become part of the project. Review the [project format](https://github.com/almeidava93/scidoc/blob/main/docs/project-format.md) before sharing. Anyone with access to the file can inspect its contents.

## When SciDoc connects to other systems

Remote services can receive ordinary request information, including your IP address and the time of the request. Their policies and any agreement you have with them govern their handling of requests.

| Feature | What leaves the computer |
| --- | --- |
| Reference lookups | The DOI goes to Crossref and, if needed, Crosscite. PubMed lookups go to NCBI. Preprint searches go to arXiv and, for bioRxiv and medRxiv, to Europe PMC (EMBL-EBI). A webpage or report lookup requests the supplied URL and may follow redirects or retrieve WHO repository metadata. Avoid entering private URLs or access tokens. |
| AI connections | Listing models or testing a connection contacts the selected endpoint with the credentials configured for it. AI actions send instructions and relevant material, which can include the entire manuscript text, title, abstract, selection, conversation and open comment threads. A chat tool can request additional manuscript text. Check the endpoint, scope and provider terms before processing unpublished or sensitive material. |
| Dictation | While you dictate in the AI chat, the microphone records into memory; recordings are never saved. With a speech model on this computer, the audio never leaves it. With an AI connection, the recording (16 kHz audio) and the chosen language go to that connection's endpoint when you stop; with a live model such as gpt-live-transcribe, the audio (24 kHz) streams to it through SciDoc's server while you speak. Downloading a speech model contacts Hugging Face for the model's files and checksums; it sends nothing about you or your documents. |
| Language checks | Harper and the optional bundled LanguageTool check text locally. If you configure an external LanguageTool server, it receives text and the selected language for checks, including as you type when checking is enabled. |
| Downloads | Installing or repairing multilingual proofreading downloads LanguageTool and Java. PDF export can fetch missing TeX resources from Tectonic's package servers. Updating AI prices downloads a price list from GitHub. These downloads do not require uploading a manuscript. |
| App updates | Official release builds with in-app updates check GitHub for a new version after startup. Download and restart require confirmation. Unsigned preview builds do not automatically check for updates. |
| External links | Opening a link launches your browser, which contacts the destination under its own settings. |

See the policies of [GitHub](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement), [Crossref](https://www.crossref.org/privacy/), [NLM](https://www.nlm.nih.gov/web_policies.html), [arXiv](https://info.arxiv.org/help/policies/privacy_policy.html), [Europe PMC](https://www.ebi.ac.uk/data-protection/), [WHO](https://www.who.int/about/policies/privacy), [LanguageTool](https://languagetool.org/legal/privacy), [OpenAI](https://openai.com/policies/privacy-policy/), [Anthropic](https://www.anthropic.com/legal/privacy), [Google](https://policies.google.com/privacy) and [Hugging Face](https://huggingface.co/privacy). For custom endpoints, consult the operator of that endpoint.

## Control and removal

You can avoid external AI calls by leaving AI disconnected. Remove unwanted connections in **AI → AI connections** and remove any corresponding environment variables separately. Remove downloaded speech models in **AI → Dictation**. To erase local working data, back up anything you want to keep, quit SciDoc, then remove the relevant profile and any portable copies you no longer need. Uninstalling the app alone can leave data behind. Deleting local data does not delete information already sent to a provider or shared with someone else.

For questions about the app, use the [project issue tracker](https://github.com/almeidava93/scidoc/issues). Issues are public. Do not include confidential text, real project files or credentials.
