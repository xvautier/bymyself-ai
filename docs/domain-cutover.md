# Make bymyself.ai the canonical address

Squarespace manages DNS for `bymyself.ai`. Use the existing GCP host for the cutover and keep `coompose.com` serving until the new address passes HTTPS verification.

## Verify the stage

When packaging the VM release, include `scripts/deploy-domain.sh` and `infra/edge/Caddyfile.transition` in the website archive. Set the release directory to the one currently serving the reviewed site.

```bash
set -euo pipefail
: "${BYMYSELF_OPERATOR_ACCOUNT:?Set the authorized GCP account}"
: "${BYMYSELF_ACTIVE_RELEASE:?Set the verified release directory on coompose-web}"
gcp=(--project=coompose-xv-prod --zone=us-central1-a --account="$BYMYSELF_OPERATOR_ACCOUNT")
release=$BYMYSELF_ACTIVE_RELEASE
[[ "$release" =~ ^/opt/coompose-releases/personal-dataset-[a-z0-9-]+$ ]]
ssh_command=(gcloud compute ssh coompose-web "${gcp[@]}" --tunnel-through-iap --ssh-flag=-oBatchMode=yes)
"${ssh_command[@]}" --command="sudo -n bash '$release/scripts/deploy-site.sh' verify"
gcloud compute addresses describe coompose-web --region=us-central1 \
  --project=coompose-xv-prod --account="$BYMYSELF_OPERATOR_ACCOUNT" --format='value(address,status)'
```

Expect exact website bytes and health on the existing host, and reserved IPv4 `34.58.82.201` in use by the same VM. Stop if any prerequisite differs. Validate the candidate Caddy configurations before changing DNS.

```bash
"${ssh_command[@]}" --command="sudo -n bash '$release/scripts/deploy-domain.sh' prepare"
"${ssh_command[@]}" --command="sudo -n test -f '$release/domain-prepared'"
```

Expect both configurations to pass with existing traffic unchanged.

## Change Squarespace web records

Save the authoritative web records and the current Squarespace DNS Settings before editing.

```bash
dns_rollback=$(mktemp -d)
for server in nse1.squarespacedns.com nse2.squarespacedns.com nse3.squarespacedns.com nse4.squarespacedns.com; do
    for host in bymyself.ai www.bymyself.ai; do
        for type in A AAAA CNAME TYPE65; do
            dig @"$server" "$host" "$type" +norecurse +noall +comments +answer +authority
        done
    done
done > "$dns_rollback/bymyself-dns-before.txt"
```

The last authoritative check on November 29, 2026 found no apex web records and no `www` record. Expect blank web records in the current dashboard. If the records differ, reconcile them and capture the exact prior values and TTLs before proceeding.

In **Domains → bymyself.ai → DNS → DNS Settings → Custom Records**, add the two records below. Complete the account reauthentication requested by Squarespace. [Squarespace DNS instructions](https://support.squarespace.com/hc/en-us/articles/31119879125645-DNS-records-for-web-hosting)

| Host | Type | Value |
| --- | --- | --- |
| `@` | A | `34.58.82.201` |
| `www` | CNAME | `bymyself.ai` |

Preserve mail, verification, domain-connect, and other records. Use a short TTL if the DNS dashboard allows it. Recursive DNS resolvers can temporarily retain earlier answers, including the absence of a record.

```bash
for server in nse1.squarespacedns.com nse2.squarespacedns.com nse3.squarespacedns.com nse4.squarespacedns.com; do
  test "$(dig +short "@$server" bymyself.ai A)" = 34.58.82.201
  test "$(dig +short "@$server" www.bymyself.ai CNAME)" = bymyself.ai.
  test -z "$(dig +short "@$server" bymyself.ai AAAA)"
  test -z "$(dig +short "@$server" bymyself.ai TYPE65)"
done
"${ssh_command[@]}" --command="sudo -n bash '$release/scripts/deploy-domain.sh' bridge"
```

Expect matching authoritative answers and the dual-domain edge configuration. The bridge also checks that the VM resolver reaches the reserved IP. If a recursive resolver still returns an earlier answer, wait for its cache to expire and retry. Caddy requests certificates through the existing public ports. [Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https)

## Verify and redirect

```bash
"${ssh_command[@]}" --command="sudo -n bash '$release/scripts/deploy-domain.sh' verify"
curl --noproxy '*' -fsS --max-time 15 https://bymyself.ai/ | cmp - site/index.html
curl --noproxy '*' -fsS --max-time 15 https://bymyself.ai/releases.json | cmp - site/releases.json
"${ssh_command[@]}" --command="sudo -n bash '$release/scripts/deploy-domain.sh' finalize"
for old_host in coompose.com www.coompose.com www.bymyself.ai; do
  test "$(curl --noproxy '*' -fsS --max-time 15 -o /dev/null -w '%{http_code} %{redirect_url}' \
    "https://$old_host/?from=redirect-check")" = '308 https://bymyself.ai/?from=redirect-check'
done
test "$(curl --noproxy '*' -fsS --max-time 15 https://bymyself.ai/health)" = ok
```

Stop before finalizing if either new hostname has invalid TLS or serves different bytes. The finalizer restores the dual-domain configuration if redirect verification fails. After a successful finalization, the following command restores both serving hostnames if a recovery is needed.

```bash
"${ssh_command[@]}" --command="sudo -n bash '$release/scripts/deploy-domain.sh' rollback"
```

To undo the bridge, first run the rollback command again while both hostnames still resolve to the VM. Expect `https://coompose.com/health` to return `ok`. Then remove the two custom records in Squarespace and restore the exact web records from the saved baseline. If the baseline had no web records, leave both names without web records. Repeat the authoritative queries and check the former site's HTTPS health before rolling back the static image.

## Forward buymyself.ai

Complete the BYMYSELF.ai HTTPS verification above first. In Squarespace, open **Domains → buymyself.ai → Website → Domain forwarding → Add rule**. Complete the account verification if prompted. Enter `bymyself.ai` without a URL scheme and select **Permanent Redirect (301)** and **Maintain paths**. If adding both `@` and `www` conflicts with the parking preset, save `@` first so Squarespace replaces its web defaults. Then edit the rule to add `www`.

Squarespace serves this redirect directly. It can take up to 48 hours for forwarding to update. [Squarespace forwarding guide](https://support.squarespace.com/hc/en-us/articles/214767107-Forwarding-a-domain)

```bash
test "$(curl --noproxy '*' -fsS --max-time 15 https://bymyself.ai/health)" = ok
for hostname in buymyself.ai www.buymyself.ai; do
  test "$(curl --noproxy '*' -fsS --max-time 15 -o /dev/null -w '%{http_code}' \
    "https://$hostname/health")" = 301
  for scheme in http https; do
    test "$(curl --noproxy '*' -fsSL --max-redirs 4 --max-time 15 -o /dev/null -w '%{http_code} %{url_effective}' \
      "$scheme://$hostname/health")" = '200 https://bymyself.ai/health'
  done
done
```

Both aliases must accept HTTPS with valid certificates and reach the corresponding HTTPS page on the canonical site. Squarespace currently returns a 301 to the canonical HTTP URL, which upgrades to HTTPS. If the forward points elsewhere, correct the rule in Squarespace and verify again.
