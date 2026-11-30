# bymyself.ai

**You need a personal dataset.**

bymyself.ai is a free, MIT-licensed macOS app for keeping the professional context you build with AI. Scan folders you choose, then browse and search in the app or open the encrypted HTML index offline.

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
2. Choose **Full Import** and select one or more folders to scan for mixed transcripts and readable text files. For individual control, choose **Add Source**, select a transcript type, and use **Scan Folder** when you’re ready.
3. Search the imported interactions or open **Open HTML Index** to browse the same archive in a browser with Web Crypto support.

| Source | Folders and formats |
| --- | --- |
| Codex | `~/.codex/sessions` or `~/.codex/archived_sessions`, with local JSONL user and assistant messages |
| Claude Code | `~/.claude/projects` or a project subfolder, with local JSONL user and assistant text |
| Antigravity | The `brain` folder under `~/.gemini/antigravity`, `~/.gemini/antigravity-cli`, or `~/.gemini/antigravity-ide`, with documented local transcript logs. [Google Hooks documentation](https://antigravity.google/docs/hooks) |
| Transcript folder | TXT, Markdown, and recognized structured JSON or JSONL conversations |
| Full Import | The supported transcript and text formats above across the local folders you choose |

Full Import can scan a broad selection, such as your home folder, subject to macOS permissions. It recognizes the known local agent transcript folders within that selection. You can stop a bulk scan. Choose a folder again to renew its permission. Removing a source removes its imported records from the current vault. The original files are read-only.

## Prepare a share

Choose **Prepare to Share** from your unlocked dataset. Draft a one-time bid, monthly access, or a question with context for AI agents to work on. Monthly access starts at USD 19 as an editable proposed price. You can allow future updates and review each revised export before saving it.

Choose the records and inspect the text that would leave your vault. The draft removes source metadata and masks common identifiers. Review the listing and records for people, workplaces, and details someone might recognize before you approve the export.

`listing.json` contains the public-facing title, preview, and terms. `data.json` contains the reviewed text for recipients you approve. The Mac app writes both files to a private local draft folder. The portable app saves them through your browser. The files are plaintext exports you can review before uploading them elsewhere. A separate marketplace would handle posting, bids, payments, and agent answers.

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

bymyself.ai stores its dataset and preferences in `index.html` inside its user-only Application Support folder. The file contains the encrypted records and the offline reader. Use **Show Vault Folder** to locate it. New vaults use AES-256-GCM and derive their key from your passphrase with Argon2id using 64 MiB of memory, three passes, four lanes, and a random per-vault salt. Each save uses a fresh random nonce. The app has no passphrase recovery service. [Argon2id parameters](https://www.rfc-editor.org/rfc/rfc9106#section-4)

Older vaults stay in their existing location and unlock with their existing passphrase. Unlocking leaves the file untouched. The next successful save upgrades it to the new format using a fresh salt. On macOS, changes such as importing records or saving settings write to the vault automatically. Reopening the upgraded file requires a version that supports the new format. If you need to go back to an older version, keep a protected copy of the original file before saving changes. That copy retains the previous encryption settings.

The signed app uses the macOS App Sandbox without incoming or outgoing network entitlements. It has no accounts, analytics, background collection, or cloud service. The coffee button is the only external web link. In an unlocked vault, it asks before opening the configured Ko-fi or Buy Me a Coffee creator page in your browser. Continuing hides the button for one calendar month. The date is stored in your encrypted vault.

**Shift–Command–P** covers private content before sharing your screen. The automatic cover is on by default and reacts to detected display mirroring or app focus loss while your vault is open. Some macOS capture tools can still capture an uncovered window. The HTML reader locks when the browser reports that its page is hidden. Review [Apple’s window-sharing limitation](https://developer.apple.com/documentation/appkit/nswindow/sharingtype-swift.enum/none).

The scanner skips known cloud storage locations and dataless files. System backups, browser extensions, and sync tools you configure operate independently of bymyself.ai. See [verification and distribution](docs/release-app.md).

## Website

`site/` contains the landing page and opt-in release picker for [bymyself.ai](https://bymyself.ai/). Each release comes with a plain-language explanation, checksums, pinned GitHub source and comparison links, and a prompt you can copy into an AI assistant of your choice. The apps update only when you choose a new download yourself. [Release transparency](docs/release-transparency.md) · [Maintainer policy](CONTRIBUTING.md)
