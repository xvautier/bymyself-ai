# Build, verify, and distribute bymyself.ai

## Verify a development build

```sh
swift test
BYMYSELF_UNIVERSAL=1 scripts/build-app
scripts/verify-app
lipo -archs dist/bymyself.ai.app/Contents/MacOS/bymyself
lipo -archs dist/bymyself.ai.app/Contents/XPCServices/ReleaseCheck.xpc/Contents/MacOS/BYMYSELFReleaseCheck
```

The tests cover vault encryption, authentication, filesystem access controls, concurrent writes, importers, and release selection. The verification script checks the signed entitlement lists, the embedded release checker, and the packaged HTML resource. Both architecture checks should show `arm64` and `x86_64`. The vault process has no network entitlement. The separate release checker has outbound access and no vault or transcript file-access entitlements.

To verify the public source ZIP’s local installation, extract it into a fresh folder and run `./install.sh --destination PATH` with a temporary directory you own. Verify the installed app there with `scripts/verify-app PATH/bymyself.ai.app`. A second invocation should leave that app intact. Verify `--replace` keeps a backup before replacing it. Repeat with a copy of an older uppercase app bundle in the destination to verify the rename path.

Run the following acceptance checks on an Apple Silicon Mac and an Intel Mac before a public release. Use a throwaway macOS login and synthetic source files. Disconnect the machine from the network for the import and browsing checks.

1. Open `dist/bymyself.ai.app`, create a vault, add a local transcript folder, and scan. Confirm that only records in the selected folder appear. Scan again and check that no duplicate records appear.
2. Quit and reopen bymyself.ai. Confirm that an incorrect passphrase is rejected. Unlock with the correct passphrase, then scan the previously connected folder to check that its read authorization survives relaunch.
3. Use **Show Vault Folder**. Confirm that the mode is `0700` for the folder and `0600` for `index.html`. Run `ls -le` on both entries to confirm there are no extended access grants.
4. Open the local HTML index in a browser with Web Crypto. Unlock while offline, search for a synthetic interaction, and switch tabs. The browser view should lock when hidden.
5. Verify that **Shift–Command–P** hides the data, that the default automatic cover hides the dataset after switching apps, and that a mirrored display triggers the automatic cover. End the mirroring session to restore access.
6. Unlock a test vault and click the top-right coffee icon. Confirm the notice names the donation site, says it opens over HTTPS in the default browser, and explains the one-month cooldown. Cancel and confirm the button stays available. Click again and choose **Open Browser**. Verify the browser opens `https://ko-fi.com/xavierv` in the official build and the button disappears. Restart and unlock the same vault to verify the one-calendar-month cooldown persists.
7. With a synthetic vault created by the previous app, open the new app and unlock that vault with its original passphrase. Confirm that its records and folder grants are available. Check that Finder, the main window, and the application menu show `bymyself.ai`.
8. Use **Full Import** to select two local fixture folders containing mixed supported transcripts and text. Confirm the automatic parser keeps only the supported records from your selection. Repeat the import to check for duplicate records. Stop a larger import before it completes and confirm that the interrupted batch leaves the previously saved vault intact.
9. In **Prepare to Share**, select synthetic records with example contact details and source paths. Review and edit the suggested text and listing. Check that changing either file’s contents clears prior approval. Export both files and confirm that `listing.json` contains the preview and seller-approval terms, while `data.json` contains only the reviewed records. Verify the draft is created locally while offline.
10. Start the packaged app offline with a fresh test vault. Open **Local Inference** and verify it starts off. Choose **Enable Local Inference** and verify it runs using only the app and macOS and that the full-screen HTML map reflects tagging. Pan, zoom, and open a record to verify the saved conversation’s complete text and paging. Pause, verify tagging progress holds, and resume. Stop a run before it saves, then complete a fresh run and reopen the encrypted vault to verify the saved tags. Lock the vault to clear the open map.
11. Create a project whose description matches synthetic conversations spread across map pages. Run local inference, open the project in the map, and verify that its evidence shows all matching conversations, contributing terms, and saved messages. Remove a match, add a conversation from **All conversations**, and verify that your decisions survive a description edit, tagging run, and vault reopen. Return a conversation to the model's decision. Check that a project with zero matches is still selectable. Verify the **Inference Log** token total equals the per-record counts and completed history survives locking and reopening the vault.
12. Put synthetic conversation files in the standard provider directories and a synthetic text file in Documents. Launch the app and unlock the vault. Verify **Review Local Sources** lists the detected sources and paths with none selected. Choose **Not Now** and confirm no records appear. Relaunch, open the review from the dataset, select Codex and one other provider, and choose **Import Selected**. Confirm no folder picker appears for the AI histories and no records from unselected sources appear. Repeat with Documents and confirm macOS asks for folder access. Reopen the vault, add a new synthetic Codex message, and choose **Refresh Conversations**. Confirm it appears once. Move the Codex rollout to archived sessions and refresh again to check that it keeps the same interactions.
13. Launch an update-enabled build older than the macOS release in the public list while online. Confirm **Update app** displays the available version and opens its review when clicked. Confirm the current build shows no update notice. Relaunch offline and open the test vault.

## Prepare a public release

Prerequisites are a matching Developer ID Application identity with its private key in Keychain, a working notarytool Keychain profile, and an approved public source and download location.

For one-time tips, Ko-fi Free has no monthly charge or platform fee. Turn off Standard mode in **Settings → Payment**. PayPal or Stripe still charges for processing. [Ko-fi fee details](https://help.ko-fi.com/hc/en-us/articles/360002506494-Does-Ko-fi-take-a-fee)

If no notary profile exists, use `xcrun notarytool store-credentials bymyself-ai` locally. Enter the Apple Developer account and credential at the local prompt. Then run `security find-identity -v -p codesigning` and `xcrun notarytool history --keychain-profile "$BYMYSELF_NOTARY_PROFILE"`. Stop before release signing if either credential is unavailable.

Export `BYMYSELF_SIGNING_IDENTITY` and `BYMYSELF_NOTARY_PROFILE` with the approved values. The official build includes `https://ko-fi.com/xavierv` by default. For a custom build, `BYMYSELF_DONATION_URL` can override it with an approved HTTPS creator URL from Ko-fi or Buy Me a Coffee. Run the following from the release checkout. Stop before submitting the public release for notarization if the URL check fails.

```sh
: "${BYMYSELF_SIGNING_IDENTITY:?Developer ID Application identity required}"
: "${BYMYSELF_NOTARY_PROFILE:?Notary Keychain profile required}"
scripts/build-app
scripts/verify-app
test "$(plutil -extract BYMYSELFDonationURL raw -o - dist/bymyself.ai.app/Contents/Info.plist)" = 'https://ko-fi.com/xavierv'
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

Apple notarization checks for malicious components and signing issues. A third-party offline certification requires a separate assessor, agreed scope, and tests of the same signed artifact that is distributed. Until then, describe the verifiable controls. The vault process has no network entitlement, the update lookup uses a separate sandbox, and the vault can be imported, browsed, and exported offline. [Apple notarization documentation](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution) · [Apple App Sandbox documentation](https://developer.apple.com/documentation/xcode/configuring-the-macos-app-sandbox)
