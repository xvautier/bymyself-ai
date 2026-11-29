# Retire legacy Coompose infrastructure

The production domain is managed through Squarespace DNS. The original `coompose-web` VM in `coompose-xv-prod` served both the legacy application and, after its retirement, the static BYMYSELF.ai landing page. Use this runbook to move the public site away from that VM and remove its legacy resources. The macOS app and vault operate locally. The public host requires only marketing files and approved public downloads.

## 1. Record the current state

Run these checks from the replacement source checkout using an authorized project account. Keep the same Bash session through the rollout. Protect the output and use it to review resource ownership and prepare DNS rollback. The commands omit guest metadata and do not read database rows or secret values.

```bash
set -euo pipefail
: "${BYMYSELF_OPERATOR_ACCOUNT:?Set the authorized GCP account}"
project=coompose-xv-prod
zone=us-central1-a
region=us-central1
vm=coompose-web
disk=coompose-web
address=coompose-web
snapshot_policy=coompose-daily
legacy_network=coompose
legacy_subnet=coompose-iowa
old_ip=34.58.82.201
gcp=(--project="$project" --account="$BYMYSELF_OPERATOR_ACCOUNT")
umask 077
evidence=$(mktemp -d)

expect_empty() {
  local result
  result=$("$@") || return 1
  if [[ -n "$result" ]]; then
    printf 'Unexpected result from %s\n%s\n' "$1" "$result" >&2
    return 1
  fi
}

gcloud compute instances describe "$vm" "${gcp[@]}" --zone="$zone" \
  --format='json(id,name,status,machineType,zone,networkInterfaces,disks,deletionProtection,tags,serviceAccounts)' \
  > "$evidence/vm.json"
vm_id=$(gcloud compute instances describe "$vm" "${gcp[@]}" --zone="$zone" --format='value(id)')
disk_id=$(gcloud compute disks describe "$disk" "${gcp[@]}" --zone="$zone" --format='value(id)')
[[ "$vm_id" =~ ^[0-9]+$ && "$disk_id" =~ ^[0-9]+$ ]]
gcloud compute addresses list "${gcp[@]}" --format='json(name,address,addressType,region,status,users)' \
  > "$evidence/addresses.json"
gcloud compute disks list "${gcp[@]}" --format='json(id,name,zone,region,users,resourcePolicies,status,sizeGb)' \
  > "$evidence/disks.json"
gcloud compute resource-policies list "${gcp[@]}" --format='json(name,region,snapshotSchedulePolicy)' \
  > "$evidence/policies.json"
gcloud compute snapshots list "${gcp[@]}" --format='json(id,name,status,sourceDisk,sourceDiskId,autoCreated,creationTimestamp,labels)' \
  > "$evidence/snapshots.json"
gcloud compute images list "${gcp[@]}" --no-standard-images --format='json(name,sourceDisk,sourceDiskId,status)' \
  > "$evidence/images.json"
gcloud compute machine-images list "${gcp[@]}" --format='json(name,sourceInstance,status)' \
  > "$evidence/machine-images.json"
gcloud compute firewall-rules list "${gcp[@]}" --format='json(name,network,direction,targetTags,targetServiceAccounts,disabled)' \
  > "$evidence/firewalls.json"
gcloud compute networks describe "$legacy_network" "${gcp[@]}" \
  --format='json(name,autoCreateSubnetworks,subnetworks,peerings)' > "$evidence/network.json"

ns_records=$(dig +short NS bymyself.ai)
test -n "$ns_records"
for nameserver in $ns_records; do
  for record_type in A AAAA CNAME CAA MX TXT; do
    dig @"$nameserver" bymyself.ai "$record_type" +noall +answer
    dig @"$nameserver" www.bymyself.ai "$record_type" +noall +answer
  done
done > "$evidence/dns-before.txt"
old_max_ttl=$(awk '
  ($1 == "bymyself.ai." || $1 == "www.bymyself.ai.") &&
  ($4 == "A" || $4 == "AAAA" || $4 == "CNAME") {
    if ($2 > max) max = $2
  }
  END { if (max > 0) print max }
' "$evidence/dns-before.txt")
[[ "$old_max_ttl" =~ ^[1-9][0-9]*$ ]]
printf 'Retirement evidence is in %s\n' "$evidence"
```

