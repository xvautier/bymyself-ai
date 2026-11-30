# bymyself.ai

**You need a personal dataset.**

bymyself.ai is a free, MIT-licensed app for keeping the professional context you build with AI. The judgment you develop at work has value. Choose material you have permission to retain, import it from local AI tools or transcript files, and search or organize it on your computer. The app prepares local drafts only. It has no marketplace, posting or payment service.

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

The Linux edition lets you review local AI histories and suggested context folders in the **Dataset** tab. Windows desktop packaging is paused while its OS network boundary is under development. Select the sources you want to import, then save the encrypted vault to keep them. [Desktop usage and verification](desktop/README.md)

## Portable edition for Windows, Linux, and macOS

Build the self-contained offline browser app and open the generated HTML file from your computer.

```sh
mkdir -p dist
python3 portable/build.py --output "$PWD/dist/BYMYSELF.ai.html"
node --test portable/core.test.mjs
```

The portable edition imports files you choose. **Full Import** detects mixed formats in a single selection. It uses the same encrypted vault format and saves an HTML index you can reopen offline. The browser and operating system control file permissions and screen capture. [Portable usage and verification](portable/README.md)

## Use your dataset

1. Create a vault with a long, unique passphrase. Keep the passphrase somewhere you can recover it.
2. When **Review Local Sources** opens, select the AI histories and folders you want to include, then choose **Import Selected**. macOS asks you to confirm read access for selected context folders.
3. Search the imported interactions or open **Open HTML Index** to browse the same archive in a browser with Web Crypto support.

bymyself.ai checks standard source locations at launch and offers new suggestions once the vault is open. This check finds paths and leaves conversation and document contents unread until you approve an import. Suggested folders include local Documents and Desktop. Select a connected AI source and choose **Refresh Conversations** to import new interactions. For exports and custom folders, use **Choose Folder** in the source picker, or **Full Import** to scan several folders for mixed transcripts and text files. Use an exported transcript for conversations available only in a web account.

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

## Local inference and the data map

Local inference is built in and works offline from the first run with no extra installs. It starts off. Open **Local Inference** and choose **Enable Local Inference** to tag the unlocked vault. This opens the full-screen map and shows tagging progress. The bundled CPU classifier uses a synthetic training corpus and returns up to three topic labels for each record. It leaves uncertain records untagged.

You can stop a run, turn inference off, or tag new records from the tab. The vault keeps the tags and your opt-in setting encrypted. In the portable app, save the encrypted vault to keep the results.

Drag to pan the map and use the wheel or zoom controls to move closer. Select a record to read the saved conversation it came from. The graph updates as tagging runs. **Pause** holds your place, and **Resume** picks up where you stopped. Your records and tagging stay on the device.

Use the minimap to jump around the graph and **Discover** to follow topics that appear together. Select a project marker to open its evidence panel.

## Projects and inference history

Create a project with a name and short description in **Projects**. Run local inference to suggest matches. The project's map panel lists matching conversations across the vault and shows which terms contributed to each suggested match. Open a conversation to read its saved messages.

Use **All conversations** in the evidence panel to search your vault and add missing evidence. Remove a match there or from the matching list. Each decision applies to the whole conversation and survives edits to the project description and later tagging runs. You can return a conversation to the model's decision at any time.

**Inference Log** shows each completed record evaluation, its timestamp, the input token count, and its tag and project results. Input tokens are occurrences of the terms the bundled classifier processes after its input limit and stop-word filtering. Project definitions, assignments, manual decisions, and history stay in the encrypted vault.

## Privacy

bymyself.ai stores its dataset and preferences in `index.html` inside its user-only Application Support folder. The file contains the encrypted records and the offline reader. Use **Show Vault Folder** to locate it. The vault uses AES-256-GCM with a per-vault salt and PBKDF2-SHA-256 (600,000 rounds). The app has no passphrase recovery service.

If you used the app under its previous name, open bymyself.ai and use your existing passphrase. The macOS app keeps its existing vault location and encryption format.

The signed macOS vault process uses the App Sandbox without incoming or outgoing network entitlements. It has read-only access to the standard conversation directories above and imports their contents when you run an import or refresh. It has no accounts, analytics, background imports, or cloud storage.

In 0.5.0 the app has no update request, donation handoff or online release link. Updates and donations are available on the public website. The native macOS build ships without a network helper. The Linux launcher applies a kernel socket filter before starting Electron. Windows desktop distribution is paused pending a verified OS network boundary. Opening an HTML vault uses your browser and its permissions. The published [privacy evidence](https://bymyself.ai/trust) and [threat model](docs/threat-model.md) explain the edition and version differences.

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
