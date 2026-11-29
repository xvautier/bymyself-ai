# GCP delivery for BYMYSELF.ai

Firebase Hosting serves the public landing page and release files on the existing Google Cloud project. It terminates HTTPS, serves versioned static assets, and can restore a previous Hosting release. The macOS app keeps its vault and scanner on the Mac. The donation icon hands the configured creator URL to the browser when clicked. Neither feature needs a server.

## Prerequisites

- The target project is `coompose-xv-prod`. Use an authorized Google account with Firebase Hosting administration and service quota access in that project.
- The project is linked to Cloud Billing. Firebase Hosting currently includes 10 GB of storage and 10 GB/month of transfer at no cost. Usage above those limits can incur charges on a billed project. Check usage before publishing large artifacts. [Firebase Hosting quotas and pricing](https://firebase.google.com/docs/hosting/usage-quotas-pricing)
- Project activation is a one-time change. Firebase cannot be fully removed from an existing Google Cloud project after activation. Wait for the owner's explicit approval. If needed, the account holder must accept the Firebase terms in the Firebase console. Keep optional Analytics off. [Adding Firebase to an existing project](https://firebase.google.com/docs/projects/use-firebase-with-existing-cloud-project)
- Identify a Squarespace DNS operator who can edit `bymyself.ai`. Its required ownership and certificate DNS records come from the Hosting service after the domain is attached. Have access to both provider dashboards before scheduling the traffic switch. [Squarespace DNS instructions](https://support.squarespace.com/hc/en-us/articles/360002101888-Edit-your-domain-s-DNS-records)
- Confirm the old VM and its IP are available for DNS rollback. The old Ollama container is stopped and its model files remain on the VM.

## Prepare and stage

Run in Bash from the repository root.

```bash
set -euo pipefail
: "${BYMYSELF_OPERATOR_ACCOUNT:?Set the authorized GCP account}"
project=coompose-xv-prod
hosting_args=(--project "$project" --account "$BYMYSELF_OPERATOR_ACCOUNT")
work=$(mktemp -d)
receipt="$work/hosting-receipt.json"

gcloud projects describe "$project" --account "$BYMYSELF_OPERATOR_ACCOUNT" --format='value(lifecycleState)'
gcloud billing projects describe "$project" --account "$BYMYSELF_OPERATOR_ACCOUNT" --format='value(billingEnabled)'
gcloud services list --enabled "${hosting_args[@]}" \
  --filter='config.name=(firebase.googleapis.com firebasehosting.googleapis.com)' \
  --format='value(config.name)'
scripts/deploy-hosting plan
```

Expect `ACTIVE`, `True`, both Firebase APIs, the allowlisted website files, and the generated source archive and checksum. A Firebase management/Hosting 404 for the project after enabling the APIs means Firebase still has to be added. Once approved, use **Add Firebase to Google Cloud project** in the Firebase console and select `coompose-xv-prod`. Stop before staging if the console reports missing access or the Firebase site's default domain cannot be provisioned. Keep the current VM running.

```bash
scripts/deploy-hosting stage "${hosting_args[@]}" --receipt "$receipt"
scripts/deploy-hosting promote "${hosting_args[@]}" --receipt "$receipt"
scripts/deploy-hosting verify --receipt "$receipt" --base-url https://coompose-xv-prod.web.app
```

Staging publishes a temporary preview and verifies its asset bytes, health, and content headers. Verify the printed preview URL before promoting it. Promotion replaces Firebase's default live release. Complete the [canonical domain move](domain-cutover.md) first so the existing VM is a verified rollback target for `bymyself.ai`. Stop if the default-domain verification fails and leave DNS unchanged.

## Attach domains and prepare certificates

```bash
scripts/hosting-domains plan "${hosting_args[@]}"
scripts/hosting-domains attach "${hosting_args[@]}"
scripts/hosting-domains status "${hosting_args[@]}" > "$work/hosting-domains.json"
dig @nse1.squarespacedns.com bymyself.ai A +noall +answer
dig @nse1.squarespacedns.com www.bymyself.ai CNAME +noall +answer
```

Expect `bymyself.ai` to serve the Hosting site and `www.bymyself.ai` to redirect to the apex. After the hostname move, expect `@ A 34.58.82.201` and `www CNAME bymyself.ai.`. Save fresh authoritative answers and TTLs before changing them.

Open each domain in the Firebase Hosting console and use **Advanced Setup**. In Squarespace, add only the exact Firebase ownership and ACME DNS challenge records. If requested, also add the exact CAA entries. Leave web routing records and other DNS records in place during certificate provisioning. Wait for the domains to report certificate readiness. Do not substitute a generic Firebase IP for the values issued for these mappings. [Firebase Advanced Setup](https://firebase.google.com/docs/hosting/custom-domain)

Use the actual Firebase IPv4 routing answer for each host to test the new endpoint with the production hostname before changing DNS.

```bash
: "${BYMYSELF_FIREBASE_APEX_IP:?Use the Firebase IPv4 value for the apex}"
: "${BYMYSELF_FIREBASE_WWW_IP:?Use the Firebase IPv4 value for www}"
curl --noproxy '*' -fsS --max-time 15 \
  --resolve "bymyself.ai:443:$BYMYSELF_FIREBASE_APEX_IP" https://bymyself.ai/ -o "$work/firebase-apex.html"
cmp site/index.html "$work/firebase-apex.html"
curl --noproxy '*' -fsS --max-time 15 -o /dev/null -w '%{http_code} %{redirect_url}\n' \
  --resolve "www.bymyself.ai:443:$BYMYSELF_FIREBASE_WWW_IP" https://www.bymyself.ai/
```

Expect valid public TLS, an exact homepage match, and `301 https://bymyself.ai/` for `www`. Stop if the cert or content checks fail. Keep the legacy routing records until this gate passes.

## Switch and verify production

In Squarespace, replace only the conflicting web-routing records with the exact records from the Firebase domain setup. Preserve the ownership TXT for certificate renewals. Check the apex and www against all four authoritative nameservers and multiple public resolvers.

```bash
for resolver in nse1.squarespacedns.com nse2.squarespacedns.com nse3.squarespacedns.com nse4.squarespacedns.com 8.8.8.8 1.1.1.1; do
  for domain in bymyself.ai www.bymyself.ai; do
    for record_type in A AAAA CNAME; do
      dig "@$resolver" "$domain" "$record_type" +noall +answer
    done
  done
done
scripts/deploy-hosting verify --receipt "$receipt" --base-url https://bymyself.ai
curl --noproxy '*' -fsS --max-time 15 -o /dev/null -w '%{http_code} %{redirect_url}\n' https://www.bymyself.ai/
```

Expect DNS and TLS for both hosts, an exact published payload, valid release downloads if any are in the receipt, and `301 https://bymyself.ai/`. Run the checks from a second client. If public verification fails, restore the saved Squarespace A and CNAME records and confirm old TLS and content. Before retiring the VM, migrate and verify the redirect from both former Coompose hostnames or explicitly retire those aliases. Keep the VM available through at least the longest pre-change TTL and until the decommission gates and data-retention decision in [the retirement runbook](retire-legacy-gcp.md) have passed.

## Publish subsequent releases

Stage a new Hosting preview for each change. Use a new receipt path. Pass a reviewed public release directory with `--releases` when publishing the matching source or a reviewed app package. Use [the release review workflow](release-transparency.md) to record exact GitHub references and checksums. Preserve published immutable version directories in the staging directory when adding a new version.

```bash
mkdir -p "$work/releases/0.1.0"
scripts/deploy-hosting source-zip --output "$work/releases/0.1.0/BYMYSELF.ai-source.zip"
scripts/deploy-hosting plan --releases "$work/releases"
scripts/deploy-hosting stage "${hosting_args[@]}" --receipt "$work/source-release.json" --releases "$work/releases"
scripts/deploy-hosting promote "${hosting_args[@]}" --receipt "$work/source-release.json"
scripts/deploy-hosting verify --receipt "$work/source-release.json" --base-url https://bymyself.ai
```

The versioned download and its independent checksum are `/releases/0.1.0/BYMYSELF.ai-source.zip` and `/releases/0.1.0/BYMYSELF.ai-source.zip.sha256`. Add a notarized native build as `BYMYSELF.ai-macOS.zip` or a reviewed portable archive as `BYMYSELF.ai-portable.zip`, then stage with a new receipt. The deployment script rejects replacing or dropping an already published archive.

If a Firebase release fails after the DNS migration, use the previous Firebase release recorded in the receipt or the Hosting console's **Release history → Roll back**. Re-run public DNS, TLS, and payload verification after recovery. [Firebase release management](https://firebase.google.com/docs/hosting/manage-hosting-resources)
