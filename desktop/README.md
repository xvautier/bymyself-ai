# bymyself.ai desktop

## Open the app

Download your platform’s ZIP from the [bymyself.ai release page](https://bymyself.ai/#downloads). You can compare it with the SHA-256 in the release review before extracting it.

- **Windows.** The x64 candidate uses Windows Sandbox. Windows desktop distribution requires verified guest isolation and a successful five-phase check on Windows. Review the local folder requirements below before launching.
- **Ubuntu 24.04 x64.** Extract the ZIP with executable permissions intact. In a graphical desktop session, run `./bymyself` from the extracted `bymyself.ai` folder as your normal user. The launcher requires the system Python 3 interpreter, libseccomp 2, and a kernel with seccomp filters. The app also uses the system desktop libraries and requires Chromium’s sandbox.

On some Ubuntu 24.04 setups, AppArmor restricts the user namespaces Chromium needs. If you see a sandbox or namespace error at launch, ask your system administrator for an AppArmor profile scoped to the absolute path of the extracted `bymyself-runtime` executable with the `userns` permission. Keep the Chromium sandbox enabled. [Ubuntu 24.04 release notes](https://documentation.ubuntu.com/release-notes/24.04/#unprivileged-user-namespace-restrictions)

The Linux ZIP includes Electron and the local classifier. Choose **Explore sample dataset** to try searching fictional conversations. When you create or open your own vault, the app looks for local histories from Codex, Claude Code, Gemini CLI, GitHub Copilot CLI, and Antigravity and suggests available local Documents and Desktop folders. Review the paths under **Dataset**. Select the sources you want and choose **Import selected sources** to read the conversations and supported text files. Use **Check again** to update the list. You can also import individual files from the same panel or repeat the import to bring in new records.

### Project continuity

After unlock, Home shows project evidence and suggestions. Import updates in **Dataset**. Compare the new messages with your last saved review point. Click a numbered source to verify the original quote. A suggestion takes effect only after you select its conversations and approve it. Ask follow-up questions, collect excerpts and edit a handoff for a future assistant. Only an explicit review and copy puts that text on the clipboard. A sandbox may restrict clipboard access. Save the encrypted vault to persist project changes. On reimport, compare revised notes and messages with stable IDs before replacing them.

**Local preview 23** adds a Record type filter for Codex review histories. In Dataset, try `role:user history:hide` or `history:only`. In Classification, select a row under Current topics to open matching messages. The filter does not change the source or project membership.

**Local preview 22** adds direct project creation from a message or from unfiled search results. Save a next step with an optional link back to an exact passage. In Dataset, **Edit topics…** protects a manual correction from later classification. A new save status distinguishes an unconfirmed download request from a verified encrypted copy.

### Optional local language model

One model selection works across classification and narrative generation. Where supported, the browser remembers a read-only file handle and may request **Reconnect**. Session-only installations, including the isolated desktop renderer, clear on lock or exit. **Remove model** forgets the local link without deleting the original model.

Choose **Classification → Local LLM → Install model** and select a fully downloaded Qwen2.5 1.5B Instruct Q4_K_M GGUF file. **Classify one** tries the first remaining message. **Classify remaining** processes records that still need a Qwen label, including ones previously checked only with the built-in tagger. **Reclassify all** replaces applied labels on valid responses. Invalid responses preserve existing tags.

Open **Model Activity** for live topic labels, message excerpts and counts, plus the actual prompts and replies. Qwen can return one known topic or Unclassified. Recognized Codex review transcripts are reduced to the relevant user request before fitting. A missing request is skipped and a long message keeps both ends. This changes only model input. Open **Reclassify all** to replace earlier results. Input may be shortened to fit the context. The model is loaded once per batch. Pause, resume or stop at any time. Keep the app open and save the encrypted vault to retain completed tags. New HTML readers can classify selected or filtered messages temporarily after unlock. The prompt log is memory-only and clears on lock.

Choose **Start classification** in **Classification** to tag records on your device. Watch progress and results in **Classification history**, including records with no confident match.

Choose **Build brief** in **Projects** to see grouped **Highlights** and a **Decision timeline**. Choose any numbered **Source** to highlight the original passage. Rebuild after changing project evidence to see which messages were reused. The encrypted vault can retain the local index for the next session.

Use **Projects → Discover across projects** to compare at least two projects on this device. Review the selection and choose **Analyze**. Expand a topic in **Shared knowledge** or **Expertise signals** and choose a numbered **Source** to check the exact passage. Discovery uses saved messages and requires no model. Newly saved HTML vaults also offer discovery after unlock. [How evidence is selected](../README.md#discover-across-projects)

For an optional **Narrative**, use the same installed model or choose **Install model** for a local Qwen2.5 1.5B Instruct Q4_K_M GGUF file (about 940 MiB). Choose **Generate narrative**. The app runs the embedded CPU model on selected evidence and attaches clickable sources to each paragraph. Review the original wording before relying on the draft. No account, service or model download is involved. Close the brief to clear the draft. [Model requirements and privacy](../README.md#optional-offline-narrative)

Use **Save encrypted vault** to write changes to an encrypted `index.html` in a private folder. Reopen that file with your passphrase to continue later. Keep a backup before moving between editions. Use [the portable browser guide](../portable/README.md) for the shared import, search, project, evidence, and local export workflows.

## Privacy

The desktop app uses a sandboxed Chromium renderer and blocks its network requests and external page navigation. Classification and vault encryption run locally. The operating system provides file selection and save dialogs. Folder access and screen recording controls depend on your desktop environment.

The launcher installs a kernel filter before Electron starts. The main process and its descendants can create Unix sockets for local desktop IPC. The kernel denies IPv4 and IPv6 sockets, including loopback, and the app checks the inherited policy before accessing the vault. If installation or verification fails, the app stops. Release notes and checksums are available separately on the website.

## Offline assembly and acceptance

An assembly kit contains the tested desktop HTML, launcher, application sources, verifier and a checksum list. It cannot run alone. It contains neither Electron nor model weights. Keep the machine disconnected, use local fixed storage, and verify the kit against the candidate checksums before extracting it. Use Python 3.11 or later. If any prerequisite is unavailable, stop before installation or distribution. No command here fetches software or changes a system policy.

The required original Electron runtime files are pinned by SHA-256.

| Target | Local ZIP | Required SHA-256 |
| --- | --- | --- |
| Ubuntu x64 | electron-v45.5.0-linux-x64.zip | 36b44cd0c3d355ee74557bea2353e4539f96e1a09733a52a052bd093134a6142 |
| Windows x64 | electron-v45.5.0-win32-x64.zip | 20155c8b8aa5b1f575f3757bdf21490e0bac2f19a65a26ce9ba99bcf9f2c69bd |

From a clean source tree, create kits without either runtime. Choose new output filenames.

~~~sh
python3 -I desktop/package.py --platform linux --kit --output out/Linux-assembly.zip
python3 -I desktop/package.py --platform windows --kit --output out/Windows-assembly.zip
~~~

The following target checks run from the extracted kit's bymyself.ai folder or the reviewed source's desktop folder. The five-phase fixture uses synthetic conversations and a pre-staged local Qwen2.5 1.5B Instruct Q4_K_M model. Keep the model out of the release ZIP. Require a clean verification receipt for the exact candidate bytes. Stop on any failure. Preserve the log, original ZIP and runtime for review.

### Linux x64

Use a native Ubuntu 24.04 x64 machine or full-system guest as an unprivileged user. Have Python 3, libseccomp2, Xvfb, xvfb-run, xauth, the Electron system libraries and Chromium sandbox support available. Some translation layers cannot load seccomp filters. The initial probe must confirm denial of IPv4 and IPv6 sockets and inheritance after exec. A failed probe is a stop point. Do not disable Chromium's sandbox or loosen kernel policy.

~~~sh
set -eu
python3 -I linux-offline.py --verify-offline-filter
python3 -I package.py --platform linux --runtime-zip electron-v45.5.0-linux-x64.zip --output bymyself.ai-Linux-x64.zip
sha256sum bymyself.ai-Linux-x64.zip
: "${REVIEWED_SHA256:?Use the reviewed candidate hash}"
: "${BYMYSELF_TEST_NARRATIVE_MODEL:?Use an absolute local model path}"
python3 -I verify-linux.py --archive bymyself.ai-Linux-x64.zip --sha256 "$REVIEWED_SHA256" --model "$BYMYSELF_TEST_NARRATIVE_MODEL" --output linux-smoke.json
~~~

If the system only permits user namespaces under an existing approved install path, extract the reviewed archive there with permissions intact and pass its absolute bymyself.ai directory to the verifier with --app. The verifier compares the files before running them. Expect a JSON receipt with directLaunchRejected, offlineFilterVerified and kernelSocketsBlocked true, all five phases, and the archive and model digests.

### Windows x64

Use a disconnected Windows 11 x64 test host with Windows Sandbox already installed, sufficient memory for the 8 GiB guest, and a non-elevated 64-bit Windows PowerShell session. Host and guest policy must permit the reviewed local scripts. If a policy blocks them, stop. This procedure makes no execution-policy or firewall changes.

Run the next commands from the reviewed source's desktop folder or the extracted kit. Supply the original local runtime, an independently reviewed archive checksum and a fully downloaded local model. The verifier stages an isolated copy of the model and discards its temporary guest files. Use a new receipt filename in an existing private directory.

~~~powershell
python -I package.py --platform windows --runtime-zip electron-v45.5.0-win32-x64.zip --output bymyself.ai-Windows-x64.zip
if ($LASTEXITCODE -ne 0) { throw 'Packaging failed' }
Get-FileHash -Algorithm SHA256 -LiteralPath .\bymyself.ai-Windows-x64.zip
if (!$env:REVIEWED_SHA256 -or !$env:BYMYSELF_TEST_NARRATIVE_MODEL) { throw 'Provide the reviewed checksum and local model path first' }
& .\verify-windows.ps1 -Archive (Join-Path $PWD 'bymyself.ai-Windows-x64.zip') -Sha256 $env:REVIEWED_SHA256 -Model $env:BYMYSELF_TEST_NARRATIVE_MODEL -Output (Join-Path $PWD 'windows-smoke.json')
~~~

Expect direct host rejection and a successful guest check. Require windowsSandboxVerified, offlineFilterVerified, networkBlocked, directLaunchRejected and all five phases in the receipt. Close the disposable guest at the end of the check. Stop if the guest cannot verify its identity or sees any non-loopback adapter or route.

After acceptance, extract the tested ZIP to a private local folder. Only use the host launcher from the extracted bymyself.ai folder. Supply separate, dedicated local folders named Input and Output. Output must be empty. Place only approved files, optional local model weights and copies of the histories to import under Input. The guest cannot browse the host profile.

~~~powershell
& .\windows-sandbox.ps1 -InputDirectory 'C:\Vault\Input' -OutputDirectory 'C:\Vault\Output'
~~~

Open files from C:\Bymyself\Input and save the encrypted vault to C:\Bymyself\Output inside the guest. Confirm the saved file appears in the host output folder before closing Windows Sandbox. Other guest files are discarded. To start another session, retain a backup, copy the approved vault to Input and use a fresh empty Output. To roll back, close the guest and reopen the untouched pre-update backup with the prior app.
