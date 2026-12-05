# Build, verify, and distribute bymyself.ai

## Verify a development build

```sh
swift test
BYMYSELF_UNIVERSAL=1 scripts/build-app
scripts/verify-app
lipo -archs dist/bymyself.ai.app/Contents/MacOS/bymyself
dist/bymyself.ai.app/Contents/MacOS/bymyself --verify-offline-boundary
```

The tests cover vault encryption, authentication, filesystem access, concurrent writes, importers, and device addresses. The verification script checks both app signatures and exact entitlements, the absence of XPC services, the companion’s Bonjour declaration, and the packaged HTML resource. The architecture check should show `arm64` and `x86_64` for both executables. Stop if the vault process has any network entitlement or the Bymyself Devices companion has access beyond its sandbox and outbound networking.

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
11. Create a project whose description matches synthetic conversations. Classify the records and verify that the project has zero automatic matches. Add and remove conversations manually, then edit the project and reopen the vault to verify that those decisions persist. Open a vault from an earlier release and check that its saved project links appear.
12. Put synthetic conversation files in the standard provider directories and a synthetic text file in Documents. Launch the app and unlock the vault. Verify **Review Local Sources** lists the detected sources and paths with none selected. Choose **Not Now** and confirm no records appear. Relaunch, open the review from the dataset, select Codex and one other provider, and choose **Import Selected**. Confirm no folder picker appears for the AI histories and no records from unselected sources appear. Repeat with Documents and confirm macOS asks for folder access. Reopen the vault, add a new synthetic Codex message, and choose **Refresh Conversations**. Confirm it appears once. Move the Codex rollout to archived sessions and refresh again to check that it keeps the same interactions.
13. Launch the app, import synthetic data, prepare a share, and lock. Confirm no browser opens and no release or donation action appears. Open the local HTML reader using **Open HTML Index** and verify its URL is a local file. Previously distributed 0.4.0 builds retain their original release check.
14. On an isolated test network, start a sharing-enabled appliance with a trusted HTTPS address and Bonjour enabled. In the installed vault app, choose **Add a Device…**. Confirm that Bymyself Devices opens separately, that discovery lists the expected appliance and exact address after you allow Local Network access, and that the browser stays closed until you confirm the address. Complete pairing in the browser using a disposable code from the appliance, then reopen the saved device. Test removal, an invalid code, manual address entry, and denial of Local Network access. Switch the appliance to air-gapped operation and confirm that its sharing service is no longer discovered or reachable. Repeat the signed vault socket checks after testing.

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

Run the acceptance checks above with the stapled build. Publish the tested ZIP, matching source revision, and applicable license and dependency notices at the approved location. The current vault releases use MIT terms. Download the ZIP through that public location on a clean Mac, compare the SHA-256, and confirm that Gatekeeper permits the app to launch. If public verification fails, remove the affected download and restore the last verified release before retrying.

## Publish a Mac device pairing preview

Offer the Mac-only pairing preview separately from the Desktop Vault release list. Keep `site/releases.json` and the published releases it points to intact. Build from a clean pinned source revision. Before making the preview available, verify signatures and separate network entitlements, run the signed vault’s offline probe for each architecture available to test, and check Bonjour and one-time pairing on a disposable, trusted HTTPS fixture. Record whether each check used native hardware, Rosetta or a fixture. Keep physical appliance and client acceptance as promotion gates for the stable channel.

Require an **Accepted** Apple notarization, a validated staple, and a successful Gatekeeper assessment on the app extracted from the final ZIP. On GitHub, point a versioned prerelease tag at the exact build revision. Draft the release with the final ZIP, its SHA-256, the corresponding source archive, and the release evidence before publishing. Verify every public asset against its local digest and check the GitHub release attestation. Then link the verified preview from bymyself.ai and verify the public link. [GitHub immutable releases](https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases)

## Verify the privacy claim

Apple notarization checks for malicious components and signing issues. A third-party offline certification requires a separate assessor, agreed scope, and tests of the same signed artifact that is distributed. Until then, describe the verifiable controls. The vault process has no network entitlement. The user opens Bymyself Devices separately to discover an appliance and confirm its HTTPS address. Bymyself Devices stores only its own device bookmarks and hands pairing off to the browser. [Apple notarization documentation](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution) · [Apple App Sandbox documentation](https://developer.apple.com/documentation/xcode/configuring-the-macos-app-sandbox) · [Apple Local Network authorization](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy)
