# bymyself.ai

bymyself.ai is a free, open-source app for finding answers in your past AI conversations. Import the chats and notes you choose into an encrypted vault on your computer. Search across tools, read a message in context, and collect related conversations in a project.

Choose **Explore sample dataset** on the opening screen to try it. Search for **watering**, choose a message, and use **Open conversation** to read the community garden’s plan. The sample uses fictional messages and needs no passphrase or imported files.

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

Open **Classification** and choose **Start classification** to run the built-in classifier on your device. The history shows each result as it arrives, with the source interaction, timestamp, input token count, and up to three topic tags. Records with no confident match appear as **Unclassified**.

Use **Pause**, **Resume**, or **Stop** to control a run. Use **Classify new records** after importing more data. The vault keeps tags and completed evaluations encrypted. Save the encrypted vault to keep changes in the browser edition.

### Inspect model activity on macOS

Choose **Model Activity** or press **Shift–Command–A**. Switch back with **Back**. You can inspect the current run without closing its project brief. To try it without opening a vault, choose **Explore sample dataset → Model Activity → Classify sample**.

- **Classifier** shows each evaluation from the statistical topic tagger, including unclassified results. Select an event to see the tags, counted terms, matching vocabulary and the source text used. The tagger reads at most 12,288 UTF-8 bytes. If a message has changed, a fingerprint check prevents showing it as the original input. Use **Reclassify All** to append fresh evaluations for an older vault. Previously saved tags stay intact if you stop the job before the final save.
- **Local LLM** shows each generation and its individual model passes. Open **Build Brief → Narrative**, select a supported local model and generate a draft. While it runs, open **Model Activity** to read the exact fitted prompts and raw responses, including token counts, before the app checks the draft. Topic classification uses the built-in tagger even when you have selected a language model.
- The language model log lives in memory. Closing the brief or unloading clears the prompt and response text by default. To keep it across briefs, enable **Keep text until lock** before closing. Turning it off clears finished text. **Clear** removes completed calls. Locking or changing the source records or project evidence clears the log. The fictional sample uses separate session data.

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

Try **Explore sample dataset → Discover across projects** to compare three fictional garden projects. Soil moisture appears in discussion, while drip irrigation also appears in first-person reports of completed work.

### Optional offline narrative

Open **Projects → Build Brief → Narrative**. Choose an existing **Qwen2.5 1.5B Instruct Q4_K_M** model in GGUF v3 format, then choose **Generate**. The file may be extensionless. Use a fully downloaded, trusted file on local storage. Allow about 940 MiB for the file and additional working memory during generation. The CPU inference code ships with the app. The app never downloads weights or connects to an inference service. Highlights and the decision timeline work without a model.

The draft covers selected passages, up to three short paragraphs. The app prepares each paragraph from a separate set of evidence and binds the original citations to that set. Follow the numbered sources to see the exact supporting passages and their speakers. The model can still omit facts, misinterpret a reversal or introduce unsupported wording. Verify important claims against those passages.

Generation is optional and runs on demand. Cancel it or switch back to the other views at any time. The app releases the model after generation. Closing the brief or locking clears the draft and the file selection. The vault, shared exports and brief index contain neither generated text nor model paths. Save the vault with this version to use Narrative in the standalone HTML reader. In the browser, choose a local file each time and use a browser with WebAssembly SIMD support.

## Privacy

bymyself.ai stores its dataset and preferences in `index.html` inside its user-only Application Support folder. The file contains the encrypted records and the offline reader. Use **Show Vault Folder** to locate it. The vault uses AES-256-GCM with a per-vault salt and PBKDF2-SHA-256 (600,000 rounds). The app has no passphrase recovery service.

If you used the app under its previous name, open bymyself.ai and use your existing passphrase. The macOS app keeps its existing vault location and encryption format.

The signed macOS vault process uses the App Sandbox without incoming or outgoing network entitlements. It has read-only access to the standard conversation directories above and imports their contents when you run an import or refresh. It has no accounts, analytics, background imports, or cloud storage.

This vault build has no update request, donation handoff or online release link. Updates and donations are available on the public website. The native macOS build ships without a network helper. The Linux launcher applies a kernel socket filter before starting Electron. Windows desktop distribution requires a verified Windows Sandbox launch. Opening an HTML vault uses your browser and its permissions. The published [privacy evidence](https://bymyself.ai/trust) and [threat model](docs/threat-model.md) explain the edition and version differences.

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

`site/` contains the landing page and opt-in release picker for [bymyself.ai](https://bymyself.ai/). Each release comes with a plain-language explanation, checksums, pinned GitHub source and comparison links, and a prompt you can copy into an AI assistant of your choice. Visit the website yourself for updates. [Release transparency](docs/release-transparency.md) · [Maintainer policy](CONTRIBUTING.md)
