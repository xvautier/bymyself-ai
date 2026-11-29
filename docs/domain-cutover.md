# Make bymyself.ai the canonical address

The static BYMYSELF.ai site is staged on the existing GCP host. Squarespace manages DNS for both domains. Keep the former domain's DNS pointing to the existing host so Caddy can send a permanent redirect after the new address passes HTTPS verification.

## Verify the stage

```bash
set -euo pipefail
: "${BYMYSELF_OPERATOR_ACCOUNT:?Set the authorized GCP account}"
gcp=(--project=coompose-xv-prod --zone=us-central1-a --account="$BYMYSELF_OPERATOR_ACCOUNT")
release=/opt/coompose-releases/personal-dataset-20261127-self-build-v1
ssh_command=(gcloud compute ssh coompose-web "${gcp[@]}" --tunnel-through-iap --ssh-flag=-oBatchMode=yes)
"${ssh_command[@]}" --command="sudo -n bash '$release/scripts/deploy-site.sh' verify"
"${ssh_command[@]}" --command="sudo -n test -f '$release/domain-prepared'"
gcloud compute addresses describe coompose-web --region=us-central1 \
  --project=coompose-xv-prod --account="$BYMYSELF_OPERATOR_ACCOUNT" --format='value(address,status)'
```

Expect exact website bytes and health on the existing host, validated edge configurations, and reserved IPv4 `34.58.82.201` in use by the same VM. Stop if any prerequisite differs.

## Change Squarespace web records

Open **Domains → bymyself.ai → DNS → DNS Settings**. Record the existing web records before editing. Replace the Squarespace website-default apex A records with one new record, and replace the default www CNAME. If the default rows are shown as a preset, remove only **Squarespace Defaults**. That preset also contains the parking service's HTTPS record, which publishes its IPv4 hints. Squarespace may require account-holder two-factor verification before changing the preset.

| Host | Type | Value |
| --- | --- | --- |
| `@` | A | `34.58.82.201` |
| `www` | CNAME | `bymyself.ai` |

Preserve mail, verification, domain-connect, and other records. Use a short TTL if the DNS dashboard allows it. The previous www CNAME had a TTL of four hours, so already cached answers can lag. [Squarespace DNS instructions](https://support.squarespace.com/hc/en-us/articles/360002101888-Edit-your-domain-s-DNS-records)

```bash
for server in nse1.squarespacedns.com nse2.squarespacedns.com nse3.squarespacedns.com nse4.squarespacedns.com; do
  test "$(dig +short "@$server" bymyself.ai A)" = 34.58.82.201
  test "$(dig +short "@$server" www.bymyself.ai CNAME)" = bymyself.ai.
  test -z "$(dig +short "@$server" bymyself.ai AAAA)"
  test -z "$(dig +short "@$server" bymyself.ai TYPE65)"
done
"${ssh_command[@]}" --command="sudo -n bash '$release/scripts/deploy-domain.sh' bridge"
```

Expect matching authoritative answers and the dual-domain edge configuration. The bridge also checks that the VM resolver reaches the reserved IP. If a recursive resolver still returns a parking record, wait for its cache to expire and retry. Caddy requests certificates through the existing public ports. [Caddy automatic HTTPS](https://caddyserver.com/docs/automatic-https)

## Verify and redirect

```bash
"${ssh_command[@]}" --command="sudo -n bash '$release/scripts/deploy-domain.sh' verify"
curl --noproxy '*' -fsS --max-time 15 https://bymyself.ai/ | cmp - site/index.html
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

If the dual-domain configuration itself must be undone, remove the two new custom records, restore the **Squarespace Defaults** preset, and roll back the bridge. The original Squarespace apex A records were `198.185.159.144`, `198.185.159.145`, `198.49.23.144`, and `198.49.23.145`. The original www CNAME was `ext-sq.squarespace.com.`; the HTTPS record advertised the same four IPv4 hints. Recheck the former site's HTTPS health before rolling back the static image.

## Forward buymyself.ai

Complete the BYMYSELF.ai HTTPS verification above first. In Squarespace, open **Domains → buymyself.ai → Website → Domain Forwarding Rules → Add rule**. Complete the account verification if prompted. Add `@` and `www` to one rule, enter `bymyself.ai` without a URL scheme, and select **Permanent Redirect (301)** and **Maintain paths**. Keep HTTPS enabled. If Squarespace reports conflicts, remove only the web records at those two hosts that conflict with the forwarding rule. Preserve mail, security, verification, and domain-connect records.

Squarespace serves this redirect directly. It can take up to 48 hours for forwarding to update. [Squarespace forwarding guide](https://support.squarespace.com/hc/en-us/articles/214767107-Forwarding-a-domain)

```bash
test "$(curl --noproxy '*' -fsS --max-time 15 https://bymyself.ai/health)" = ok
for hostname in buymyself.ai www.buymyself.ai; do
  test "$(curl --noproxy '*' -fsS --max-time 15 -o /dev/null -w '%{http_code} %{redirect_url}' \
    "https://$hostname/health")" = '301 https://bymyself.ai/health'
  test "$(curl --noproxy '*' -fsSL --max-time 15 "http://$hostname/health")" = ok
done
```

Both HTTPS hostnames should return 301 to the corresponding secure BYMYSELF.ai URL. If the forward points elsewhere, correct or remove the new rule in Squarespace and verify again.
