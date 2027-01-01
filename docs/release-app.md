# Build, verify, and distribute bymyself.ai

## Verify continuity before packaging

Use a clean checkout, a local copy of the approved model, Node with Playwright and Chromium installed, and a Mac with Swift and Python. The tests use fictional examples, encrypted temporary files and an isolated browser. Keep the machine offline. Use a fresh private temporary directory and set `BYMYSELF_TEST_CHROMIUM` if Chromium is outside the Playwright cache.

```sh
set -eu
: "${BYMYSELF_TEST_NARRATIVE_MODEL:?Set the absolute path to the approved local Qwen GGUF file}"
export BYMYSELF_TEST_NARRATIVE_MODEL
work=$(mktemp -d)
swift test --disable-sandbox --no-parallel
node --test portable/*.test.mjs desktop/*.test.cjs
python3 -I -B portable/build.py --output "$work/portable.html"
python3 -I -B portable/build.py --desktop --output "$work/desktop.html"
node portable/verify-continuity.cjs "$work/portable.html" "$work/desktop.html"
node portable/verify-projects.cjs "$work/portable.html" "$work/desktop.html"
node portable/verify-project-match.cjs "$work/portable.html" "$work/desktop.html"
node desktop/verify-renderer.cjs "$work/desktop.html"
python3 -I -B server/build.py --output "$work/server.pyz"
python3 -I -B server/verify.py "$work/server.pyz" --ui
python3 -I -B scripts/test_vault_downloads.py
node scripts/verify-continuity-site.cjs
```

Stop if the encrypted interchange test skips, a real-model run fails, an edition attempts an external request, a stale citation opens, unapproved text reaches the clipboard or locking leaves readable content. Test the signed Mac executable with `--verify-project-phases` and the absolute local weights path. A model-included preview can use its bundled pack directly. Require the continuity check and all five project checks. For public distribution, retain the separate native target checks, notarization and release evidence requirements below.

## Verify a development build

```sh
swift test
BYMYSELF_UNIVERSAL=1 scripts/build-app
scripts/verify-app
lipo -archs dist/bymyself.ai.app/Contents/MacOS/bymyself
dist/bymyself.ai.app/Contents/MacOS/bymyself --verify-offline-boundary
```

The tests cover vault encryption, authentication, filesystem access, concurrent writes, and importers. The verification script checks the signed app's entitlements, the absence of XPC services, and the packaged HTML resource. The architecture check should show `arm64` and `x86_64`. Stop if the vault process has any network entitlement or the package includes a networking service.

To verify the public source ZIP’s local installation, extract it into a fresh folder and run `./install.sh --destination PATH` with a temporary directory you own. Verify the installed app there with `scripts/verify-app PATH/bymyself.ai.app`. A second invocation should leave that app intact. Verify `--replace` keeps a backup before replacing it. Repeat with a copy of an older uppercase app bundle in the destination to verify the rename path.

Run the following acceptance checks on an Apple Silicon Mac and an Intel Mac before a public release. Use a throwaway macOS login and synthetic source files. Disconnect the machine from the network for the import and browsing checks.

