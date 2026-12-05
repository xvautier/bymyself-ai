# Roll out the Bymyself One website

Production serves the site through Caddy on the existing `coompose-web` GCP instance. HTTPS, legacy redirects, the current 0.7.1 release manifest, and the exact source archive remain in place. The commercial launch does not need a Firebase deployment, web DNS migration, application update, new service, or database migration.

## Validate before changing production

1. For a release with public inquiry links, complete the [commercial email procedure](commercial-contact.md) and record a received test message in the private release log. Confirm sales, technical, partner and interest links resolve to the verified recipient and have clear subjects. Stop until receipt is confirmed. With the owner's explicit approval, the redesign can precede inbox verification if the homepage contact section bears `data-commercial-contact="pending"`, visibly says “Commercial inquiries open soon.”, and the packaged HTML contains no email links or commercial contact address.
2. Review the browser candidate on phone and desktop, including keyboard focus, heading and contrast checks, the release chooser, Trust page, sample library, update history, and offline and physical-update copy. Confirm the planned status and concept labels. Verify the published macOS, Linux x64, and source links against the 0.7.1 release manifest and GitHub digests. Windows stays paused per that manifest. [0.7.1 release](https://github.com/xvautier/bymyself-ai/releases/tag/v0.7.1)
3. Use a clean, reviewed website commit descended from `7dde03dc29f54e05d7699ce1d6ddf446d2dda965`. The launch runner is pinned to the production instance identity and this release baseline. If the release, VM, aliases or edge policy changed, reconcile the baseline and revalidate before any state-changing phase. Use the authorized GCP account with existing IAP SSH, trusted host key, and non-interactive sudo. The candidate port, Docker and existing Caddy base image must be available. The runner checks these prerequisites before uploading a release.
4. Verify the Specs page at `/specs`, including its return links and the distinction between reference hardware and verified features. When changing a preview offer, open the public release and download its exact ZIP and checksum. Compare the downloaded digest with the release record and verify Apple’s stapled ticket before enabling the site link. [Mac release procedure](release-app.md#publish-a-mac-device-pairing-preview)

## Package the reviewed site

Run in Bash from the reviewed checkout. Keep the generated private work directory through the recovery period.

```bash
set -euo pipefail
work=$(mktemp -d)
source_zip="$work/bymyself.ai-source.zip"
release_url=https://github.com/xvautier/bymyself-ai/releases/download/v0.7.1
curl --noproxy '*' -fLsS --max-time 60 "$release_url/bymyself.ai-source.zip" -o "$source_zip"
scripts/rollout-commercial-site package "$work/rollout" "$source_zip"
```

Expect a package message bearing the reviewed commit SHA. The runner verifies the published source hash, packages only the allowlisted website files from the commit, and saves a package checksum. Stop if a required asset is missing or the manifest changed. Before production use, verify the image builds locally with the Caddy base image available.

```bash
docker build --network=none --pull=false -t bymyself-commercial-candidate "$work/rollout/context"
docker run --rm --network none --entrypoint caddy bymyself-commercial-candidate \
  validate --config /etc/caddy/Caddyfile --adapter caddyfile
```

Expect a successful build and `Valid configuration`. The VM also runs the staged image in an isolated candidate before it may go live.

## Deploy and verify

Set `BYMYSELF_OPERATOR_ACCOUNT` to the approved GCP identity. For the public inquiry release, set `BYMYSELF_CONTACT_TEST_ID` to the ID of the actual inbox verification record from step 1. Keep the test ID private. The runner checks DNS propagation separately and prints no message content.

```bash
: "${BYMYSELF_OPERATOR_ACCOUNT:?Set the approved account}"
: "${BYMYSELF_CONTACT_TEST_ID:?Set the ID of the observed inbox delivery}"
export BYMYSELF_OPERATOR_ACCOUNT BYMYSELF_CONTACT_TEST_ID
scripts/rollout-commercial-site deploy "$work/rollout"
scripts/rollout-commercial-site verify "$work/rollout"
```

For the separately approved pending inquiry release, use the following command. The runner checks the homepage, Trust and Specs pages directly in the deployment archive before uploading and checks again before activation. Once inbox delivery is verified, remove the pending marker and notice, restore the verified inquiry links, package the new commit in a fresh work directory, and use the public inquiry command above.

```bash
: "${BYMYSELF_OPERATOR_ACCOUNT:?Set the approved account}"
export BYMYSELF_OPERATOR_ACCOUNT
BYMYSELF_CONTACT_PENDING_APPROVED=1 scripts/rollout-commercial-site deploy "$work/rollout"
scripts/rollout-commercial-site verify "$work/rollout"
```

Expect the old site's bytes to match the saved baseline, then a verified candidate, followed by exact public matches for the new site assets and preserved download. Public verification includes apex health, security headers, all three `www`/legacy redirects, and 404s for retired routes and private paths. Failed activation or public verification triggers recovery and checks the old public bytes. Stop on any failure and retain the logs and receipt. Retrieve the new page in a public browser after verification and exercise the same paths. Record the commit, VM stage location, verification time and results in the release log.

## Restore the previous website

If the new website has a functional regression, use the same private work directory while its release is still active.

```bash
scripts/rollout-commercial-site rollback "$work/rollout"
```

Expect the saved Compose configuration and app image, followed by exact previous public pages and manifest, functioning HTTPS and redirects, and the same Caddy edge. If the VM refuses rollback because production advanced, stop and identify the currently active release's recovery receipt. Keep the private stage and its tagged images until the recovery window closes. Website rollback leaves published GitHub archives and mail routing in place. Follow the separate email runbook if email also needs to be reverted.
