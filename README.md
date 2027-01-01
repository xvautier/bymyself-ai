# bymyself.ai

bymyself.ai helps you resume a project across AI tools. Import selected chats and notes into an encrypted vault on your computer. Home shows recent decisions, questions and your saved next step. Version 0.10.0 beta (Build 25) adds local project matching.

## Classify conversations by project

Select **Projects → Find related chats** on a project. Include a short description of what belongs and add any older names, abbreviations or distinctive phrases. Separate terms with commas or line breaks. Exclusion phrases prevent matching conversations from entering the review. A label such as Engineering does not assign a project.

- **Manual** finds the project name or terms without loading a model.
- **Assisted** ranks direct passages using your project profile and terms from previously included and excluded chats. Choose the local Qwen option to check candidates against the profile. Select a numbered source to verify its exact wording. Add or exclude a whole conversation, or leave it undecided. Apply the review to save it.
- **Automatic** requires Qwen and confirmation for each run. Only strong matches with multiple distinct supporting user messages, direct project evidence and an affirmative, untruncated model result qualify. Existing project choices are protected. Review the saved list afterward and remove any incorrect additions.

If a scan finds no text candidates, add an alias or enable **Check chats without a keyword match too**. A wide scan can take time. It sends up to three short candidate passages per eligible conversation to the model on this device. Model-only guesses may be wrong. They always require review. **Model Activity** shows actual prompts and raw replies. Yes, No and Maybe correspond to Related, Unrelated and Unsure. Evidence points rank text matches and are not probabilities.

After importing more files, start another scan. The app screens the current messages again and reuses saved model checks when the profile, options, selected passages and conversation fingerprint agree. Choose **Recheck unchanged chats with Qwen** after changing weights or to force a new evaluation. Prior project feedback changes term selection locally without retraining the model. Decisions, settings and compact checks stay in the encrypted vault. Saved HTML readers apply session-only choices. On portable and desktop editions, save the encrypted vault to keep changes.

The optional local **Read-only review** Mac build includes **Project matches**. It lets you preview an existing project or a temporary profile. Even Automatic mode only previews the proposed changes. The regular download is the editable app. Server users can take an authorized JSONL export and use the bundled blank portable app offline to choose project entries individually.

## Verify an answer

In the separate **Read-only review** on Mac, choose **Try a fictional review** to explore an example without opening your vault. For your own snapshot, enter your passphrase only in the app and choose **Unlock read-only**. **Ask & verify** starts in **All conversations**. Select a project to narrow the evidence. A **Review history** badge indicates that the recorded date is the date of the review. Follow the numbered link to inspect the highlighted passage.

The Mac Dataset keeps menu filters and the selected match across tabs for this session. Opening a topic or a shortcut starts a fresh search and sets the menus explicitly. Locking discards these settings. A review history can repeat an earlier decision. Matching later repetitions no longer count as fresh decisions when an earlier direct passage is available in scope. A genuine new confirmation still counts. An unanswered “Why?” may require reading the surrounding conversation.

## Find the original message

A message marked as user can be an imported Codex approval history quoting several speakers. In **Dataset**, combine **Role → User** with **Record type → Hide review histories** or type `role:user history:hide`. Try `history:only` to inspect the histories themselves. This recognizes specific Codex headers. Other pasted conversations can still contain quotations. Filters change the matching messages while the original conversation remains available for context. Keep one value for each filter. Conflicting values show no results until you remove the conflict or reset.

In **Classification → Current topics**, select a label to see the corresponding messages in Dataset. Current counts include corrections. Each message contributes once per assigned topic. Unclassified and Not evaluated are separate. The history counts every evaluation, including retries.

In the separate Mac **Read-only review**, the Overview links to filtered messages. **Ask & verify** searches across projects or within one project. Select a numbered source to inspect the original words. It cannot save, import or prepare a clipboard handoff. Model matching runs only when you explicitly start a Qwen scan. Lock to clear the snapshot. The regular Mac application still supports editing.

## Start with conversations you already have

