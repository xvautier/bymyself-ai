# Website preview

This app checkout mirrors the static pages and reviewed 0.8.1 manifest. Open `site/index.html` locally to inspect them. The app preview source archive and the public beta source archive are different files. Keep the existing public release archive paired with its own manifest.

Run the offline website checks from [the verification guide](release-app.md). A production release uses the separate website checkout, its validated package and its current deployment and rollback guide. The archived procedure below predates that split and must not be used for the preview.

## Historical deployment procedure

The current production target is the `coompose-web` VM in `coompose-xv-prod`, zone `us-central1-a`. Its Caddy service terminates HTTPS and proxies the apex domain to the static container on `127.0.0.1:3000`. This procedure publishes a new version while the VM serves the site. After the DNS migration, use the [Firebase Hosting procedure](firebase-hosting.md).

Each release captures the previous static image and its live homepage checksum for rollback. The [domain cutover procedure](domain-cutover.md) covers the new canonical hostname and the redirects from the former domain.

## Verify prerequisites

Use Bash and an authorized GCP account with VM discovery, IAP SSH, file upload, and passwordless sudo for the rollout commands. The VM needs Docker with Compose wait support, Bash, curl, GNU coreutils, Python 3, and flock. The existing Caddy and app must be healthy, and host loopback port 13000 must be available for the candidate. The only image prerequisite is `caddy:2-alpine`, already used by the TLS service.

From the root of the reviewed checkout, set the authorized account and run the read-only checks.

```bash
set -euo pipefail
: "${BYMYSELF_OPERATOR_ACCOUNT:?Set the authorized GCP account first}"
site_host="${BYMYSELF_ACTIVE_SITE_HOST:-bymyself.ai}"
vm=coompose-web
gcp=(--project=coompose-xv-prod --zone=us-central1-a --account="$BYMYSELF_OPERATOR_ACCOUNT")
gcloud compute instances describe "$vm" "${gcp[@]}" --format='value(status)'
gcloud compute ssh "$vm" "${gcp[@]}" --tunnel-through-iap --command='
  set -e
  sudo -n docker compose version
  sudo -n docker inspect --format "{{.State.Health.Status}}" coompose-app-1
  sudo -n docker inspect --format "{{.State.Running}}" coompose-caddy-1
  sha256sum /opt/coompose/Caddyfile
'
curl --noproxy '*' -fsS --max-time 15 "https://$site_host/health"
shasum -a 256 Caddyfile infra/edge/Caddyfile.legacy
```

Expect `RUNNING`, a Compose version, `healthy`, `true`, and a successful HTTPS health response. The edge hash must match either the canonical configuration or the original configuration before cutover. To deploy before the domain move, set `BYMYSELF_ACTIVE_SITE_HOST=coompose.com`. Finish a domain transition before staging another site revision.

## Package and prepare

This sends only the static website and its release configuration to the VM. Keep the same terminal session for the remaining steps.

```bash
release="personal-dataset-$(date -u +%Y%m%d%H%M%S)"
release_dir="/opt/coompose-releases/$release"
work=$(mktemp -d)
archive="$work/$release.tar.gz"
files=(.dockerignore Dockerfile Caddyfile Caddyfile.site compose.yaml
       scripts/deploy-site.sh infra/edge/Caddyfile.legacy site/index.html site/trust.html site/styles.css site/icon.png
       site/app.js site/releases.json)
context="$work/context"
mkdir -p "$context/site/source"
COPYFILE_DISABLE=1 tar -cf - "${files[@]}" | (cd "$context" && tar -xf -)
scripts/deploy-hosting source-zip --output "$context/site/source/BYMYSELF.ai-source.zip"
(cd "$context/site/source" && shasum -a 256 BYMYSELF.ai-source.zip > BYMYSELF.ai-source.zip.sha256)
files+=(site/source/BYMYSELF.ai-source.zip site/source/BYMYSELF.ai-source.zip.sha256)
(cd "$context" && COPYFILE_DISABLE=1 tar -czf "$archive" "${files[@]}")
digest=$(shasum -a 256 "$archive" | cut -d ' ' -f 1)
remote=$(gcloud compute ssh "$vm" "${gcp[@]}" --tunnel-through-iap \
  --command='umask 077; mktemp -d /tmp/coompose-site.XXXXXXXX')
[[ "$remote" =~ ^/tmp/coompose-site\.[A-Za-z0-9]+$ ]]
remote_archive="$remote/$release.tar.gz"
gcloud compute scp "${gcp[@]}" --tunnel-through-iap "$archive" "$vm:$remote_archive"
gcloud compute ssh "$vm" "${gcp[@]}" --tunnel-through-iap --command="
  set -e
  printf '%s  %s\\n' '$digest' '$remote_archive' | sha256sum -c -
  sudo -n install -d -o root -g root -m 700 /opt/coompose-releases
  sudo -n mkdir -m 700 '$release_dir'
  sudo -n tar --extract --gzip --file '$remote_archive' --directory '$release_dir' \
    --no-same-owner --no-same-permissions -- ${files[*]}
  sudo -n bash '$release_dir/scripts/deploy-site.sh' prepare
"
```

Expect a verified archive, exact homepage and asset matches on port 13000, a successful health check, and 404 responses for retired routes. The script captures the previous effective Compose model, running image, and homepage checksum under the root-only release directory. Stop if preparation fails. Inspect the error and create a fresh release directory for the retry.

## Activate and verify

This recreates the existing upstream container. Allow for a brief availability interruption while it starts. The script restores the previous upstream if activation checks fail.

```bash
gcloud compute ssh "$vm" "${gcp[@]}" --tunnel-through-iap \
  --command="sudo -n bash '$release_dir/scripts/deploy-site.sh' activate"
```

Expect a healthy upstream serving the exact staged files and the same Caddy instance. The activation checks also exercise HTTPS using the VM’s Caddy listener and confirm the `www` redirect. Then verify the public endpoints from the initiating machine.

```bash
for file in index.html trust.html styles.css icon.png app.js releases.json \
  source/BYMYSELF.ai-source.zip source/BYMYSELF.ai-source.zip.sha256; do
  asset_path=$file
  if [[ "$file" == index.html ]]; then asset_path=; elif [[ "$file" == trust.html ]]; then asset_path=trust; fi
  curl -fsS --max-time 10 "https://$site_host/$asset_path" | cmp - "$context/site/$file"
done
[[ "$(curl -fsS --max-time 10 "https://$site_host/health")" == ok ]]
for retired_route in /library /api /mcp /feed.xml /Caddyfile.site /themes.css /spatial.css /spatial.js; do
  [[ "$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' "https://$site_host$retired_route")" == 404 ]]
done
[[ "$(curl -fsS --max-time 10 -o /dev/null -w '%{http_code} %{redirect_url}' \
  "https://www.$site_host/")" == "308 https://$site_host/" ]]
```

The commands exit successfully if public responses match the staged version. If they fail, use the rollback below and verify legacy HTTPS health. Retain the release directory and both tagged images while rollback remains an option.

## Roll back

```bash
gcloud compute ssh "$vm" "${gcp[@]}" --tunnel-through-iap \
  --command="sudo -n bash '$release_dir/scripts/deploy-site.sh' rollback"
curl -fsS --max-time 10 "https://$site_host/health"
```

Expect the previous image and Compose file, the same TLS container, and a homepage matching the saved checksum. If recovery fails, stop and inspect the protected release directory and the app container logs.
