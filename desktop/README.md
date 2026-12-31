# bymyself.ai desktop

## Open the app

Download your platform’s ZIP from the [bymyself.ai release page](https://bymyself.ai/#download). You can compare it with the SHA-256 in the release review before extracting it.

- **Windows.** Distribution of this version is paused until the Windows main process can run with operating-system-enforced network isolation and pass the packaged import, save and network tests.
- **Ubuntu 24.04 x64.** Extract the ZIP with executable permissions intact. In a graphical desktop session, run `./bymyself` from the extracted `bymyself.ai` folder as your normal user. The launcher requires the system Python 3 interpreter, libseccomp 2, and a kernel with seccomp filters. The app also uses the system desktop libraries and requires Chromium’s sandbox.

On some Ubuntu 24.04 setups, AppArmor restricts the user namespaces Chromium needs. If you see a sandbox or namespace error at launch, ask your system administrator for an AppArmor profile scoped to the absolute path of the extracted `bymyself-runtime` executable with the `userns` permission. Keep the Chromium sandbox enabled. [Ubuntu 24.04 release notes](https://documentation.ubuntu.com/release-notes/24.04/#unprivileged-user-namespace-restrictions)

The Linux ZIP includes Electron and the local classifier. Choose **Explore sample dataset** to try searching fictional conversations. When you create or open your own vault, the app looks for local histories from Codex, Claude Code, Gemini CLI, GitHub Copilot CLI, and Antigravity and suggests available local Documents and Desktop folders. Review the paths under **Dataset**. Select the sources you want and choose **Import selected sources** to read the conversations and supported text files. Use **Check again** to update the list. You can also import individual files from the same panel or repeat the import to bring in new records.

Choose **Start classification** in **Classification** to tag records on your device. Watch progress and results in **Classification history**, including records with no confident match.

Choose **Build brief** in **Projects** to see grouped **Highlights** and a **Decision timeline**. Choose any numbered **Source** to highlight the original passage. Rebuild after changing project evidence to see which messages were reused. The encrypted vault can retain the local index for the next session.

Use **Projects → Discover across projects** to compare at least two projects on this device. Review the selection and choose **Analyze**. Expand a topic in **Shared knowledge** or **Expertise signals** and choose a numbered **Source** to check the exact passage. Discovery uses saved messages and requires no model. Newly saved HTML vaults also offer discovery after unlock. [How evidence is selected](../README.md#discover-across-projects)

For an optional **Narrative**, select a trusted local **Qwen2.5 1.5B Instruct Q4_K_M** GGUF file (about 940 MiB) and choose **Generate narrative**. The app runs the embedded CPU model on selected evidence and attaches clickable sources to each paragraph. Review the original wording before relying on the draft. No account, service or model download is involved. Close the brief to clear the draft. [Model requirements and privacy](../README.md#optional-offline-narrative)

Use **Save encrypted vault** to write changes to an encrypted `index.html` in a private folder. Reopen that file with your passphrase to continue later. Keep a backup before moving between editions. Use [the portable browser guide](../portable/README.md) for the shared import, search, project, evidence, and local export workflows.

## Privacy

The desktop app uses a sandboxed Chromium renderer and blocks its network requests and external page navigation. Classification and vault encryption run locally. The operating system provides file selection and save dialogs. Folder access and screen recording controls depend on your desktop environment.

The launcher installs a kernel filter before Electron starts. The main process and its descendants can create Unix sockets for local desktop IPC. The kernel denies IPv4 and IPv6 sockets, including loopback, and the app checks the inherited policy before accessing the vault. If installation or verification fails, the app stops. Release reviews and donations are available separately on the website.

## Build from source

From the reviewed source checkout, use Python 3 to package the app for the desired platform. Packaging fetches the pinned Electron runtime and verifies its checksum. The runtime and classifier ship with the finished ZIP.

```sh
python desktop/package.py --platform linux --output out/bymyself.ai-Linux-x64.zip
```

The [desktop workflow](../.github/workflows/desktop.yml) packages Linux and runs the bundled inference smoke check on Ubuntu. The Windows packaging command exits before fetching a runtime or producing an archive. Consult the release notes for the platform and runtime checks that passed for a particular build.
