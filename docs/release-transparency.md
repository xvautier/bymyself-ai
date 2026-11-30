# Release transparency

The public GitHub repository welcomes stars, issue reports, comments, and discussions. Readers can inspect and fork the source. `xvautier` alone commits changes and publishes official releases. See the [project maintenance policy](../CONTRIBUTING.md). [GitHub personal-repository permissions](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/repository-access-and-collaboration/permission-levels-for-a-personal-account-repository)

Installed versions of bymyself.ai that support update notices read the public release list at launch. **Update app** opens the official review for the newer version offered for the user's platform. The website lets users copy a prompt containing public GitHub links and decide whether to download and install the release. The website's copy button writes text to the clipboard. Users choose if and where to paste it.

## Set up the official repository

Use the public repository owned by `xvautier`'s personal GitHub account. Enable Issues and Discussions, and retain sole write access. In GitHub settings, review installed apps and workflow permissions for write access. Keep the MIT license and project maintenance policy visible.

For an initial publication, review the complete history being pushed. Keep private operational material, data, and credentials out of the public repository.

With the reviewed repository visible on GitHub, verify the account and repository owner before configuring feedback. Stop if the owner or visibility check fails.

```bash
set -euo pipefail
repo=xvautier/bymyself-ai
login=$(gh api user --jq .login)
test "$login" = xvautier
repo_access=$(gh repo view "$repo" --json owner,isPrivate,isArchived,viewerPermission \
  --jq '.owner.login == "xvautier" and .isPrivate == false and .isArchived == false and .viewerPermission == "ADMIN"')
test "$repo_access" = true
gh repo edit "$repo" --enable-issues --enable-discussions --enable-auto-merge=false
```

Verify that both feedback features are enabled and that direct write access belongs to the owner. Check **Settings → Integrations** and **Settings → Actions** for any automation that can write.

```bash
feedback=$(gh repo view "$repo" --json hasIssuesEnabled,hasDiscussionsEnabled \
  --jq '.hasIssuesEnabled and .hasDiscussionsEnabled')
test "$feedback" = true
collaborators=$(gh api --paginate "repos/$repo/collaborators?affiliation=direct&per_page=100" \
  --jq '.[] | select(.login != "xvautier") | .login')
invitations=$(gh api --paginate "repos/$repo/invitations?per_page=100" --jq '.[].id')
writable_keys=$(gh api --paginate "repos/$repo/keys?per_page=100" \
  --jq '.[] | select(.read_only != true) | .id')
test -z "$collaborators"
test -z "$invitations"
test -z "$writable_keys"
```

