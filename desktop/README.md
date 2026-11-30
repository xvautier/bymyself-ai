# bymyself.ai for Windows and Linux

## Open the app

Download your platform’s ZIP from the [bymyself.ai release page](https://bymyself.ai/#download). You can compare it with the SHA-256 in the release review before extracting it.

- **Windows 11 x64.** Extract the ZIP and open `bymyself.exe` in the `bymyself.ai` folder. Windows may display a publisher warning for the unsigned package.
- **Ubuntu 24.04 x64.** Extract the ZIP with executable permissions intact. In a graphical desktop session, run `./bymyself` from the extracted `bymyself.ai` folder as your normal user. The app uses the system desktop libraries and requires Chromium’s sandbox to be available.

On some Ubuntu 24.04 setups, AppArmor restricts the user namespaces Chromium needs. If you see a sandbox or namespace error at launch, ask your system administrator for an AppArmor profile scoped to the executable’s absolute path with the `userns` permission. Keep the Chromium sandbox enabled. [Ubuntu 24.04 release notes](https://documentation.ubuntu.com/release-notes/24.04/#unprivileged-user-namespace-restrictions)

Both ZIPs include Electron and the local classifier. At launch, the app looks for local histories from Codex, Claude Code, Gemini CLI, GitHub Copilot CLI, and Antigravity and suggests available local Documents and Desktop folders. Open or create a vault to review the paths under **Dataset**. Select the sources you want and choose **Import selected sources** to read the conversations and supported text files. Use **Check again** to update the list. You can also import individual files from the same panel or repeat the import to bring in new records.

Local inference works offline from the first run and starts off in a fresh vault. Choose **Enable Local Inference** in the **Local Inference** tab to tag records on your device.

Use **Save encrypted vault** to write changes to an encrypted `index.html` in a private folder. Reopen that file with your passphrase to continue later. Keep a backup before moving between editions. Use [the portable browser guide](../portable/README.md) for the shared import, search, project, evidence, and local export workflows.

## Privacy

The desktop app uses a sandboxed Chromium renderer and blocks its network requests and external page navigation. Inference, vault encryption, and the data map all run locally. The operating system provides file selection and save dialogs. Folder access and screen recording controls depend on your desktop environment.

**Donate** in the top-right corner asks before opening the project’s Ko-fi page in your default browser. Continuing hides the button for one calendar month for your local desktop profile, including after you restart the app. Canceling keeps it available.

At launch, the app checks the public release manifest once over HTTPS. The request carries neither vault contents nor local file paths. When a newer desktop build for your platform is available, **Update app** opens the official release review in your browser. You choose when to download and install it.

## Build from source

From the reviewed source checkout, use Python 3 to package the app for the desired platform. Packaging fetches the pinned Electron runtime and verifies its checksum. The runtime and classifier ship with the finished ZIP.

```sh
python desktop/package.py --platform windows --output out/bymyself.ai-Windows-x64.zip
python desktop/package.py --platform linux --output out/bymyself.ai-Linux-x64.zip
```

The [desktop workflow](../.github/workflows/desktop.yml) packages both ZIPs and runs the bundled inference smoke check on the respective GitHub-hosted Windows and Linux runners. Consult the release notes for the platform and runtime checks that passed for a particular build.