- **From Home**, choose **All conversations → Choose conversations…** to combine recent unfiled chats. The chooser shows up to 120 recent conversations at a time. Nothing is preselected.
- **From a search**, ask about an exact phrase and open the numbered sources to verify it. Choose **Start project from results…** to review the unfiled conversations that provided those sources. Adding a conversation includes all its messages.
- **From Dataset**, choose a message and select **New project from chat…** to name and save a project in one step. A description is optional. In portable and desktop editions, save your encrypted vault. When a browser can only request a download, use **Check saved copy…** to compare the local file.
- In a project, narrow a question to the tool that recorded it, such as “What changed in Codex?” A later review that quotes an earlier decision does not automatically reinstate that decision. If an imported message is ambiguous, consult the full original in Dataset.

Use **Save your place** to mark today’s evidence and leave a next step. You can keep an exact passage with it. On return, use **Open highlighted source**. The encrypted checkpoint stores an identifier, offsets and a content change check. The link disappears if the source changes or leaves the project.

Select **Edit topics…** on a message to correct the classifier. Assign up to three topics or explicitly mark it Unclassified. These choices take precedence in search and the Data Map. They stay separate from model outputs, are retained in your encrypted vault and are skipped during later classification. **My corrections** shows your edits. Choose **Use model result** to undo an edit. The standalone HTML reader keeps edits only for the session.

Long batches now show an estimate based on recent performance. On Mac **Use less CPU** limits the number of concurrent classification workers to two. The estimate excludes paused time and adjusts when you change modes. The full call log stays available while the app displays a smaller page of calls. When consecutive completed classifications have the same label, the inspector tells you whether the exact prompts also match. It compares the actual model input after fitting and cleanup. The original records may differ. **Hold page** and **Follow latest** let you inspect earlier results without disrupting a run.

The separate read-only Mac review uses the normal vault unlock path. It closes its vault session before returning the in-memory snapshot. It never imports, writes a checkpoint, changes a label or copies a handoff. When launched with the local test runner, the user can explicitly return a report of counts and timings. The ordinary app has no automatic reporting.

## Try it with fictional conversations

Choose **Explore sample dataset**. No passphrase, files or installed model are needed.

1. Open **Orchard · Mobile release** on Home. Ask “Why did we move the release?” and then “What was the previous plan?” Open the numbered sources to see the exact Friday and Monday passages.
2. Review the suggested QA conversation. Expand the messages and include it only if it belongs in the project. Ask “What still needs testing?” Compare the evidence before and after accepting the suggestion.
3. Add useful excerpts from different answers to a handoff. Set a request for the next assistant or try one of the prompts. Review the selection, mask private terms and edit the draft. Approve the exact text before copying it. Nothing is sent to another app. Your clipboard may be readable by other software.
4. Save your place with a short next step. After importing new records, ask what changed since you last reviewed the project. Exit the sample to discard all sample changes.

In **Dataset**, search for **watering** to try the independent garden example. Classification includes the full fictional library and respects any manual topic corrections.

## Use Home with your own work

Import conversations from **Dataset**. On Mac, **Refresh sources** revisits connected locations. In the browser, import updated files and save the encrypted vault. Home proposes groups using workspace names, conversation paths and recurring topics. Review individual conversations before creating or extending a project. Dismissed suggestions can be restored. The existing **Projects** tab lets you correct membership.

Ask within a project, or choose **All conversations** to search eligible evidence across projects and tools. Try “What did we decide in Orchard from Codex?” or use a quoted phrase. Follow-ups inherit the previous subject where possible. The local search engine ranks original passages, distinguishes decisions from proposals and reports missing evidence. It can miss paraphrases and misunderstand quoted or ambiguous statements. Check the original speaker and surrounding messages before acting. Home runs without Qwen. The optional local model powers classification and narrative briefs separately.

Accepted projects, inclusion decisions, dismissed suggestion identifiers, review fingerprints and next steps travel inside the encrypted vault. Questions, answer text, pins and handoff drafts stay in memory. Locking clears them. A saved HTML reader makes temporary changes only. Server Home works within a single authorized context and keeps review choices in the browser session. The website uses fixed fictional data.

## Self-hosted Server edition