Expect both features enabled and empty results for other collaborators, invitations, and writable deploy keys. Stop before publishing releases if an unexpected account or integration can write. [GitHub CLI repository settings](https://cli.github.com/manual/gh_repo_edit) · [GitHub Discussions setup](https://docs.github.com/en/discussions/quickstart)

Before publishing the first official release, enable **Settings → General → Releases → Enable release immutability**. Draft a release and attach its artifacts before publishing it. GitHub protects the published tag and attached release assets when immutability is enabled. [GitHub immutable releases](https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/establish-provenance-and-integrity/prevent-release-changes)

## Prepare each release

Use a clean source checkout at the full commit SHA used to build the artifacts. The previous release's SHA is the comparison baseline. For the first release, the exact source tree is the baseline for future reviews. Include the full history of past reviews so a platform can keep offering its most recent verified build while another platform ships a newer one.

Complete the build, signing, and platform acceptance checks before marking any download as available. On macOS, run the [signing and notarization checks](release-app.md). Record the checks actually performed and the platform and architecture they cover. Add a plain-language explanation for each change, why it was made, and what it changes for the user. Use synthetic test data in any public evidence.

Write the release input JSON with specific details for the release. See the [0.2.0 example](releases/0.2.0.json). Keep the generated outputs outside the clean source checkout.

```json
{
  "summary": [
    "Closing the vault clears the search box and hides the last open result."
  ],
  "reviewQuestions": [
    "Trace the code that clears the search field on lock. Which data stays in the encrypted vault?"
  ],
  "changes": [
    {
      "title": "Clear search on lock",
      "reason": "A search can contain private words from your work.",
      "effect": "After reopening a locked vault, type the search again to see its results.",
      "paths": ["Sources/BYMYSELFApp/LibraryView.swift"]
    }
  ],
  "effects": {
    "network": "Compare the app entry points and network sandbox entitlements at both revisions.",
    "permissions": "State any new folder access or OS permissions, and when these are requested.",
    "localData": "Describe any settings, storage, encryption, or migration impact.",
    "dependencies": "List any added, removed, or upgraded dependencies and build tools."
  },
  "installation": {
    "requirements": "State the supported OS versions, architectures, and package verification steps.",
    "rollback": "Explain how to keep a previous app and whether it can reopen the vault after this update."
  },
  "verification": [
    "Name each executed check, platform, and result. List pending verification separately."
  ]
}
```

Run the generator from the project workspace with the release checkout and locally verified artifacts. Use new paths for the draft outputs. Omit `--base` only for the initial release. Repeat `--asset` for every platform in this release. Each file URL must use the exact version and filename on `https://bymyself.ai` or the official GitHub release.

To prepare notes and the copyable prompt while app builds are still being verified, use `--review-only` without app asset arguments. The generated files are review drafts. Generate them again with verified assets before publishing the release manifest.

```bash
set -euo pipefail
: "${BYMYSELF_GITHUB_REPOSITORY:?Use the official OWNER/REPO}"
: "${BYMYSELF_RELEASE_VERSION:?Use the exact release version}"
: "${BYMYSELF_RELEASE_SHA:?Use the full build commit SHA}"
: "${BYMYSELF_RELEASE_CHECKOUT:?Use the clean release source checkout}"
: "${BYMYSELF_RELEASE_INPUT:?Use completed release input JSON}"
review_work=$(mktemp -d)
release_args=(
  --repository "$BYMYSELF_GITHUB_REPOSITORY"
  --version "$BYMYSELF_RELEASE_VERSION" --head "$BYMYSELF_RELEASE_SHA"
  --source-tree "$BYMYSELF_RELEASE_CHECKOUT" --notes "$BYMYSELF_RELEASE_INPUT"
  --manifest site/releases.json --manifest-output "$review_work/releases.json"
  --notes-output "$review_work/release-notes.md"
)
if [[ -n ${BYMYSELF_PREVIOUS_RELEASE_SHA:-} ]]; then
  release_args+=(--base "$BYMYSELF_PREVIOUS_RELEASE_SHA")
fi
```

Include the notarized macOS ZIP if it is part of this release.

```bash
: "${BYMYSELF_VERIFIED_MAC_ZIP:?Use the notarized macOS ZIP}"
release_args+=(--asset macos "$BYMYSELF_VERIFIED_MAC_ZIP"
  "/releases/$BYMYSELF_RELEASE_VERSION/$(basename "$BYMYSELF_VERIFIED_MAC_ZIP")")
```

For a portable release, run the [portable browser acceptance checks](../portable/README.md) on each platform advertised. Build `BYMYSELF.ai.html` from the exact source checkout and place it at the root of `BYMYSELF.ai-portable.zip`. This example offers the same tested ZIP on Windows and Linux. You can also select `--portable macos` with a matching asset.

```bash
: "${BYMYSELF_VERIFIED_PORTABLE_ZIP:?Use the tested BYMYSELF.ai-portable.zip}"
release_args+=(
  --portable windows
  --asset windows "$BYMYSELF_VERIFIED_PORTABLE_ZIP" "/releases/$BYMYSELF_RELEASE_VERSION/BYMYSELF.ai-portable.zip"
  --portable linux
  --asset linux "$BYMYSELF_VERIFIED_PORTABLE_ZIP" "/releases/$BYMYSELF_RELEASE_VERSION/BYMYSELF.ai-portable.zip"
)
```

Include only platform and browser combinations that passed verification. To attach the standalone `BYMYSELF.ai.html` directly, use its exact official GitHub release asset URL and verify that GitHub delivers it as an attachment. Users run the downloaded file locally. The generator rebuilds the HTML from the pinned source checkout, checks its bytes, and tags each portable offer so the website can explain its browser-based protections.

```bash
scripts/release-review "${release_args[@]}"
```

Expect a release notes draft and a static manifest. Both include the optional release-specific review questions. The generated release notes include a prompt that readers can copy from GitHub. The generator checks local Git revisions, affected file paths, exact release URLs, the version sequence, and SHA-256 of the provided artifacts. Public links and platform signatures must be verified outside the generator. Stop if any source SHA, stated test, signature, download, or digest is in doubt.

## Publish and verify

Make the reviewed source commit and its tag public on the official repository. From the same Bash session, verify the account, repository visibility, commit, and tag before opening a draft.

```bash
release_repo="$BYMYSELF_GITHUB_REPOSITORY"
release_tag="v$BYMYSELF_RELEASE_VERSION"
test "$(gh api user --jq .login)" = "${release_repo%%/*}"
test "$(gh repo view "$release_repo" --json isPrivate,viewerPermission \
  --jq '.isPrivate == false and .viewerPermission == "ADMIN"')" = true
test "$(gh api "repos/$release_repo/commits/$release_tag" --jq .sha)" = "$BYMYSELF_RELEASE_SHA"
if [[ -n ${BYMYSELF_PREVIOUS_RELEASE_SHA:-} ]]; then
  test "$(gh api "repos/$release_repo/compare/$BYMYSELF_PREVIOUS_RELEASE_SHA...$BYMYSELF_RELEASE_SHA" \
    --jq .status)" = ahead
fi
```

If these checks pass, create a draft with the reviewed notes. Upload GitHub-hosted assets to the draft. Stage separately hosted assets with the same reviewed SHA-256 before making the draft public.

```bash
gh release create "$release_tag" --repo "$release_repo" --verify-tag --draft \
  --title "BYMYSELF.ai $BYMYSELF_RELEASE_VERSION" --notes-file "$review_work/release-notes.md"
gh release view "$release_tag" --repo "$release_repo" --json tagName,isDraft
```

Expect the exact tag and `"isDraft":true`. Verify every artifact attached to the draft and its checksum. Publish the reviewed draft, then confirm that its release notes and commit are publicly readable. [GitHub CLI release creation](https://cli.github.com/manual/gh_release_create) · [GitHub CLI release editing](https://cli.github.com/manual/gh_release_edit)

```bash
gh release edit "$release_tag" --repo "$release_repo" --draft=false --verify-tag
test "$(gh release view "$release_tag" --repo "$release_repo" --json isDraft --jq .isDraft)" = false
curl -fsSL "https://github.com/$release_repo/releases/tag/$release_tag" -o /dev/null
curl -fsSL "https://github.com/$release_repo/tree/$BYMYSELF_RELEASE_SHA" -o /dev/null
if [[ -n ${BYMYSELF_PREVIOUS_RELEASE_SHA:-} ]]; then
  curl -fsSL "https://github.com/$release_repo/compare/$BYMYSELF_PREVIOUS_RELEASE_SHA...$BYMYSELF_RELEASE_SHA" -o /dev/null
fi
```

Open each exact public download and compare its SHA-256 to the reviewed value. A code comparison explains what changed in source. A checksum verifies the bytes downloaded against the published asset. Stop before publishing the website if any link, file, or checksum fails verification.

Copy the reviewed manifest to `site/releases.json` and publish the website. Open each platform release review and copy its prompt. Verify that each prompt points to the version and full commit SHA shown in the download row. Launch an older installed version that supports update notices and confirm **Update app** opens the exact new version for its platform. Relaunch offline and confirm the vault remains usable. When a new download fails verification, remove its offer from the site and republish the last verified manifest.

Release notes and AI prompts refer to public material only. Include any limitations in the release explanation so users can make their own decision. Never ask anyone to upload a vault, a passphrase, local transcripts, or work conversations for release verification.