The retirement inventory found an `e2-standard-8` VM with deletion protection enabled, a 30 GB boot disk with auto-delete disabled, a reserved regional address, and the seven-day `coompose-daily` snapshot policy. The VM used the dedicated `coompose` VPC, the `coompose-iowa` subnet in `us-central1`, and the `coompose-iap-ssh` and `coompose-public-web` firewall rules. Expect the old address to belong to `coompose-web`. Identify the disk by resource ID as well as name and associate snapshots using `sourceDiskId`. Resolve any unexpected VM, address, DNS, disk, or shared dependency before progressing. Capture any other enabled service resources in scope using read-only inventory. Keep account email, DNS verification records, resource details, and recovery material out of public release artifacts.

The legacy VM had the following data-bearing components:

| Location | Contents |
| --- | --- |
| Application data volume | A private SQLite database and its companion encryption key. The legacy schema supports user accounts, private communications, and assessments. |
| Edge volumes | Legacy HTTPS certificate state and configuration. |
| Inference model volume | Downloaded model weights used by the legacy inference container. |
| Private operator storage | Release and rollback artifacts, database and key copies, model configuration, and possibly saved runtime credentials. |
| Private notification configuration | Legacy messaging credentials. Treat all copies as secrets. |
| GCP snapshots, images, and machine images of the legacy disk and VM | Copies may contain the same database, vault key, app credentials, and HTTPS private keys. |

