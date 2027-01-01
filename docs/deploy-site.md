# Deploy the bymyself.ai website

The personal Google Cloud project `coompose-xv-prod` hosts `coompose-web` in `us-central1-a`. The existing Caddy service terminates TLS. It forwards the apex domain to a read-only static container on loopback port 3000. This procedure replaces that container. DNS, billing, hardware services, email, application data and the public GitHub release stay unchanged.

## Check the static site offline

The static download cards remain readable with JavaScript disabled. Use the reviewed Desktop Vault 0.10.0 and Server 0.3.0 assets from the same full commit. The renderer verifies each available ZIP, the PYZ, its SHA-256 manifest and the original vault manifest. Never substitute an assembly kit, a file from another commit or a synthetic rehearsal. Keep unverified targets unavailable. The source ZIP installed on the website must match the release archive byte for byte.

From the website checkout, use Bash, Python 3.11 or newer, Node with local Playwright, and an installed Chromium. Set `BYMYSELF_TEST_CHROMIUM` to the browser executable if Playwright cannot find it in its normal cache. Set `BYMYSELF_PREVIOUS_RECEIPT` to the protected receipt for the active website.

```bash
set -euo pipefail
: "${BYMYSELF_PREVIOUS_RECEIPT:?Set the previous rollout directory}"
export BYMYSELF_PREVIOUS_RECEIPT
bash -n scripts/rollout-vault-site
bash -n scripts/deploy-site.sh
python3 -I -B scripts/test_vault_downloads.py
node --check site/app.js
mkdir -p dist
trial=$(mktemp -d "$PWD/dist/check.XXXXXXXX")/fixture
python3 -I -B scripts/test_vault_downloads.py --rehearse "$trial"
scripts/rollout-vault-site rehearse "$trial"
node scripts/verify-continuity-site.cjs "$trial/site"
```

Expect successful Python and browser tests, a byte-checked rehearsal archive and a validated transition from the last public release. The rehearsal uses mock data, the real previous receipt and no network. It deliberately creates no deployable receipt. Stop on any mismatch.

## Bind the production site to its artifacts

Set the two asset directory paths and the app source commit before continuing. Review the pending website changes first. The renderer replaces only `site/index.html`, `site/trust.html` and `site/releases.json` after checking the inputs. It can also stage a separate copy in a new directory with `--output PATH`.

```bash
: "${BYMYSELF_VAULT_ASSETS:?Set the path to the reviewed vault assets}"
: "${BYMYSELF_SERVER_ASSETS:?Set the path to the reviewed Server assets}"
: "${BYMYSELF_APP_COMMIT:?Set the full release source commit}"
python3 -I -B scripts/prepare-continuity-site "$BYMYSELF_VAULT_ASSETS" "$BYMYSELF_SERVER_ASSETS" "$BYMYSELF_APP_COMMIT"
cmp "$BYMYSELF_VAULT_ASSETS/release-manifest.json" site/releases.json
BYMYSELF_SOURCE_ZIP="$BYMYSELF_VAULT_ASSETS/bymyself.ai-source.zip"
python3 -I -B scripts/test_vault_downloads.py
node scripts/verify-continuity-site.cjs
git diff --check
```

Confirm the two versions, exact source revision, available editions, verified checksums and links. The browser checks exercise the three project matching modes, the four guides and their offline text exports, the fictional handoff, its citations, consent controls, model setup and edition picker at multiple widths. No external link is followed. Verify the approved model URL and its separate license independently before publishing. Stop on a stale label, changed digest or unexpected connection. Save the validated website changes as a reviewed local commit before packaging.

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

Use a clean website commit descended from the verified 0.9.0 deployment at `94eda26951d0272b95e6e74b3e3a4aa2311a2d5b`. Set `BYMYSELF_SOURCE_ZIP` to the matching `bymyself.ai-source.zip` artifact. Use a fresh private directory outside the checkout for the new receipt. Keep it through the recovery period.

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

Packaging checks the committed inputs, archive contents, source checksum, manifest, release notes URL and static download cards. The guard recognizes historical 0.7.1, 0.8.1 and 0.9.0 recovery archives and the reviewed 0.10.0 release. The 0.10.0 comparison must begin at `92968be9d234684d8982c53075949049e2dce048` and preserve all earlier reviews. A later version needs an explicit review of the guards in `scripts/verify-vault-downloads` and `scripts/rollout-vault-site`. The second plan also checks release continuity. Both plan commands leave production unchanged and work before publishing to GitHub.

Expect Caddy to report a valid configuration. Review the site on a phone and desktop, including keyboard navigation, privacy, citations, the selected release, digest display and each enabled download link. Confirm the retired hardware pages and unverified inquiry routes are absent. Stop on any incorrect link, overstated compatibility or isolation claim, or missing recovery prerequisite.

## Check the public release and activate

Complete the [release checks](release-transparency.md) first. Require both immutable GitHub releases, `v0.10.0` and `server-v0.3.0`, to target the same exact full source commit. Verify each public archive and its platform acceptance evidence separately. The runner checks published asset digests and metadata for the source archive, release manifest, available vault downloads, Server executable and Server checksum file. It does not qualify native apps.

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

Expect the prior image and Compose configuration, the unchanged TLS service, and public pages, downloads and route behavior matching the saved predecessor. Retain the local receipt and protected VM directory for diagnosis if recovery fails. Rolling back the website leaves both published releases available on GitHub.