1. Open `dist/bymyself.ai.app`, create a vault, add a local transcript folder, and scan. Confirm that only records in the selected folder appear. Scan again and check that no duplicate records appear.
2. Quit and reopen bymyself.ai. Confirm that an incorrect passphrase is rejected. Unlock with the correct passphrase, then scan the previously connected folder to check that its read authorization survives relaunch.
3. Use **Show Vault Folder**. Confirm that the mode is `0700` for the folder and `0600` for `index.html`. Run `ls -le` on both entries to confirm there are no extended access grants.
4. Open the local HTML index in a browser with Web Crypto. Unlock while offline, search for a synthetic interaction, and switch tabs. The browser view should lock when hidden.
5. Verify that **Shift–Command–P** hides the data, that the default automatic cover hides the dataset after switching apps, and that a mirrored display triggers the automatic cover. End the mirroring session to restore access.
6. With the computer online, run the signed executable with `--verify-offline-boundary`. Expect confirmation of IPv4 and IPv6 TCP and UDP client and server denials and exit status 0. The diagnostic uses only loopback and runs before dataset initialization. Stop on any other result.
7. With a synthetic vault created by the previous app, open the new app and unlock that vault with its original passphrase. Confirm that its records and folder grants are available. Check that Finder, the main window, and the application menu show `bymyself.ai`.
8. Use **Full Import** to select two local fixture folders containing mixed supported transcripts and text. Confirm the automatic parser keeps only the supported records from your selection. Repeat the import to check for duplicate records. Stop a larger import before it completes and confirm that the interrupted batch leaves the previously saved vault intact.
9. In **Prepare to Share**, use synthetic identifiers in the listing and records. Add a custom project name and enable aliases. Inspect the exact preview, then edit it and verify that prior approval clears. Export with a separate recipient passphrase. Open the data-only package in a trusted reader with that passphrase and check the reviewed fields. Reopen the owner vault and verify the private mapping. Repeat with advanced plaintext explicitly confirmed and inspect both readable files. Keep all checks offline.
10. Start the packaged app offline with a fresh test vault and import synthetic records, including an ambiguous one. Open **Classification** and choose **Start classification**. Watch rows arrive before the run finishes. Select a row to review the original text, timestamp, token count, and tags or **Unclassified** result. Pause the run, verify progress holds, then resume. Stop a run before it saves, rerun, and reopen the encrypted vault to check the saved tags and history. Lock the vault to clear the visible results.
11. Create a project whose description matches synthetic conversations. Use topic classification first. Classify the records and verify that the project has zero automatic matches. Add and remove conversations manually, then edit the project and reopen the vault to verify that those decisions persist. Open a vault from an earlier release and check that its saved project links appear.
    Then run **Find related chats** with a fictional project and optional local weights. Inspect the exact citation and the prompt. Check include, exclude, rerun, stop, encrypted reopen and automatic confirmation. Stop if the preview saves anything, if an exclusion is overridden or if clearing the vault leaves project prompts visible.
12. Put synthetic conversation files in the standard provider directories and a synthetic text file in Documents. Launch the app and unlock the vault. Verify **Review Local Sources** lists the detected sources and paths with none selected. Choose **Not Now** and confirm no records appear. Relaunch, open the review from the dataset, select Codex and one other provider, and choose **Import Selected**. Confirm no folder picker appears for the AI histories and no records from unselected sources appear. Repeat with Documents and confirm macOS asks for folder access. Reopen the vault, add a new synthetic Codex message, and choose **Refresh Conversations**. Confirm it appears once. Move the Codex rollout to archived sessions and refresh again to check that it keeps the same interactions.
13. Launch the app, import synthetic data, prepare a share, and lock. Confirm no browser opens and no release or donation action appears. Open the local HTML reader using **Open HTML Index** and verify its URL is a local file. Previously distributed 0.4.0 builds retain their original release check.

### Verify project briefs offline

1. Disconnect the device and include three synthetic conversations in a project. Use dated user messages making a choice twice, reversing it, and reinstating it. Include an assistant proposal, an undated user instruction, and an emoji after at least 30 messages.
2. Build a brief. Check that the decision timeline groups the first two occurrences, retains the reversal and reinstatement separately, omits the assistant proposal, and separates the undated instruction. Follow each source to the exact passage, including the emoji.
3. Build again and verify unchanged messages are reused. Add a conversation, remove another, and rebuild. Check the update counts, source links and absence of removed evidence. Save the encrypted vault, reopen it in the app and the HTML reader offline, and verify reuse after unlock.
4. Lock during generation and again with a source open. Check that no excerpt remains visible and that the next successful build contains only the current evidence.

### Verify cross-project discovery offline

1. Disconnect the device. Use synthetic data only. Give two projects independent conversations describing completed work in the first person, plus questions about a different shared topic. Give a third project a private test phrase and leave it unchecked.
2. Choose **Discover across projects**. Verify **Analyze** requires two projects with conversations. Compare them, check the question topic appears only in **Shared knowledge**, and check the completed work appears in **Expertise signals**. Open each numbered source and confirm the exact passage is highlighted in the right project. The unchecked project's phrase must be absent.
3. File a single conversation under both projects and verify this alone creates no result. Try a copy of the same evidence in another file. Exclude one of the independent conversations, analyze again, and check that the excluded evidence disappears.
4. Cancel analysis, lock with a source open, and verify no result remains visible. Save and reopen the encrypted HTML reader and repeat the checks offline. Stop if a source is wrong, excluded text is visible, or discovery needs a network connection or language model.

