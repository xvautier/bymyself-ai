# bymyself.ai · Offline project memory

Use the [free vault](https://bymyself.ai/#downloads) to bring selected AI conversations and notes together on your computer. Open a project brief to see what changed and follow a citation to the original words.

| What to try | Where to start |
| --- | --- |
| **Project continuity · 0.9.0 beta** | [Choose a download](https://bymyself.ai/#downloads) for your system. Use the [v0.9.0 source](https://github.com/xvautier/bymyself-ai/tree/v0.9.0) for exact app code, build instructions and verification. |
| **Interactive guide** | [Try the fictional Orchard project](https://bymyself.ai/#project-briefs). Review a suggested note, ask a follow-up and check a handoff before copying. |
| **Optional Qwen setup** | [Read model requirements and installation steps](https://bymyself.ai/trust#models) for local classification and narrative drafts. Home works without model weights. |
| **Help and privacy** | [Read the privacy guide](https://bymyself.ai/trust) or [report a problem safely](https://bymyself.ai/trust#support). Use the fictional sample and keep real records private. |

This checkout maintains the public website. Earlier [device prototypes](device/README.md), [hardware designs](hardware/README.md) and [OS plans](docs/bymyself-os.md) are separate development materials. The public website offers software only.

## Use the current Bymyself vault

Choose **Explore sample dataset** on the opening screen. In Orchard, ask why the release moved, open the exact citation and follow up about the previous plan. The sample uses fictional messages and needs no passphrase or imported files.

## Self-hosted Server edition

Use BYMYSELF Server to collect authorized streams on a computer you control. Register a source for one context, ingest events, and grant people read or contribute access. The owner explicitly publishes open contexts. The desktop vault’s offline and encryption guarantees apply to its desktop editions. Server uses loopback HTTP, local SQLite storage, and an operator-configured HTTPS proxy for remote access. [Server 0.2.0 setup](https://github.com/xvautier/bymyself-ai/blob/server-v0.2.0/server/README.md) · [Connectors](https://github.com/xvautier/bymyself-ai/blob/server-v0.2.0/server/CONNECTORS.md)

## Build and install the native macOS app

Use the [release source](https://github.com/xvautier/bymyself-ai/tree/v0.9.0) for the steps below. This website branch retains historical app code.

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

## Linux desktop edition

The Linux edition lets you review local AI histories and suggested context folders in the **Dataset** tab. Select the portable browser edition on Windows unless the current release provides a native archive verified in Windows Sandbox. Select the sources you want to import, then save the encrypted vault to keep them. [Desktop usage and verification](desktop/README.md)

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

## Projects

On **Home**, review a suggestion, choose which conversations to include and verify the citations. Save your next step to compare future changes. Collect excerpts in a handoff and review the exact text before you decide to copy it. The app does not send text to an assistant.

Create a project in **Projects**. When you find a useful message in **Dataset**, choose **Add to project** to include the whole conversation. Open the project to review or remove its conversations. Save the encrypted vault to keep your changes in the portable and Ubuntu editions.

## Privacy

bymyself.ai stores its dataset and preferences in `index.html` inside its user-only Application Support folder. The file contains the encrypted records and the offline reader. Use **Show Vault Folder** to locate it. The vault uses AES-256-GCM with a per-vault salt and PBKDF2-SHA-256 (600,000 rounds). The app has no passphrase recovery service.

If you used the app under its previous name, open bymyself.ai and use your existing passphrase. The macOS app keeps its existing vault location and encryption format.

The signed macOS vault process uses the App Sandbox without incoming or outgoing network entitlements. It has read-only access to the standard conversation directories above and imports their contents when you run an import or refresh. It has no accounts, analytics, background imports, or cloud storage.

The published 0.9.0 desktop vault runs without automatic update requests. Visit the [website](https://bymyself.ai/#downloads) yourself to check for a release. The Linux launcher applies a kernel socket filter before starting Electron. Use the portable browser download on Windows while the native edition awaits Windows Sandbox verification. Opening an HTML vault uses your browser and its permissions. [Privacy guide](https://bymyself.ai/trust) · [App threat model](https://github.com/xvautier/bymyself-ai/blob/v0.9.0/docs/threat-model.md)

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

Open `site/index.html` locally to try the fictional demo. It uses bundled examples. Opening the demo requires neither your own files nor a network connection. The ZIP links lead to the published GitHub release.

Use `scripts/prepare-continuity-site` to bind the static download cards to reviewed vault and Server assets. Run `python3 -I scripts/test_vault_downloads.py` before packaging. The [website guide](docs/deploy-site.md) covers offline browser checks and release verification. See [release transparency](docs/release-transparency.md) and the [maintainer policy](CONTRIBUTING.md).