Refresh the list of scheduled and manual snapshots immediately before deletion. [Compute Engine snapshot schedule documentation](https://docs.cloud.google.com/compute/docs/disks/manage-snapshot-schedules)

The static upstream does not use the legacy Ollama container. It can be stopped separately while the HTTPS VM stays online. If it is already stopped, verify `State.Running` is false and skip the stop:

```bash
test "$(curl --noproxy '*' -fsS --max-time 15 https://bymyself.ai/health)" = ok
gcloud compute ssh "$vm" "${gcp[@]}" --zone="$zone" --tunnel-through-iap --command='
  set -eu
  test -z "$(sudo -n docker inspect --format "{{range .Mounts}}{{if or (eq .Type \"bind\") (eq .Type \"volume\")}}{{.Destination}}{{end}}{{end}}" coompose-app-1)"
  sudo -n docker stop coompose-inference
  test "$(sudo -n docker inspect --format "{{.State.Running}}" coompose-inference)" = false
'
test "$(curl --noproxy '*' -fsS --max-time 15 https://bymyself.ai/health)" = ok
```

Expect the name `coompose-inference` from Docker and a healthy public site before and after. The container and model volume remain available until VM deletion. If the health check fails directly after the stop, start only that container with `sudo -n docker start coompose-inference` in the existing SSH session and investigate before continuing.

## 2. Verify the replacement and move DNS

Before changing DNS, complete the staging, promotion, and pre-cutover TLS checks in the [Firebase Hosting runbook](firebase-hosting.md). Firebase project setup must be authorized and completed before Hosting can serve the candidate. Keep the Hosting receipt from the verified promotion. Verify the exact home page, stylesheet, icon, and any approved release or source artifact. Check that `/health` responds with its expected success body and that the retired routes `/library`, `/api`, `/mcp`, and `/feed.xml` each return HTTP 404. Follow Firebase's advanced custom-domain setup so both certificates can be provisioned before changing the web records that serve traffic. [Firebase custom-domain setup](https://firebase.google.com/docs/hosting/custom-domain)

In Squarespace, save the exact current apex and `www` records with their TTLs. The inventory showed a 30-second apex A TTL and a 1,800-second `www` CNAME TTL. Change only the web records required by the verified replacement. Preserve mail, ownership verification, and unrelated records. Remove a legacy AAAA record only if present and confirmed to point at a retired address. Stop if DNS access, hosted content, TLS, or rollback information is unavailable. Immediately after completing the DNS change, record the time in this Bash session with `date +%s > "$evidence/dns-change-completed-at"`.

From an independent client, check the public site after the cutover. These checks rely on `/health`, the existing marketing assets, and the 301 redirect Firebase Hosting returns for a redirected custom domain.

```bash
: "${BYMYSELF_HOSTING_RECEIPT:?Set this to the receipt from the promoted Hosting release}"
test -s "$BYMYSELF_HOSTING_RECEIPT"
scripts/deploy-hosting verify --receipt "$BYMYSELF_HOSTING_RECEIPT" \
  --base-url https://coompose-xv-prod.web.app
scripts/deploy-hosting verify --receipt "$BYMYSELF_HOSTING_RECEIPT" \
  --base-url https://bymyself.ai
for file in index.html styles.css icon.png; do
  asset_path=$file
  if [[ "$file" == index.html ]]; then asset_path=; fi
  curl --noproxy '*' -fsS --max-time 15 "https://bymyself.ai/$asset_path" \
    -o "$evidence/served-$file"
  cmp "site/$file" "$evidence/served-$file"
done
test "$(curl --noproxy '*' -fsS --max-time 15 https://bymyself.ai/health)" = ok
test "$(curl --noproxy '*' -fsS --max-time 15 -o /dev/null -w '%{http_code} %{redirect_url}' \
  https://www.bymyself.ai/)" = '301 https://bymyself.ai/'
for retired in /library /api /mcp /feed.xml; do
  test "$(curl --noproxy '*' -sS --max-time 15 -o /dev/null -w '%{http_code}' \
    "https://bymyself.ai$retired")" = 404
done
for resolver in $(dig +short NS bymyself.ai) 1.1.1.1 8.8.8.8; do
  for name in bymyself.ai www.bymyself.ai; do
    for record_type in A AAAA; do
      dig @"$resolver" "$name" "$record_type" +noall +answer
    done
  done
done > "$evidence/dns-after.txt"
test -s "$evidence/dns-after.txt"
if grep -F -- "$old_ip" "$evidence/dns-after.txt"; then
  printf '%s\n' 'The old address is still published or cached. Stop here.' >&2
  exit 1
fi
```

Check the returned records against the new target and verify any approved public download from the public URL. Migrate the redirect for `coompose.com` and `www.coompose.com` away from the VM, or obtain approval to retire those old URLs. Verify the aliases no longer depend on the VM before stopping it. Keep the old endpoint available until the pre-cutover DNS TTL has elapsed and the public verification passes. If the new site fails verification before stopping the old VM, restore the saved Squarespace web records and confirm the old HTTPS site again.

## 3. Stop the legacy VM

Only after DNS and HTTPS pass, stop the instance without deleting it or releasing its address. A stopped VM retains its persistent storage and keeps the reserved address available for rollback. This is the reversible point at which VM compute charges stop. Disk, snapshots, and reserved address charges can continue.

```bash
dns_changed_at=$(cat "$evidence/dns-change-completed-at")
[[ "$dns_changed_at" =~ ^[1-9][0-9]*$ ]]
elapsed_seconds=$(( $(date +%s) - dns_changed_at ))
test "$elapsed_seconds" -ge "$old_max_ttl"
test -s "$evidence/dns-after.txt"
scripts/deploy-hosting verify --receipt "$BYMYSELF_HOSTING_RECEIPT" --base-url https://bymyself.ai
test "$(curl --noproxy '*' -fsS --max-time 15 -o /dev/null -w '%{http_code} %{redirect_url}' \
  https://www.bymyself.ai/)" = '301 https://bymyself.ai/'
test "$(gcloud compute instances describe "$vm" "${gcp[@]}" --zone="$zone" \
  --format='value(id)')" = "$vm_id"
gcloud compute instances stop "$vm" "${gcp[@]}" --zone="$zone"
test "$(gcloud compute instances describe "$vm" "${gcp[@]}" --zone="$zone" --format='value(status)')" = TERMINATED
curl --noproxy '*' -fsS --max-time 15 https://bymyself.ai/health
```

Expect `TERMINATED` and `ok`. Repeat the full HTTPS and DNS checks with the old VM stopped. If the replacement fails, start the original VM, verify its static site using the original address and hostname, then restore the exact prior web records in Squarespace:

```bash
gcloud compute instances start "$vm" "${gcp[@]}" --zone="$zone"
test "$(gcloud compute instances describe "$vm" "${gcp[@]}" --zone="$zone" \
  --format='value(status)')" = RUNNING
curl --noproxy '*' -fsS --max-time 15 --resolve "bymyself.ai:443:$old_ip" \
  https://bymyself.ai/health
```

Expect `ok` from the old endpoint before restoring DNS. Preserve the currently running replacement during rollback while caches expire. [Google Cloud guidance on stopping and starting instances](https://docs.cloud.google.com/compute/docs/instances/stop-start-instance)

## 4. Permanently remove the approved legacy set

Before deletion, settle whether any recoverable copy of the legacy database and `.communications-key` must be kept. These files belong together if recovery is required. Approve the actual instance, address, disks, snapshot copies, and dedicated firewall rules by name or ID. Treat both automatically generated and manual backups as data-bearing resources. An approved recovery copy belongs in restricted storage with an agreed deletion date. Public hosting is unsuitable for legacy data.

Delete the stopped, verified legacy instance while explicitly keeping its disks. Turn off its deletion protection only when ready to execute this step. Inspect the resulting disk ownership before permanent disk deletion. The preservation flag overrides the instance's disk auto-delete setting:

```bash
scripts/deploy-hosting verify --receipt "$BYMYSELF_HOSTING_RECEIPT" --base-url https://bymyself.ai
test "$(gcloud compute instances describe "$vm" "${gcp[@]}" --zone="$zone" \
  --format='value(id)')" = "$vm_id"
test "$(gcloud compute disks describe "$disk" "${gcp[@]}" --zone="$zone" --format='value(id)')" = "$disk_id"
test "$(gcloud compute instances describe "$vm" "${gcp[@]}" --zone="$zone" \
  --format='value(status)')" = TERMINATED
gcloud compute instances update "$vm" "${gcp[@]}" --zone="$zone" --no-deletion-protection
gcloud compute instances delete "$vm" "${gcp[@]}" --zone="$zone" --keep-disks=all
expect_empty gcloud compute instances list "${gcp[@]}" --filter="name=$vm" --format='value(name,zone)'
test "$(gcloud compute disks describe "$disk" "${gcp[@]}" --zone="$zone" --format='value(id)')" = "$disk_id"
expect_empty gcloud compute disks describe "$disk" "${gcp[@]}" --zone="$zone" --format='value(users)'
test "$(curl --noproxy '*' -fsS --max-time 15 https://bymyself.ai/health)" = ok
```

Expect no instance result, the reviewed persistent disk present with no attached users, and `ok` at the public site. Stop on a mismatch. If deletion fails and the original instance still exists, re-enable protection with `gcloud compute instances update "$vm" "${gcp[@]}" --zone="$zone" --deletion-protection`. After the instance is deleted, recovery requires recreating a VM from a retained disk or a verified backup. [Instance and disk deletion behavior](https://docs.cloud.google.com/compute/docs/instances/deleting-instance)

Confirm the policy applies only to the identified disk before detaching it. The following read-only command should return the reviewed disk alone. Stop on any mismatch.

```bash
gcloud compute disks list "${gcp[@]}" --filter="resourcePolicies~'/resourcePolicies/$snapshot_policy$'" \
  --format='table(id,name,zone,resourcePolicies)'
```

Detach the legacy snapshot policy from the confirmed disk before deleting the policy. Re-list its snapshots by source disk ID after detaching the schedule. Google retains prior snapshots after the policy is deleted. [Compute Engine snapshot schedule documentation](https://docs.cloud.google.com/compute/docs/disks/manage-snapshot-schedules)

```bash
test "$(gcloud compute disks describe "$disk" "${gcp[@]}" --zone="$zone" --format='value(id)')" = "$disk_id"
gcloud compute disks remove-resource-policies "$disk" "${gcp[@]}" --zone="$zone" \
  --resource-policies="$snapshot_policy"
gcloud compute resource-policies delete "$snapshot_policy" "${gcp[@]}" --region="$region"
gcloud compute snapshots list "${gcp[@]}" --filter="sourceDiskId=$disk_id" \
  --format='value(name)' | LC_ALL=C sort > "$evidence/snapshot-names.txt"
cat "$evidence/snapshot-names.txt"
```

Review the printed names and save the approved list, one exact name per line, in `$evidence/approved-delete-snapshots.txt`. The following commands apply to a complete purge of the disk and its snapshots. If you approved retaining a copy, stop and record the approved storage and expiry before deleting any data-bearing resource.

```bash
LC_ALL=C sort -u "$evidence/approved-delete-snapshots.txt" > "$evidence/approved-delete-snapshots.sorted"
cmp "$evidence/snapshot-names.txt" "$evidence/approved-delete-snapshots.sorted"
while IFS= read -r snapshot; do
  [[ "$snapshot" =~ ^[a-z][a-z0-9-]*$ ]]
  gcloud compute snapshots delete "$snapshot" "${gcp[@]}"
done < "$evidence/approved-delete-snapshots.sorted"
remaining_snapshots=$(gcloud compute snapshots list "${gcp[@]}" --filter="sourceDiskId=$disk_id" \
  --format='value(name)')
test -z "$remaining_snapshots"
test "$(gcloud compute disks describe "$disk" "${gcp[@]}" --zone="$zone" --format='value(id)')" = "$disk_id"
gcloud compute disks delete "$disk" "${gcp[@]}" --zone="$zone"
```

Expect an empty live snapshot list for the legacy disk and a successful disk deletion. If a legacy disk or machine image is discovered, review its source ID and include its separate deletion or approved retention in the plan before claiming a purge. Standard snapshots may remain recoverable for the provider's configured retention interval. [Compute Engine snapshot retention](https://docs.cloud.google.com/compute/docs/disks/retain-deleted-resources)

Release the retired regional address only after verifying it has no users and authoritative DNS no longer points to it. A released static address might not be available again.

```bash
test "$(gcloud compute addresses describe "$address" "${gcp[@]}" --region="$region" \
  --format='value(address)')" = "$old_ip"
test "$(gcloud compute addresses describe "$address" "${gcp[@]}" --region="$region" \
  --format='value(status)')" = RESERVED
expect_empty gcloud compute addresses describe "$address" "${gcp[@]}" --region="$region" \
  --format='value(users)'
gcloud compute addresses delete "$address" "${gcp[@]}" --region="$region"
```

Scope firewall cleanup to rules created exclusively for the retired VM and confirmed unused by the replacement, other VMs, or shared services. Preserve the GCP project, billing, common networking, default service identities, and shared IAM.

```bash
gcloud compute networks describe "$legacy_network" "${gcp[@]}" \
  --format='json(name,peerings,subnetworks)'
gcloud compute instances list "${gcp[@]}" \
  --filter="networkInterfaces.network~'/networks/$legacy_network$'" --format='table(name,zone)'
gcloud compute routers list "${gcp[@]}" \
  --filter="network~'/networks/$legacy_network$'" --format='table(name,region)'
gcloud compute forwarding-rules list "${gcp[@]}" \
  --filter="network~'/networks/$legacy_network$' OR subnetwork~'/subnetworks/$legacy_subnet$'" \
  --format='table(name,region)'
gcloud compute routes list "${gcp[@]}" \
  --filter="network~'/networks/$legacy_network$'" --format='table(name,destRange,nextHopGateway)'
gcloud compute firewall-rules list "${gcp[@]}" \
  --filter="network~'/networks/$legacy_network$'" --format='table(name,network)'
```

Expect only the legacy subnet and two reviewed firewall rules, no peerings, instances, routers, or forwarding rules, and only Google-managed network routes. Stop if a dependency is shared or unclear. Confirm there are no serverless VPC connectors using the subnet before deleting it. The separate `default` network is outside this list.

```bash
gcloud compute firewall-rules delete coompose-iap-ssh coompose-public-web "${gcp[@]}"
gcloud compute networks subnets delete "$legacy_subnet" "${gcp[@]}" --region="$region"
gcloud compute networks delete "$legacy_network" "${gcp[@]}"
```

Expect all three commands to succeed and the legacy resources to disappear from the relevant lists. Stop on any dependency error and inspect it before removing anything else.

Revoke any still-active **legacy-only** Resend key in the Resend dashboard as a separate action, identified by key name or ID. Confirm the key is dedicated to the legacy app before revoking it. Removing the VM does not revoke credentials it used. If legacy credentials or certificate private keys were copied into backups, account for every approved retained copy.

## 5. Confirm retirement

Repeat the DNS, HTTPS, health, retired-route, and public-artifact checks after deletion. For a complete purge, expect every following command to succeed without showing a legacy resource.

```bash
expect_empty gcloud compute instances list "${gcp[@]}" --filter="name=$vm" --format='value(name)'
expect_empty gcloud compute disks list "${gcp[@]}" --filter="id=$disk_id" --format='value(name)'
expect_empty gcloud compute snapshots list "${gcp[@]}" --filter="sourceDiskId=$disk_id" --format='value(name)'
expect_empty gcloud compute resource-policies list "${gcp[@]}" --filter="name=$snapshot_policy" --format='value(name)'
expect_empty gcloud compute addresses list "${gcp[@]}" --filter="address=$old_ip" --format='value(name)'
expect_empty gcloud compute networks list "${gcp[@]}" --filter="name=$legacy_network" --format='value(name)'
expect_empty gcloud compute networks subnets list "${gcp[@]}" --filter="name=$legacy_subnet" --format='value(name)'
expect_empty gcloud compute firewall-rules list "${gcp[@]}" \
  --filter='name~"^coompose-(iap-ssh|public-web)$"' --format='value(name)'
scripts/deploy-hosting verify --receipt "$BYMYSELF_HOSTING_RECEIPT" \
  --base-url https://bymyself.ai
```

Compare the results to the approved legacy set. Document any intentionally retained recovery copy and expiry, and check for any applicable deleted-snapshot retention. Keep the verification record free of customer data and secret values. [Google Cloud snapshot deletion behavior](https://docs.cloud.google.com/compute/docs/disks/manage-snapshots)