### Verify optional narrative generation

The macOS target and the standalone browser module build from the same CPU kernel in `Sources/CNarrativeKernel`. The browser module is bundled for offline builds. The app accepts one Qwen2.5 1.5B Instruct GGUF v3 file with the Qwen2 tokenizer, Q4_K and Q6_K matrices and F32 norms and biases. The tested Q4_K_M file has SHA-256 `183715c435899236895da3869489cc30ac241476b4971a20285b1a462818a5b4`. Do not put weights or vaults in the source archive.

To rebuild the included module on a machine with Clang and wasm-ld, run `scripts/build-narrative-kernel`. Set `CLANG` and `WASM_LD` to explicit tool paths if needed. The helper can use Rust's bundled wasm-ld. Review changes to the module with the corresponding C changes. Test it before building the apps.

The standard suites exercise malformed input, cancellation and citation handling with synthetic fixtures. For a real model check, provide the absolute path to a trusted local model in `BYMYSELF_TEST_NARRATIVE_MODEL` and run the following while disconnected.

```sh
test -r "${BYMYSELF_TEST_NARRATIVE_MODEL:?Set a local GGUF file path}"
swift test --filter offlineNarrative
node --test portable/narrative-kernel.test.mjs portable/narrative-model.test.mjs
```

Both real-model cases must run and pass. Stop if either is skipped, produces an empty draft or fails to resolve the quoted passages. On each target, try an unsupported file and confirm both original views remain usable. Try the real weights against synthetic decisions, check every source link, cancel while reading and writing, lock with a draft visible, and reopen the encrypted HTML file. Check that no draft or file selection survives, no external request occurs and inference requires an explicit new selection.

### Check the complete candidate locally

Use a clean source checkout, a new private output directory, Node 24, Python 3.11 or newer, local Playwright with a compatible local Chromium, Swift 6 on macOS, and a pre-staged, trusted model. Set BYMYSELF_TEST_NARRATIVE_MODEL to its absolute path. Supply BYMYSELF_TEST_CHROMIUM if the locally installed browser is outside Playwright’s cache. If any input is missing, pause the affected check. Do not use a model download or an external inference service. The following commands exercise the release source and the exact HTML used in both desktop kits.

