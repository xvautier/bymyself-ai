# bymyself.ai portable

bymyself.ai portable runs from a single local HTML file on Windows, Linux, or macOS in a browser with Web Crypto support for local files. It uses your existing browser. No web server, account, background process, or dependency download is required.

## Build and use

```sh
python3 portable/build.py --output dist/portable/bymyself.ai.html
node --test portable/core.test.mjs
```

Open the built `bymyself.ai.html` directly from your filesystem. Create a vault or open an existing `index.html`. Your browser grants access to the files you select. Choose a transcript format or use **Full Import** to recognize Codex, Claude Code, Gemini CLI, GitHub Copilot CLI, Antigravity, and generic transcripts among local TXT, Markdown, JSON, and JSONL files. Save the encrypted vault in a private local folder. Depending on your browser, you may need to choose a save location through the browser's download settings.

The header shows the installed version so you can compare it with the public release notes before choosing to replace your local file.

In **Interactions**, select **Spatial** to browse your vault as a three-dimensional deck. Select a side card or use the left and right arrow keys to move. Open the front card to read the full interaction. Search works in both views. Locking the vault clears both views and returns to the list.

Local inference is built into the portable app and works offline from the first run in your browser. It starts off. In **Local Inference**, choose **Enable Local Inference** to tag the records you have opened. bymyself.ai opens the data map in full screen when the browser allows it and adds tags as the local CPU model works. Drag to pan, use the zoom controls, or select a record to read the saved conversation. **Pause Tagging** keeps your current progress, and **Resume Tagging** continues from there. Stopping, closing the map, or locking the vault discards unfinished tag changes and keeps the completed evaluations in the log.

Open **Projects** to create or edit a name and description. Choose **Tag and Match Records** in **Local Inference** to find related conversations. Select a project in the map to see every matching conversation and the terms that contributed to each suggestion. You can open the saved messages, remove matches, or switch to **All conversations** to search for and add evidence yourself. Manual decisions take priority on later tagging runs, and you can return a conversation to the model's decision.

**Inference Log** lists completed evaluations and their input token counts. Choose **Save encrypted vault** to keep your projects, evidence decisions, tags, and history on disk.

Use **Prepare to share** to edit the listing, preview, question and selected records. **Preview exact export** shows the full recipient payload. Common identifiers and recognized secrets are masked. For consistent aliases, choose **De-identify with consistent aliases**, add names or project terms, and check the transformed text. Save your encrypted vault and select that copy to verify that you have the private correspondence table. Only your vault holds the table. Reopen the vault and use **My saved correspondence tables** to look up an alias. Context can still identify people, clients and projects.

Confirm that you have permission to share the reviewed material for the intended use. **Save encrypted share** creates `share.bymyself.json` with a separate recipient passphrase. Deliver the passphrase separately. A recipient can open the app offline and choose **Open an encrypted share** without creating a vault. **Advanced plaintext export** requires a separate acknowledgement. It saves `listing.json` or `data.json` as readable text in the selected location or Downloads. Anyone with access to those files or synced copies can read them.

The saved `index.html` uses the same vault format as the native Mac app and earlier Coompose releases. It contains a standalone offline reader. Open it directly to browse, or reopen it in bymyself.ai portable to import more. Select files again to grant the portable app read access.

## Privacy and release checks

bymyself.ai portable runs only when opened locally. Its content security policy blocks fetch, WebSocket connections and remotely loaded resources. The app uses no WebRTC or external navigation. The host browser can still make its own connections, and installed extensions may be able to read decrypted content. To keep the entire browser offline, disconnect the device before opening the portable app. Imported content is rendered as text. Data stays in browser memory until you save your AES-GCM encrypted index. Your browser and OS control directory access, screen recording, browser extensions, file provider downloads, and any synchronization of your save folder. The browser window locks when hidden and keeps an encrypted in-memory draft until the document is closed.

Before advertising a browser and operating system combination, open the built file on that system while disconnected. Create a vault, import test transcripts, confirm a duplicate import does not add duplicate rows, save and reopen the output with the passphrase, and confirm that a wrong passphrase fails. Verify the current build works with the site's actual download artifact and that the release notes disclose its browser-based protections. Native installers and operating-system sandbox guarantees require separate platform builds and verification.
