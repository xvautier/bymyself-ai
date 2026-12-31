# Deploy the bymyself.ai website

The personal Google Cloud project `coompose-xv-prod` hosts `coompose-web` in `us-central1-a`. The existing Caddy service terminates TLS. It forwards the apex domain to a read-only static container on loopback port 3000. This procedure replaces that container. DNS, billing, hardware services, email, application data and the public GitHub release stay unchanged.

## Check the static site offline

The website uses static download links so the choices and checksums are visible before any script runs. Keep the reviewed `release-manifest.json` verbatim in `site/releases.json`. Match the beta label, release notes, pinned GitHub references and every download card in `site/index.html` and `site/trust.html` to that release. Each available archive needs one card with its platform, versioned anchor, exact URL and SHA-256. Omit unavailable builds. Keep examples of unreleased features labeled as previews.

From the website checkout, use Python 3 and a local Node installation with Playwright and Chromium already installed. If Chromium lives outside Playwright’s normal location, set `BYMYSELF_TEST_CHROMIUM` to its executable path.

```bash
python3 -I scripts/test_vault_downloads.py
node --check site/app.js
node scripts/verify-continuity-site.cjs
```

Expect the Python tests to pass, Node to report no syntax errors and the browser check to print `PASS`. The browser uses a temporary offline context with a simulated clipboard. It exercises the fictional project, support links, keyboard controls, citations and reviewed copy at multiple widths. Stop on any mismatch. These checks cannot establish whether GitHub serves the reviewed release.

## Check the destination

Use Bash in the reviewed website checkout. Set `BYMYSELF_OPERATOR_ACCOUNT` to the authorized personal account explicitly. Use the private rollout directory for the **active** deployment as `BYMYSELF_PREVIOUS_RECEIPT`. It must include `commit`, `stage-directory` and the exact `context/site` files. Never commit receipts, secrets or login details.

The operator needs IAP SSH, the trusted VM host key, upload permission and non-interactive sudo. Have Git, Python 3, shasum, curl, dig, tar, Google Cloud CLI and Docker available. Check that the local Docker daemon already has the reviewed Caddy base image. Ensure the existing host can recover the previous service before publishing a new release or changing production.

```bash
set -euo pipefail
: "${BYMYSELF_OPERATOR_ACCOUNT:?Set the approved personal account}"
: "${BYMYSELF_PREVIOUS_RECEIPT:?Set the path to the current deployment receipt}"
export BYMYSELF_OPERATOR_ACCOUNT BYMYSELF_PREVIOUS_RECEIPT
docker image inspect caddy:2-alpine --format '{{.Id}}'
scripts/rollout-vault-site plan
```

Expect the exact previous public assets, headers and redirects, the approved VM identity, a healthy app, unchanged edge configuration, available candidate port 13000 and the previous image. Stop on any mismatch. The first migration checks all three prior product images and the specifications page. Later migrations check that those images return 404 and the old specifications URLs redirect home.

## Package and exercise the candidate

Use a clean website commit descended from the previous commercial launch at `fae8bf41c2a2422316d5dd0e16984f0d7814dd1e`. Copy the reviewed `release-manifest.json` verbatim into `site/releases.json` before committing. Set `BYMYSELF_SOURCE_ZIP` to the matching `bymyself.ai-source.zip` artifact. Use a fresh private directory outside the checkout for the new receipt. Keep it through the recovery period.

```bash
: "${BYMYSELF_SOURCE_ZIP:?Select the verified release source archive}"
: "${BYMYSELF_RECEIPT_PARENT:?Select the private directory for rollout records}"
work=$(mktemp -d "$BYMYSELF_RECEIPT_PARENT/website.XXXXXXXX")/rollout
scripts/rollout-vault-site package "$work" "$BYMYSELF_SOURCE_ZIP"
scripts/rollout-vault-site plan "$work"
image="bymyself-site-review:$(git rev-parse --short=12 HEAD)"
docker build --network=none --pull=false -t "$image" "$work/context"
docker run --rm --network none --entrypoint caddy "$image" \
  validate --config /etc/caddy/Caddyfile --adapter caddyfile
```

Packaging checks the committed inputs, archive contents, source checksum, manifest, release notes URL and static download cards. The release guard admits the exact 0.7.1 fallback with its matching site or the reviewed 0.8.1 release. A later version needs an explicit review of the guards in `scripts/verify-vault-downloads` and `scripts/rollout-vault-site`. The second plan also checks release continuity. Both plan commands leave production unchanged and work before publishing to GitHub.

Expect Caddy to report a valid configuration. Review the site on a phone and desktop, including keyboard navigation, privacy, citations, the selected release, digest display and each enabled download link. Confirm the retired hardware pages and unverified inquiry routes are absent. Stop on any incorrect link, overstated compatibility or isolation claim, or missing recovery prerequisite.

## Check the public release and activate

Complete the [release checks](release-transparency.md) first. Require the immutable public GitHub release to target the exact full source commit. Verify each public archive and its platform acceptance evidence separately. The runner checks published asset digests and metadata for the source, manifest and all active downloads. It does not qualify native apps.

```bash
scripts/rollout-vault-site preflight "$work"
```

Expect verified public artifacts and a matching production baseline. Stop on any error. A changed checkout, release or active website requires a new review. After a successful preflight, run the authorized deployment.

```bash
scripts/rollout-vault-site deploy "$work"
scripts/rollout-vault-site verify "$work"
```

Deployment repeats preflight, captures the recovery image and Compose settings, then tests the isolated candidate on port 13000. It rechecks the baseline before switching the app. A short interruption is possible while the app restarts. Expect a healthy service, identical bytes for all eight assets, valid headers, three legacy domain redirects, redirects to the homepage for `/specs`, `/specs/` and `/specs.html`, and 404 responses for the old images and private routes.

Check the live site from a browser. Record the commit, stage path, verification time and results in the private directory. Retain the VM stage and saved images. Avoid rerunning a used package. A failure during activation or initial public verification triggers recovery. On errors, read the logs to see whether the prior public site is already restored before attempting any other change.

## Roll back a verified deployment

Use the same new receipt and the original operator account, only while this deployment is active. Stop if a more recent deployment is present or the host or Compose files changed.

```bash
scripts/rollout-vault-site rollback "$work"
```

Expect the prior image and Compose configuration, the unchanged TLS service, and public pages, downloads and route behavior matching the saved predecessor. Retain the local receipt and protected VM directory for diagnosis if recovery fails. Rolling back the website leaves published releases available on GitHub.