~~~sh
set -eu
test -r "$BYMYSELF_TEST_NARRATIVE_MODEL"
mkdir -p out
swift test
node --test portable/*.test.mjs desktop/*.test.cjs
python3 -I -B -m unittest discover -s desktop -p 'test_*.py'
python3 -I portable/build.py --output out/portable.html
python3 -I portable/build.py --desktop --output out/desktop.html
node portable/verify-projects.cjs out/portable.html out/desktop.html
~~~

Expect no failures or skipped model tests and two PASS lines covering fresh vaults and saved HTML readers. The browser harness disables networking, fails on external requests, and uses synthetic data. For the signed Mac build, run the following from the workspace containing the extracted archive.

~~~sh
app="$PWD/dist/bymyself.ai.app"
scripts/verify-app "$app"
"$app/Contents/MacOS/bymyself" --verify-offline-boundary
"$app/Contents/MacOS/bymyself" --verify-project-phases
~~~

The final command exercises a temporary vault and reports phase 4 as skipped without a readable GGUF file. For a complete test, use a separate QA copy of the app with the weights at Contents/Resources/qa-weights.gguf. Ad hoc sign the QA copy with the unchanged vault entitlements, verify the network boundary again, then run its executable with --verify-project-phases and the absolute path to the QA weights. Expect five PASS lines and successful temporary vault cleanup. Never distribute the QA copy or weights. The release ZIP still needs its own signature, boundary and resource checks.

Complete the [Linux and Windows target tests](../desktop/README.md#offline-assembly-and-acceptance) before offering either desktop build. Test assembly kits alone do not authorize distribution. Preserve a known-good encrypted backup when moving between versions. Keep the previous download manifest unchanged until the release checks succeed.

## Prepare a public release

Prerequisites are a matching Developer ID Application identity with its private key in Keychain, a working notarytool Keychain profile, and an approved public source and download location.

If no notary profile exists, use `xcrun notarytool store-credentials bymyself-ai` locally. Enter the Apple Developer account and credential at the local prompt. Then run `security find-identity -v -p codesigning` and `xcrun notarytool history --keychain-profile "$BYMYSELF_NOTARY_PROFILE"`. Stop before release signing if either credential is unavailable.

Export `BYMYSELF_SIGNING_IDENTITY` and `BYMYSELF_NOTARY_PROFILE` with the approved values. Run the following from the release checkout. Stop before notarization if the entitlement, package or socket checks fail.

```sh
: "${BYMYSELF_SIGNING_IDENTITY:?Developer ID Application identity required}"
: "${BYMYSELF_NOTARY_PROFILE:?Notary Keychain profile required}"
scripts/build-app
scripts/verify-app
dist/bymyself.ai.app/Contents/MacOS/bymyself --verify-offline-boundary
xcrun notarytool submit dist/bymyself.ai-macOS.zip --keychain-profile "$BYMYSELF_NOTARY_PROFILE" --wait
```

Stop unless the notary result is **Accepted**. Resolve rejections using `xcrun notarytool log SUBMISSION_ID --keychain-profile "$BYMYSELF_NOTARY_PROFILE"` before retrying.

```sh
xcrun stapler staple dist/bymyself.ai.app
xcrun stapler validate dist/bymyself.ai.app
scripts/verify-app dist/bymyself.ai.app
spctl --assess --type execute --verbose=2 dist/bymyself.ai.app
version=$(/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' dist/bymyself.ai.app/Contents/Info.plist)
release_dir="dist/public-releases/$version"
mkdir -p "$release_dir"
test ! -e "$release_dir/bymyself.ai-macOS.zip"
ditto -c -k --sequesterRsrc --keepParent dist/bymyself.ai.app "$release_dir/bymyself.ai-macOS.zip"
shasum -a 256 "$release_dir/bymyself.ai-macOS.zip"
```

Run the acceptance checks above with the stapled build. Publish the tested ZIP and matching MIT-licensed source revision at the approved location. Download the ZIP through that public location on a clean Mac, compare the SHA-256, and confirm that Gatekeeper permits the app to launch. If public verification fails, remove the affected download and restore the last verified release before retrying.

## Verify the privacy claim

Apple notarization checks for malicious components and signing issues. A third-party offline certification requires a separate assessor, agreed scope, and tests of the same signed artifact that is distributed. Until then, describe the verifiable controls. The vault process has no network entitlement. The current build omits the 0.4.0 release-check service and the external release and donation actions. [Apple notarization documentation](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution) · [Apple App Sandbox documentation](https://developer.apple.com/documentation/xcode/configuring-the-macos-app-sandbox)

## Local Mac preview with an included model

Use a clean checkout and a local source directory containing the exact Qwen GGUF and license named in the build script. This is a separate offline preview path. The default release path produces a smaller app without weights. Keep the model files out of version control.

```bash
set -euo pipefail
: "${BYMYSELF_OFFLINE_MODEL_DIR:?Absolute directory with the verified GGUF and license}"
test ! -e dist/model-included
export BYMYSELF_OFFLINE_MODEL_DIR BYMYSELF_UNIVERSAL=1
export BYMYSELF_SIGNING_IDENTITY=-
scripts/build-app
app="$PWD/dist/model-included/bymyself.ai.app"
scripts/verify-app "$app"
"$app/Contents/MacOS/bymyself" --verify-offline-boundary
"$app/Contents/MacOS/bymyself" --verify-project-phases
```

Expect both pack checksums to match before signing. The installer check uses an isolated temporary folder and runs both inference tasks from its verified installation. Stop on any error or if the installer check is missing. Never publish this local preview as a notarized release. Keep the prior signed app and a private backup of the encrypted vault for recovery.
