# bymyself.ai portable

bymyself.ai portable runs from a single local HTML file on Windows, Linux, or macOS in a browser with Web Crypto support for local files. It uses your existing browser. No web server, account, background process, or dependency download is required.

## Build and use

```sh
python3 portable/build.py --output dist/portable/bymyself.ai.html
node --test portable/*.test.mjs
```

Open the built `bymyself.ai.html` directly from your filesystem. Choose **Explore sample dataset** for the fictional Orchard project. Ask why the release moved, follow a numbered citation and review the suggested QA note. In **Dataset**, search for watering to explore the garden conversations. **Exit sample** returns you to vault setup. If you already have a locked session, you can resume it there.

Create a vault or open an existing `index.html` to work with your own files. Your browser grants access to the files you select. The default **Full Import** recognizes Codex, Claude Code, Gemini CLI, GitHub Copilot CLI, Antigravity, and generic transcripts among local TXT, Markdown, JSON, and JSONL files. Save the encrypted vault in a private local folder. Depending on your browser, you may need to choose a save location through the browser's download settings.

The header shows the installed version so you can compare it with the public release notes before choosing to replace your local file.

In **Dataset**, search **Interactions** by message text, source, file, role, tag, or project. Select a message and choose **Open conversation** to read the messages around it. Long conversations open on the page containing the selected message. When your vault has projects, **Add to project** files the whole conversation in the project you choose. Choose **Spatial** to browse the same results as a deck. Select a side card or use the left and right arrow keys to move. Locking the vault clears its messages and returns to the list.

### Find related chats

