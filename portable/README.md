# bymyself.ai portable

bymyself.ai portable runs from a single local HTML file on Windows, Linux, or macOS in a browser with Web Crypto support for local files. It uses your existing browser. No web server, account, background process, or dependency download is required.

## Build and use

```sh
python3 portable/build.py --output dist/portable/bymyself.ai.html
node --test portable/core.test.mjs
```

Open the built `bymyself.ai.html` directly from your filesystem. Create a vault or open an existing `index.html`. Choose a transcript format or use **Full Import** to automatically recognize Codex, Claude Code, Antigravity, and generic transcripts among the local TXT, Markdown, JSON, and JSONL files you select. Save the encrypted vault in a private local folder. Depending on your browser, you may need to choose a save location through the browser's download settings.

The header shows the installed version so you can compare it with the public release notes before choosing to replace your local file.

In **Interactions**, select **Spatial** to browse your vault as a three-dimensional deck. Select a side card or use the left and right arrow keys to move. Open the front card to read the full interaction. Search works in both views. Locking the vault clears both views and returns to the list.

Local inference is built into the portable app and works offline from the first run in your browser. It starts off. In **Local Inference**, choose **Enable Local Inference** to tag the records you have opened. bymyself.ai opens the data map in full screen when the browser allows it and adds tags as the local CPU model works. Drag to pan, use the zoom controls, or select a record to read the saved conversation. **Pause Tagging** keeps your current progress, and **Resume Tagging** continues from there. Stopping, closing the map, or locking the vault discards unfinished tag changes and keeps the completed evaluations in the log.

Open **Projects** to create or edit a name and description. Choose **Tag and Match Records** in **Local Inference** to find related conversations. Select a project in the map to see every matching conversation and the terms that contributed to each suggestion. You can open the saved messages, remove matches, or switch to **All conversations** to search for and add evidence yourself. Manual decisions take priority on later tagging runs, and you can return a conversation to the model's decision.

**Inference Log** lists completed evaluations and their input token counts. Choose **Save encrypted vault** to keep your projects, evidence decisions, tags, and history on disk.

Use **Prepare to share** to draft a listing for one-time bids, monthly access, or a question. Choose the exact records and edit their text after common identifier replacement. Review the public preview and the edited text before saving `listing.json` and `data.json` separately. The listing is the public-facing draft. The reviewed records are for people you approve. You can offer later updates and review each new version yourself. The browser saves these drafts as plain JSON on your device.

The saved `index.html` uses the same AES-256-GCM and Argon2id vault format as the desktop apps. It contains a standalone offline reader that opens in a current browser with Web Crypto and WebAssembly. Older vaults open with their existing passphrase and upgrade when you choose **Save encrypted vault**. Keep a protected copy of the original file if you need to reopen it in an earlier version. To import more, open the vault in bymyself.ai portable and select the files you want to grant access to.

## Privacy and release checks

bymyself.ai portable runs only when opened locally. Its content security policy prohibits network requests and permits the specific embedded script and style by hash. Imported content is rendered as text. Data stays in browser memory until you save your AES-GCM encrypted index. Your browser and OS control directory access, screen recording, browser extensions, file provider downloads, and any synchronization of your save folder. The browser window locks when hidden and keeps an encrypted in-memory draft until the document is closed.

Before advertising a browser and operating system combination, open the built file on that system while disconnected. Create a vault, import test transcripts, confirm a duplicate import does not add duplicate rows, save and reopen the output with the passphrase, and confirm that a wrong passphrase fails. Verify the current build works with the site's actual download artifact and that the release notes disclose its browser-based protections. Native installers and operating-system sandbox guarantees require separate platform builds and verification.