Use BYMYSELF Server to collect authorized streams on a computer you control. Register a source for one context, ingest events, and grant people read or contribute access. The owner explicitly publishes open contexts. The desktop vault’s offline and encryption guarantees apply to its desktop editions. Server uses loopback HTTP, local SQLite storage, and an operator-configured HTTPS proxy for remote access. [Server setup](server/README.md) · [Connectors](server/CONNECTORS.md)

## Build and install the native macOS app

Use macOS 14 or later, Xcode 16 or later, and Python 3. From the extracted source folder or your local checkout, run:

```sh
./install.sh
```

This builds on your Mac and installs an ad hoc–signed app in `~/Applications`. To replace an existing self-built installation, use `./install.sh --replace`. The script keeps a private backup of the previous app.

To run tests and build a universal archive without installing it:

```sh
swift test
BYMYSELF_UNIVERSAL=1 scripts/build-app
scripts/verify-app
open dist/bymyself.ai.app
```

The universal archive includes Apple Silicon and Intel builds. See [public release and verification](docs/release-app.md) for distribution.

## Desktop edition for Windows and Linux

The Linux edition lets you review local AI histories and suggested context folders in the **Dataset** tab. The Windows candidate requires Windows Sandbox and explicit local input and output folders. Native downloads require successful target verification. Select the sources you want to import, then save the encrypted vault to keep them. [Desktop usage and verification](desktop/README.md)

## Portable edition for Windows, Linux, and macOS

Build the self-contained offline browser app and open the generated HTML file from your computer.

```sh
mkdir -p dist
python3 portable/build.py --output "$PWD/dist/BYMYSELF.ai.html"
node --test portable/*.test.mjs
```

The portable edition imports files you choose. **Full Import** detects mixed formats in a single selection. It uses the same encrypted vault format and saves an HTML index you can reopen offline. The browser and operating system control file permissions and screen capture. [Portable usage and verification](portable/README.md)

## Use your dataset

1. Create a vault with a long, unique passphrase. Keep the passphrase somewhere you can recover it.
2. When **Review Local Sources** opens, select the AI histories and folders you want to include, then choose **Import Selected**. macOS asks you to confirm read access for selected context folders.
3. Search for a detail you remember. Choose a result and select **Open conversation** to read the surrounding messages. You can also open the saved `index.html` with your passphrase to search offline in a browser with Web Crypto support.

bymyself.ai checks standard source locations after you open your vault. This check finds paths and leaves conversation and document contents unread until you approve an import. Suggested folders include local Documents and Desktop. Select a connected AI source and choose **Refresh Conversations** to import new interactions. For exports and custom folders, use **Choose Folder** in the source picker, or **Full Import** to scan several folders for mixed transcripts and text files. Use an exported transcript for conversations available only in a web account.

