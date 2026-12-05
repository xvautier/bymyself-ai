# Commercial contact and mail verification

The public interest, sales, technical and distribution links address `contact@bymyself.ai` using the visitor's email client. The site has no purchase flow, lead form, CRM or tracking requirement. Keep the destination mailbox and test messages in the mail system. Limit access to people handling inquiries and close out messages according to the approved retention practice.

## 5 December 2026 inspection

Squarespace is authoritative for `bymyself.ai`. Two authoritative servers confirmed an empty MX answer. Apex SPF was `v=spf1 -all` and `_dmarc` was `v=DMARC1; p=reject; sp=reject; adkim=s; aspf=s`. The apex routes to the web VM at `34.58.82.201`. Its SMTP listener was loopback-only and public TCP 25 did not connect. The public site and its HTTPS redirect worked. This baseline provides no usable inbound path for `contact@bymyself.ai`.

## Approve and provision the mail route

A custom-domain alias on an existing approved mail provider can handle incoming messages and authenticated replies. Squarespace forwarding has no additional cost for eligible managed domains. It forwards incoming messages to one approved real inbox. Ordinary replies use that inbox's sender identity. Choose an existing provider that supports sending as `contact@bymyself.ai` if that identity is required at launch. A new paid plan needs founder approval. Confirm administrative access, destination inbox, independent test sender and delivery verification before editing DNS. [Squarespace forwarding](https://support.squarespace.com/hc/en-us/articles/19000909092237-Email-forwarding-with-a-Squarespace-domain) · [Squarespace mail records](https://support.squarespace.com/hc/en-us/articles/31120985010957-Add-DNS-records-for-email)

Save the provider dashboard export or screenshots privately, including the existing Email Security preset if present. Cross-check the public baseline in Bash.

```bash
for resolver in nse1.squarespacedns.com nse2.squarespacedns.com nse3.squarespacedns.com nse4.squarespacedns.com; do
  for type in A AAAA MX TXT; do dig "@$resolver" bymyself.ai "$type" +noall +answer +authority; done
  dig "@$resolver" www.bymyself.ai CNAME +noall +answer
  dig "@$resolver" _dmarc.bymyself.ai TXT +noall +answer
done
```

For an approved existing provider, create `contact` and confirm the mapped inbox in its domain administration console. In Squarespace Domains → `bymyself.ai` → DNS, add only the exact MX and ownership records that provider issues. Keep one SPF policy and one DMARC policy. Preserve strict protection where compatible and add the provider's DKIM if sending from the domain. Squarespace may replace the existing Email Security preset when mail is enabled. For the approved Squarespace forwarding option, follow its rule flow in Domains → `bymyself.ai` → Email → Email forwarding. Squarespace requires removal of conflicting DMARC before it provisions its own forwarding records. Create the single `contact` rule with the approved destination, have the owner complete verification, and review the replacement SPF/DMARC policy. Stop before editing DNS if the provider cannot support the required policy. Keep apex/web aliases intact and exclude wildcard mail forwarding.

## Verify delivery before deploying

Re-run the checks against every authoritative nameserver and a public resolver. Expect the approved MX set everywhere, one intended SPF record, one intended DMARC policy, an unchanged web answer, and a healthy website.

```bash
for resolver in nse1.squarespacedns.com nse2.squarespacedns.com nse3.squarespacedns.com nse4.squarespacedns.com 8.8.8.8 1.1.1.1; do
  dig "@$resolver" bymyself.ai MX +short
done
curl --noproxy '*' -fsS --max-time 15 https://bymyself.ai/health
```

With authorization to send a verification message, use an independent external inbox that is separate from the destination. Open the candidate website's interest link and verify the recipient and subject. Send a plain-text message with a unique subject token. Open the actual destination message and record its received timestamp and Internet Message-ID in the private release record. Check authenticated reply delivery separately if the chosen provider supports sending as `contact@bymyself.ai`. If delivery is missing, check propagation, inbox rules, forwarding verification and spam or provider rejection logs. An MX record or SMTP acceptance alone cannot verify inbox delivery. Stop production activation until a human or authorized inbox tool observes the message.

For a failed provisioning rollback, remove only the new alias/route and matching mail records and restore the saved Email Security preset or exact prior mail records. Squarespace removes its forwarding records when the last rule is removed. Repeat the DNS and HTTPS checks after reverting. Keep the owner-approved inbox and personal data out of public commits.