Select a project in **Projects**. Choose **Find related chats**. Add related terms and exclusions. Manual matches your terms. Assisted can ask local Qwen to review candidate passages. Try the wider scan for chats without a keyword match. Each source opens the original text. Review the entire chat before including it. Automatic adds only strong, corroborated matches after you confirm that run. Your past inclusions and exclusions remain protected. Use **Model Activity** to inspect prompts and replies. Save your encrypted vault after applying a review. The standalone reader can test project choices for this session only. [Project matching guide](../README.md#classify-conversations-by-project)

### Pick up a project

**Home** works with no model installed. Select a project or **All conversations**, ask a question and follow up about a previous plan, a reason or the next step. On a narrow screen, choose **Switch project** to see projects and suggestions. Approve only the conversations you want. Pin evidence across answers with **Add to handoff**. Review and edit the exact draft before copying. No assistant receives anything from the app. Check for private information yourself. Your system may synchronize the clipboard.

Choose **Save your place** to compare future imports with the current project and record a next step. Choose **Save encrypted vault** to keep the new review point and project decisions. The reader in the saved file is session-only. Open the file through the full app to save further changes. For a changed note or a message with a stable provider ID, compare both versions. **Keep stored** ignores the incoming edit. **Use new version** preserves the review point and manual conversation choices, clears obsolete classification results and counts the change as an edit. **Keep both** adds a separate record. **Cancel import** abandons the whole batch. Messages without stable IDs and older conversations without a saved match can still arrive as new. Missing files never trigger deletion. Review the source and date when versions disagree.

### Corrections and returning to work

Select a message in **Dataset** and use **Edit topics…** to keep up to three topics, or mark it Unclassified. Work saved with this version can be filtered by **My corrections**. The display and search use your choices. Neither classifier overwrites them. Keep or restore the original model results using the topic editor. Corrected topics never cause automatic filing. Replacing the source text clears old classifications and corrections.

When saving your place on Home, choose an optional exact passage. A future change to the underlying message or removal from the project invalidates its link. Keep a backup before opening a vault in an older version that does not recognize these fields.

### Optional local language model

One model selection works across classification and narrative generation. Where supported, the browser remembers a read-only file handle and may request **Reconnect**. Session-only installations, including the isolated desktop renderer, clear on lock or exit. **Remove model** forgets the local link without deleting the original model.

Choose **Classification → Local LLM → Install model** and select a fully downloaded Qwen2.5 1.5B Instruct Q4_K_M GGUF file. **Classify one** tries the first remaining message. **Classify remaining** processes records that still need a Qwen label, including ones previously checked only with the built-in tagger. **Reclassify all** replaces applied labels on valid responses. Invalid responses preserve existing tags.

Open **Model Activity** for live topic labels, message excerpts and counts, plus the actual prompts and replies. Qwen can return one known topic or Unclassified. Recognized Codex review transcripts are reduced to the relevant user request before fitting. A missing request is skipped and a long message keeps both ends. This changes only model input. Open **Reclassify all** to replace earlier results. Input may be shortened to fit the context. The model is loaded once per batch. Pause, resume or stop at any time. Keep the app open and save the encrypted vault to retain completed tags. New HTML readers can classify selected or filtered messages temporarily after unlock. The prompt log is memory-only and clears on lock.

Choose **Start classification** in **Classification** to run the offline classifier. **Classification history** updates as each group of records is processed and shows the source text, tags, and input token counts. Records with no confident match appear as **Unclassified**. Use **Pause**, **Resume**, or **Stop** to control the run. Stopping or locking the vault discards unfinished tag changes and keeps completed evaluations in the history.

Open **Projects** and choose **Manage conversations** to add or remove evidence for a project. Choose **Save encrypted vault** to keep your projects, evidence decisions, tags, and history on disk.

Choose **Build brief** on a project. **Highlights** groups repeated passages. **Decision timeline** shows decisions, directions and changes of plan from user messages, with undated entries separate. English wording rules suggest the labels. Follow any numbered **Source** to check its exact wording in the conversation. **Earlier**, **Later**, and **Jump to quote** let you read around it.

Use **Projects → Discover across projects** to compare at least two projects on this device. Review the selection and choose **Analyze**. Expand a topic in **Shared knowledge** or **Expertise signals** and choose a numbered **Source** to check the exact passage. Discovery uses saved messages and requires no model. Newly saved HTML vaults also offer discovery after unlock. [How evidence is selected](../README.md#discover-across-projects)

For an optional **Narrative**, use the same installed model or choose **Install model** for a local Qwen2.5 1.5B Instruct Q4_K_M GGUF file (about 940 MiB). Choose **Generate narrative**. The app runs the embedded CPU model on selected evidence and attaches clickable sources to each paragraph. Review the original wording before relying on the draft. No account, service or model download is involved. Close the brief to clear the draft. [Model requirements and privacy](../README.md#optional-offline-narrative)

Build again after changing the project evidence to see how many messages were reused, added, changed or removed. **Save encrypted vault** keeps a compact index of matches in the encrypted file. The standalone reader can reuse it offline. Closing the dialog clears the displayed brief and locking clears the unlocked data.

Use **Prepare to share** to edit the listing, preview, question and selected records. **Preview exact export** shows the full recipient payload. Common identifiers and recognized secrets are masked. For consistent aliases, choose **De-identify with consistent aliases**, add names or project terms, and check the transformed text. Save your encrypted vault and select that copy to verify that you have the private correspondence table. Only your vault holds the table. Reopen the vault and use **My saved correspondence tables** to look up an alias. Context can still identify people, clients and projects.

Confirm that you have permission to share the reviewed material for the intended use. **Save encrypted share** creates `share.bymyself.json` with a separate recipient passphrase. Deliver the passphrase separately. A recipient can open the app offline and choose **Open an encrypted share** without creating a vault. **Advanced plaintext export** requires a separate acknowledgement. It saves `listing.json` or `data.json` as readable text in the selected location or Downloads. Anyone with access to those files or synced copies can read them.

The saved `index.html` uses the same vault format as the native Mac app and earlier Coompose releases. It contains a standalone offline reader. Open it directly to browse, or reopen it in bymyself.ai portable to import more. Select files again to grant the portable app read access.

## Privacy and release checks

bymyself.ai portable runs only when opened locally. Its content security policy blocks fetch, WebSocket connections and remotely loaded resources. The app uses no WebRTC or external navigation. The host browser can still make its own connections, and installed extensions may be able to read decrypted content. To keep the entire browser offline, disconnect the device before opening the portable app. Imported content is rendered as text. Data stays in browser memory until you save your AES-GCM encrypted index. Your browser and OS control directory access, screen recording, browser extensions, file provider downloads, and any synchronization of your save folder. The browser window locks when hidden and keeps an encrypted in-memory draft until the document is closed.

Before advertising a browser and operating system combination, open the built file on that system while disconnected. Create a vault, import test transcripts, confirm a duplicate import does not add duplicate rows, save and reopen the output with the passphrase, and confirm that a wrong passphrase fails. Verify the current build works with the site's actual download artifact and that the release notes disclose its browser-based protections. Native installers and operating-system sandbox guarantees require separate platform builds and verification.