| Source | Standard local conversation location on macOS |
| --- | --- |
| Codex | `~/.codex/sessions` or `~/.codex/archived_sessions`, with local JSONL user and assistant messages |
| Claude Code | `~/.claude/projects` or a project subfolder, with local JSONL user and assistant text |
| Gemini CLI | `~/.gemini/tmp/<project>/chats`, with local session transcripts |
| GitHub Copilot CLI | `~/.copilot/session-state/<session>/events.jsonl`, with local user and assistant messages |
| Antigravity | The `brain` folder under `~/.gemini/antigravity`, `~/.gemini/antigravity-cli`, or `~/.gemini/antigravity-ide`, with documented local transcript logs. [Google Hooks documentation](https://antigravity.google/docs/hooks) |

Full Import can scan a broad selection, such as your home folder, subject to macOS permissions. It recognizes the known local agent transcript folders within that selection. You can stop a bulk scan. Choose a folder again to renew its permission. Removing a source removes its imported records from the current vault. The original files are read-only.

## Prepare a share

Choose **Prepare to Share** from your unlocked dataset. Draft a one-time bid, monthly access, or a question with context for AI agents to work on. Monthly access starts at USD 19 as an editable proposed price. You can allow future updates and review each revised export before saving it.

Choose the records you have permission to disclose. Review the exact listing and message text, including names, recognizable incidents and technical details. Assisted redaction covers common identifiers and some credentials. Custom terms let you mark a person, employer or project. The optional alias mode uses consistent pseudonyms within the draft and saves the correspondence table inside your encrypted owner vault. The recipient file contains only the approved listing and records. Professional experience can be valuable even when the underlying messages contain material you must keep confidential.

The default export, `share.bymyself.json`, is a data-only encrypted package. Give the recipient a separate, unique passphrase by a channel you choose. They can open the package with **Open Encrypted Share** in a trusted local copy of the app. In the browser edition, save and verify the updated owner vault to retain the private correspondence table. The advanced plaintext option produces readable `listing.json` and `data.json`. Anyone with those files, including a backup or sync service, can read them.

## Classification

The built-in statistical classifier is available without a model file. **Start classification** checks the selected vault locally and can assign up to three topics. Its history includes unclassified messages. **Reclassify All** appends fresh evaluations. On Mac, newer statistical evaluations include a fingerprint of the input. If the source has changed, its original text can no longer be verified.

### Classify with the local language model

Use **Install model** for Qwen2.5 1.5B Instruct Q4_K_M (about 940 MiB). One model serves classification and narrative drafts. Installation is offline and never starts a classification run. The app loads it on demand, runs inference on the CPU, reuses the weights across the batch and unloads them at the end. A large vault can take a long time. Start with one interaction and review its result before classifying the rest.

- **Mac** — Open **Classification → Install model** or **Model Activity → Local LLM → Install model**. Builds with the model included install directly. Smaller builds ask for the verified local GGUF file. After verification, use **Try one**. The numbered **Classify** button runs the remaining messages. In the read-only sample, open **Model Activity → Use Qwen**.
- **Portable, Linux and Windows** — Open **Classification**, switch the classifier to **Local LLM**, use **Install model** to select the local file and then select **Classify one** or **Classify remaining**. Use **Model Activity** to inspect the live calls. Save the encrypted vault before closing the app.
- **Newly saved HTML readers** — After unlocking, expand **Classify with local LLM**. Check the selected message or all filtered results. These results are held only for this reader session.
- **Server** — Download the blank portable app from **Classify offline** and import an authorized JSONL export locally. The server never receives the weights or generated labels. The readable export is sensitive.

On Mac, the verified model lives in a private Application Support folder outside the vault. It remains installed across locks and restarts. Choose **Manage → Remove model…** to remove only the installed copy. **Use a file…** accommodates a different compatible local file without installing it. No uninstaller modifies the original file, vault or saved tags.

The browser can remember a read-only model file handle where supported. **Reconnect** renews permission when needed. When the UI says **Installed for this session**, lock or exit clears the selection. **Remove model** forgets the link. The original GGUF remains on disk.

Every Qwen topic classification call examines one record. The classifier extracts the latest user request from recognized Codex approval transcripts and removes known attachment and environment framing. A short follow-up can include an earlier question. A record containing only review metadata is marked **Skipped** with no model call and its existing tags are preserved. Very long messages retain their beginning and end with an omission marker. The original messages, search results and citations are unchanged.

Qwen scores the next tokens within a fixed set of ten topic names plus **Unclassified**. A response of just one or two tokens is normal. This restriction applies only to classification. Narrative text uses the usual free-text decoder. An invalid response leaves prior tags intact. A valid result replaces the current tags for that record. Earlier evaluations remain in encrypted history. The model can make mistakes. Review the result before relying on a topic.

Existing tags are never rewritten on upgrade. Use **Reclassify all** to run the improved classifier on previously tagged records. A statistical evaluation does not mark a message as processed by Qwen. **Pause**, **Resume**, and **Stop** are available for longer runs. A stop keeps completed Qwen evaluations and discards unfinished output. Successfully applied Qwen tags count toward progress in subsequent runs. Reclassifying with the statistical engine replaces those tags. Topic classification leaves project membership unchanged. Project matching is a separate action.

### Model Activity

The Mac shortcut is **Shift–Command–A**. The **Evaluations** pane shows completed classifications and skipped records. The activity list shows the result and a short excerpt from the fitted message. **Labels in this log** counts only completed, accepted Qwen classifications in the current log. The exact prompt identifies removed wrappers or shortened content. **Local LLM** shows topic, project matching and narrative calls. The browser and desktop renderer have a **Model Activity** button in the workspace and in the Narrative panel. Inspect each actual fitted prompt, live raw response, input and output token counts, and final status. Returning from the inspector leaves inference running.

Prompts and raw responses stay in session memory. Clear the activity log or lock the vault to remove them. Narrative text clears when closing a brief unless you choose to keep it until lock. Labels, engine identifiers and token counts can remain in the encrypted vault. File paths and raw model prompts are never added to the saved history. The sample is separate from your vault.

### Capture the macOS app

After unlocking or choosing the fictional sample, select **Screenshots… → Allow Screenshots**. For two minutes the window stays visible when you switch apps, including while screen sharing. Use **Shift–Command–4**, then **Space**, and click the window, or use **Shift–Command–5** for more options. Choose **End Screenshots** to restore protection early. **Shift–Command–P** ends capture mode and covers the window.

Screenshots are ordinary files outside the encrypted vault. Review the capture destination and the visible text before sharing. The app does not take a screenshot on your behalf.

## Projects

Create a project in **Projects**. When you find a useful message in **Dataset**, choose **Add to project** to include the whole conversation. Open the project to review or remove its conversations. Save the encrypted vault to keep your changes in the portable and Ubuntu editions.

Choose **Build Brief** to review the included conversations offline.

- **Highlights** selects up to 16 passages from across the project. Repeated wording appears once, with links to up to five occurrences.
- **Decision timeline** shows up to 150 groups of user decisions, directions and changes of plan, oldest first. Adjacent restatements share an entry. A decision made again after a reversal gets a separate entry. Dated events take priority, and undated messages appear separately when there is room.

Select any numbered **Source** to highlight its exact passage and read the surrounding messages. Labels use English wording rules. Check the wording in context, especially before treating a direction as a final decision. Assistant suggestions and questions stay out of the timeline. The app skips fenced code and sentences over 400 UTF-16 units.

Build again after importing or editing evidence. Each build reports new, changed, reused and removed messages. The app checks project membership and message fingerprints, reuses unchanged passage offsets and scores, and rebuilds the ordering and groups. Editing the project name or description triggers fresh scoring.

The encrypted vault can retain an optional index of record IDs, fingerprints, roles, passage offsets, labels and scores. It contains no extra copy of the conversation text. The Mac app saves the index automatically. Choose **Save encrypted vault** in the portable or desktop app to keep it across sessions. The standalone HTML reader can reuse a saved index and update it in memory. It leaves the file unchanged. Locking clears the open brief. All processing runs on your device without network access, model downloads or extra files.

### Discover across projects

In **Projects**, choose **Discover across projects**. All projects with saved conversations start selected. Review the selection, keep at least two, then choose **Analyze**. Use **Change projects** to narrow the comparison.

- **Shared knowledge** finds recurring terms and phrases in distinct passages from separate conversations across projects. Questions and assistant replies can contribute. Filing a conversation under multiple projects or copying the same evidence cannot establish a connection on its own.
- **Expertise signals** looks for first-person accounts of completed work in user messages from at least two projects. For example, installing a system in one project and repairing it in another can surface together. Assistant replies, team reports and requests alone do not establish personal experience.

Select a topic and follow any numbered **Source** to read the highlighted passage in context. The project and conversation counts on each topic describe its cited examples. Each view shows up to 16 topics with up to six examples per topic. English wording rules can miss paraphrases, overlook relevant work or misinterpret a quote. Review the examples before drawing conclusions about expertise.

Discovery scans the selected conversations on demand. It respects manual exclusions and runs without classification, a language model or a network connection. Results stay in memory while the view is open. The analysis neither edits the projects nor adds a profile to the vault or its exports.

Try **Explore sample dataset → Dataset → Discover** to compare three fictional garden projects. Soil moisture appears in discussion, while drip irrigation also appears in first-person reports of completed work.

### Optional offline narrative

Open **Projects → Build Brief → Narrative**. Choose **Install model** if needed, then **Generate draft** on Mac or **Generate narrative** in the browser. The file may be extensionless. Use a fully downloaded, trusted file on local storage. Allow about 940 MiB for the file and additional working memory during generation. The CPU inference code ships with the app. The app never downloads weights or connects to an inference service. Highlights and the decision timeline work without a model.

The draft covers selected passages, up to three short paragraphs. The app prepares each paragraph from a separate set of evidence and binds the original citations to that set. Follow the numbered sources to see the exact supporting passages and their speakers. The model can still omit facts, misinterpret a reversal or introduce unsupported wording. Verify important claims against those passages.

Generation is optional and runs on demand. Cancel it or switch back to the other views at any time. The app releases the model after generation. Closing the brief or locking clears the draft and the file selection. The vault, shared exports and brief index contain neither generated text nor model paths. Save the vault with this version to use Narrative in the standalone HTML reader. Browser inference requires WebAssembly SIMD support. Use the installed link or choose a local file.

## Privacy

bymyself.ai stores its dataset and preferences in `index.html` inside its user-only Application Support folder. The file contains the encrypted records and the offline reader. Use **Show Vault Folder** to locate it. The vault uses AES-256-GCM with a per-vault salt and PBKDF2-SHA-256 (600,000 rounds). The app has no passphrase recovery service.

If you used the app under its previous name, open bymyself.ai and use your existing passphrase. The macOS app keeps its existing vault location and encryption format.

The signed macOS vault process uses the App Sandbox without incoming or outgoing network entitlements. It has read-only access to the standard conversation directories above and imports their contents when you run an import or refresh. It has no accounts, analytics, background imports, or cloud storage.

This vault build has no update request, donation handoff or online release link. Visit the public website to check for new releases. The native macOS build ships without a network helper. The Linux launcher applies a kernel socket filter before starting Electron. Windows desktop distribution requires a verified Windows Sandbox launch. Opening an HTML vault uses your browser and its permissions. The published [privacy evidence](https://bymyself.ai/trust) and [threat model](docs/threat-model.md) explain the edition and version differences.

**Shift–Command–P** covers private content before sharing your screen. The automatic cover is on by default and reacts to detected display mirroring or app focus loss while your vault is open. Some macOS capture tools can still capture an uncovered window. The HTML reader locks when the browser reports that its page is hidden. Review [Apple’s window-sharing limitation](https://developer.apple.com/documentation/appkit/nswindow/sharingtype-swift.enum/none).

The scanner skips known cloud storage locations and dataless files. System backups, browser extensions, and sync tools you configure operate independently of bymyself.ai. See [verification and distribution](docs/release-app.md).

## Back up the whole vault as encrypted data

From a trusted source checkout on macOS or Linux, use Python 3 and a private directory you own on local storage. Save any pending changes to the encrypted vault first. The following commands create new files. Replace the paths with your own.

```sh
scripts/vault-backup extract /path/to/index.html /private/folder/owner-backup.json
scripts/vault-backup restore /private/folder/owner-backup.json /private/folder/restored.html
```

The JSON holds the original v1 salt and sealed vault contents. It contains no HTML reader. Restore wraps the ciphertext in the reader bundled with your checkout. Both commands check the envelope's structure without a passphrase. Open the restored file locally with the original passphrase to authenticate it and check your records before relying on the backup. A damaged or substituted vault can pass the structural check. Keep a trusted record of which backup you chose.

An owner backup includes the entire saved dataset, source information, preferences and private alias correspondence tables inside its encryption. Keep it for yourself. Use **Prepare to Share** to make a reviewed recipient package. The utility accepts regular files up to 96 MiB and creates private files with mode `0600` on a POSIX filesystem supporting hard links. Existing destinations are preserved. Backup software and cloud synchronization follow the policies of the directory you choose.

## Website

`site/` contains the [bymyself.ai](https://bymyself.ai/) website. Open `site/index.html` locally to try Orchard without importing any files. The source snapshot includes the website as it stood before packaging. The live release website and checksums are prepared separately from the verified artifacts. [Release transparency](docs/release-transparency.md) · [Maintainer policy](CONTRIBUTING.md)
