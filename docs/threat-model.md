# Privacy threat model

The assets are locally accessible source conversations, imported records, folder grants, the vault passphrase and key, private alias tables, and the reviewed recipient copy. The maintainer does not operate a vault or account service. Opening a vault entrusts readable data to the running app, the operating system and anyone able to observe that session.

| Boundary | Control | Remaining exposure |
| --- | --- | --- |
| Files on disk → discovery | The installed app checks known locations and displays suggestions with none selected. | Folder and file metadata can reveal that someone uses a tool. OS permissions may be broader than the user's selected import. |
| Selection → import | Source selection precedes content import. Type checks, folder bounds and size limits constrain the scan. The original files are read-only. | An authorized folder can contain someone else's records. A broad selection can import confidential work. |
| Vault → unlocked session | AES-256-GCM authenticates encrypted records. A unique salt and passphrase-derived key protect each vault. Lock clears app-controlled content and selections. | A weak passphrase can be guessed offline. Plaintext exists in process memory and on screen while unlocked. Swap, crash dumps, screenshots and malicious local processes are outside the app's control. |
| Selection → recipient copy | Export shows the listing and records for approval. Masking and optional per-draft aliases run locally. The private mapping stays in the owner's encrypted vault. A different passphrase protects the default recipient package. | Unusual names, secrets, writing style and combinations of facts can identify a person or company. A recipient can copy or disclose what they can read. The advanced plaintext files are readable immediately. |
| HTML reader → browser | The supplied reader decrypts locally and its content security policy restricts resources. A data-only encrypted share can be opened using a separate trusted reader. | A modified reader, browser extension or compromised browser can see unlocked content. The document cannot set firewall rules for its host browser. |
| Published source → installed binary | Edition-specific acceptance checks, published digests, source revisions, platform signing where available, and GitHub immutable release attestations give users evidence to compare. | A compromised publisher, build host, signing key or domain remains a risk. Matching an artifact digest alone does not establish how it was built. |
| Personal archive → commercial use | The product offers local export. The user reviews authority to retain and disclose the records. There is no hosted marketplace. | Possession does not settle contractual rights, third-party privacy, ownership or secondary use. A future marketplace needs separate consent, provenance, dispute, deletion, jurisdiction and buyer-use review before it can accept data. |

## Editions and evidence

- macOS uses App Sandbox without network client or server entitlements. In 0.4.0 a separate helper could fetch the release list. The 0.5.0 source removes the helper. [App entitlements](../packaging/BYMYSELF.entitlements) · [Build checks](../scripts/verify-app)
- Linux 0.5.0 uses an inherited OS filter before starting Chromium. The desktop renderer also denies network requests. Publish the packaged probe for the exact downloadable archive. Windows release packaging is suspended until a tested system boundary is available. [Desktop host](../desktop/main.cjs) · [Packaging and target checks](../.github/workflows/desktop.yml)
- The portable HTML edition relies on the browser and its extensions. The browser's own background traffic and network permissions are independent. [Portable implementation](../portable/core.js) · [Vault reader](../Sources/BYMYSELFCore/Resources/Vault.html)

To remove a dataset, locate the vault, quit the app or close the reader, remove the vault and its exports, and check Trash, backups, synchronized folders and recipient copies. Source removal affects that vault only. Retain a separate encrypted backup before using an older app with a 0.5.0 vault. Older writers can discard fields they do not recognize, including correspondence tables.

Release evidence records the tests actually run. An independent auditor would still need to examine the exact distributed artifacts, observe normal use, review import authorization and share handling with synthetic records, and publish their scope and findings. Send reports through the [private reporting channel](../SECURITY.md).
