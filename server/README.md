# BYMYSELF Server

BYMYSELF Server collects events on a computer you control. Each context has its own sources, entries and permissions. A family might combine updates from a shared calendar with notes from two organizers. A city group might follow an authorized public feed and publish its collected entries. The owner decides which people can see each context. Server 0.3.0 is a single-host beta.

## Start on your own computer

Use macOS or Linux, Python 3.11 or later with SQLite, and a local filesystem supporting POSIX permissions. Download `bymyself-server.pyz` and `SHA256SUMS.txt` from the same official release. The archive contains the application, console and connectors. It runs without a package installation. [Server 0.3.0 release](https://github.com/xvautier/bymyself-ai/releases/tag/server-v0.3.0)

From the download directory, verify the artifact, then start it. Stop if the checksum fails, your Python interpreter is too old, or another process already owns the port.

```sh
shasum -a 256 -c SHA256SUMS.txt
python3 bymyself-server.pyz --version
python3 bymyself-server.pyz --data-dir "$HOME/.bymyself-server"
```

Expect `bymyself-server.pyz: OK`, version 0.3.0 and a server on `http://127.0.0.1:8765`. If your Linux system provides `sha256sum` instead of `shasum`, run `sha256sum -c SHA256SUMS.txt`. Use `--port 8766` to select a different unused port.

Open the loopback address in a browser on that computer. Read the owner token from the new data folder’s `owner-token` file and use it to sign in. Keep this credential private. The service stores its SQLite database and credential in the selected folder. The folder must be owned by the service account with mode `0700`. Server data is readable to that operating-system account, system administrators and backup tools. Use encrypted storage when keeping sensitive material.

## Upgrade from 0.1.0 or 0.2.0

Stop the existing Server before copying its entire private data directory, including the owner token and any SQLite sidecar files, to a protected backup. Keep the previous executable. Verify the new checksum and start the new executable with the same data directory and options. Check an existing private context as its owner, then confirm an unauthorized reader still cannot open it. Version 0.3.0 retains database schema version 1. For recovery, stop the new process and use the old executable with the untouched backup. Preserve the newer directory separately to avoid losing recent updates.

## Create and share a context

1. As the owner, create a context. Choose its purpose from personal, family, community, city, country, international or open. Each starts private.
2. Under **Sources**, register a source you control or have permission to use. Record its origin and keep the source token with the producer. Each source can write to one context. Webhook events and the local JSONL and HTTPS feed connectors follow the same ingestion rules. The connector runs on your server under your control. [Connector commands and payloads](CONNECTORS.md)
3. Open **People** to issue a named person a credential. Give it to them over a private channel. In the context’s **Sharing** view, grant the person reader or contributor access. A reader can read and export entries. A contributor can also add entries. Only the owner can administer people, register sources, change permissions and publish.
4. You can change a context’s level in **Sharing**. Moving to open leaves it private until you publish. Moving a published context to another level withdraws anonymous access and retains its named grants. To share an open context anonymously, publish it explicitly and give people its context link. Anyone able to reach the instance can then read its entries, including future entries. Unpublish it to stop anonymous access. Remove a named grant to stop that person’s private access. An already downloaded copy remains with its recipient.
5. **Export JSONL** produces readable transcript data. In the desktop vault, import the export using the generic transcript source. The transcript text includes its source and receipt time so attribution survives import into existing vaults. Review the exported contents and keep the file in an appropriate location.

The owner can delete a context by confirming its exact name in **Sharing**. This removes its local entries, sources and grants together. Existing recipient exports and backups are separate copies.

The server records receipt times, source identity and the external event ID. Source descriptions and origins are supplied by the operator. A valid token identifies the registered producer. Check its authority and the contents before sharing publicly. Rotating or revoking one source credential affects that source’s ability to add new entries. A person and a source have separate credentials and permissions.

## Resume a project in Home

Server opens **Home** for the selected context. Its search engine processes only the entries already loaded into this browser tab. Opening a context, changing sections, returning to a hidden tab, refreshing or loading older entries checks access with your configured Server. Keep using **Entries** to add contributions and read the original feed.

- Check the count before relying on an answer. The first page includes the 50 most recent entries. Choose **Load older entries** to include earlier pages. **Refresh** checks access again and loads the newest page.
- Ask about a decision, then ask a follow-up. Select a numbered source to see the highlighted passage in the original entry. Only your own manual entries can be labeled as your decisions. Other people's entries and connected sources stay attributed as source material.
- Review suggested groups based on shared wording or a common registered source. Inspect the entries and explicitly choose which to include. Each entry counts as one conversation. Save a review point and next step for this temporary project. Switching between sections of the same visible context preserves temporary projects.
- Choose **Review AI handoff**, select evidence, check the exact text, and approve it before copying. Edits require another review. No prompt is sent to an assistant. Your system clipboard and the apps that can read it remain separate from Server.

Projects, checkpoints, questions and handoff drafts live in this tab's memory. Hiding the page, changing contexts, signing out or reloading the browser clears them. They are never written to the server database. Session-only changes do not require contributor permission. **Sources** and **Sharing** remain owner-only.

## When you switch tabs

The console clears private entries, the context list, account name, open dialogs and form controls as soon as the page is hidden. It checks access again when you return. An open, unsent entry can be restored from tab memory only after verifying the same session, context, publication state and permission to write. Switching contexts, signing out, changing role or restarting the tab discards that draft. Copy a newly issued credential to a safe place before leaving the tab. Hidden credentials never reappear. If you lose a one-time token, rotate the source token or revoke the affected sign-in and issue a replacement.

Same-origin tabs use a local browser notification to signal changes to sign-in and permissions. The signal carries no user or context data. The console does not continuously poll a remote administrator. A change made from another device is enforced on the next access check. This cannot revoke data someone has already copied, viewed or exported.

## Classify exported entries offline

In a build with **Classify offline**, open a context you can read. Choose **Export readable JSONL** and **Classify offline**. These are separate downloads. The export contains the context in plaintext. Keep it in a private local folder outside cloud sync. The HTML is a blank portable vault with the local CPU inference engine. It contains no context records, credentials or model weights.

1. Have a trusted local Qwen2.5 1.5B Instruct Q4_K_M GGUF file ready. You can disconnect and close the server console now.
2. Open `bymyself.ai-portable.html` from disk in a trusted browser with local Web Crypto and WebAssembly SIMD support. Create a vault, choose **Generic text or conversation JSON**, select the JSONL file and choose **Import files**.
3. In **Projects**, select a project and **Find related chats** to match entries by description, terms and prior choices. With a new Server 0.3.0 export, the included offline app treats each entry as a separate transcript. Use Assisted to select entries. A transcript is never automatically treated as a personal user instruction. For older exports that were grouped by file, start with a fresh 0.3.0 export and a new portable vault. Do not import two copies into the same vault.
4. For topic classification, go to **Classification → Local LLM**, choose the GGUF file, then choose **Classify one**. Open **Model Activity** to inspect the prompt and raw response. Review the tags before classifying the remaining records.
5. Save the encrypted vault locally to keep the results. The original JSONL is still readable. The portable app does not send model files, prompts, responses or tags back to the server.

This workflow analyzes the exported snapshot. Exporting still requires permission to read the context. The server's existing data storage, connectors and network access are independent of the local analysis.

## Remote access on a server you administer

The app always binds to IPv4 loopback. Local file and feed connectors can use that listener immediately. For remote people or webhook producers, supply a public HTTPS origin and run a TLS reverse proxy on the same host. The website distributes the app. Your instance, accounts and data remain on your host.

Before changing a proxy, verify the local setup above, control of the intended hostname, routing to the host, an available TLS certificate or a working certificate issuance method, and permission to update the proxy. Save the existing proxy configuration and an offline backup of the data directory. If those prerequisites are unavailable, keep using the loopback service.

For example, if you control `context.example.org`, stop the local instance with Ctrl-C, then start it with its canonical external origin. Substitute your real hostname throughout.

```sh
python3 bymyself-server.pyz --data-dir "$HOME/.bymyself-server" --origin https://context.example.org
```

An existing Caddy installation can proxy this hostname with the following site block.

```caddy
context.example.org {
    reverse_proxy 127.0.0.1:8765
}
```

Validate the complete configuration before reloading Caddy. Keep its normal host header preservation and HTTPS redirection. Restrict direct access to the listener to the same host. Configure access logs to exclude authorization headers, cookies and bodies. Open the HTTPS site in a fresh browser profile, sign in, create a private test context, and check the link in a second signed-out profile. The private entries must be inaccessible. Publish an open synthetic context, verify read-only access, then unpublish and verify that access is gone. Stop remote use if TLS, authentication or either permission check fails. Restore the saved proxy configuration and previous origin to return to local-only operation.

On a Linux host using the standard systemd Caddy service with `/etc/caddy/Caddyfile`, the following sequence keeps a copy of the working configuration. First verify the service is healthy, TLS for the intended hostname is available or issuable, the configured app is listening locally, and you have an independent terminal for recovery. Use the actual hostname for `server_host`. Stop if the local health request fails.

```sh
set -eu
server_host=context.example.org
sudo systemctl is-active caddy
sudo caddy validate --adapter caddyfile --config /etc/caddy/Caddyfile
test "$(curl --fail --silent --show-error --max-time 5 -H "Host: $server_host" http://127.0.0.1:8765/health)" = ok
prior_config=$(sudo mktemp /etc/caddy/.bymyself-rollback.XXXXXXXX)
sudo cp --preserve=mode,ownership /etc/caddy/Caddyfile "$prior_config"
printf 'Recovery configuration saved in %s\n' "$prior_config"
sudoedit /etc/caddy/Caddyfile
if ! sudo caddy validate --adapter caddyfile --config /etc/caddy/Caddyfile ||
   ! sudo systemctl reload caddy ||
   ! test "$(curl --fail --silent --show-error --max-time 15 --retry 2 "https://$server_host/health")" = ok; then
    sudo cp --preserve=mode,ownership "$prior_config" /etc/caddy/Caddyfile
    sudo caddy validate --adapter caddyfile --config /etc/caddy/Caddyfile
    sudo systemctl reload caddy
    exit 1
fi
```

In the editor add only the site block for the new hostname, retaining the other configured sites. Successful verification prints an active service and a valid configuration and completes the HTTPS health check. Complete the two-browser permission checks above before connecting real sources. To undo this proxy change in the same shell, restore the recorded `prior_config` as below. Check any pre-existing sites as well. If the proxy has since changed, reconcile the new hostname’s block with the current configuration before reloading.

```sh
sudo cp --preserve=mode,ownership "$prior_config" /etc/caddy/Caddyfile
sudo caddy validate --adapter caddyfile --config /etc/caddy/Caddyfile
sudo systemctl reload caddy
sudo systemctl is-active caddy
```

For unattended operation, run the verified start command under your host's service manager as a dedicated unprivileged OS user, with an absolute artifact path and a persistent data directory owned by that account. Run continuous connectors under the same supervisor with their own source credentials. Monitor available storage. The beta does not impose a retention period or a total disk quota.

## Stop, back up and recover

Stop the connectors and the server before taking a backup. Keep the full server data directory, including the database, any SQLite sidecars and `owner-token`, together with the matching connector `--state-dir` directories, token files and source configuration. The connector state records acknowledged JSONL positions and pending feed snapshots. Restoring an older database with a newer cursor can skip events. Backups include every context and the credential used to administer the instance. Keep a private backup outside synchronized or shared storage unless you have explicitly chosen and secured that destination.

Restart with the same archive and data path. Expected results are the same contexts, grants and entries. Test restoration in a separate private directory with a different local port before replacing a running instance. Restore connector checkpoints from the same stopped backup. If they are missing, replay retained JSONL files with a fresh state directory and reconcile the feed history separately. A publisher may no longer provide all earlier items. Restoring a backup also restores its access grants and session state. Review membership, publication settings and credentials before allowing remote access again. Run only one service instance per data directory. A lost or exposed owner credential can be rotated by the OS account that owns the directory. Stop the server, run `python3 bymyself-server.pyz --data-dir "$HOME/.bymyself-server" --rotate-owner-token` for that installation, then restart. Read the replacement credential locally. Existing owner sessions are revoked.

When upgrading, stop the service, save the prior archive and full data directory, verify the new release digest, and test the new version on a copy before switching. To roll back, stop the new process and restore the matching old archive and backup together. Keep any newer database copy separately so you can reconcile entries received since the backup.

## Build and verify from source

Run these checks from the repository root.

```sh
python3 -m unittest discover -s server -p 'test_*.py'
mkdir -p dist
python3 server/build.py --output dist/bymyself-server.pyz
python3 dist/bymyself-server.pyz --version
python3 dist/bymyself-server.pyz connect --help
python3 server/verify.py dist/bymyself-server.pyz
```

For the optional browser check, use an installed Node.js, Playwright and local Chromium. Set `BYMYSELF_TEST_CHROMIUM` to the browser executable if necessary. Run `python3 server/verify.py dist/bymyself-server.pyz --ui`. Expect the verification report to include `isolated context home UI` and `session and role isolation across tab changes`. This uses a temporary loopback instance, synthetic entries, a disposable browser profile with external requests blocked and a simulated clipboard. Stop on any assertion or missing asset.

The builder uses an explicit file list and fixed ZIP metadata. It refuses to overwrite an existing archive. Live credentials and databases stay outside the build. You can also run `python3 server/app.py --data-dir PATH` or `python3 server/connect.py --help` directly from source.
