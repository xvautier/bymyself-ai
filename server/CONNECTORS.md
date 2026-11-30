# Connect a source

A source belongs to one context. In the Server console, open the context as its owner and register a source. Choose **JSON Lines**, **RSS / Atom** or **Webhook** as appropriate. Give it a recognizable name and record who publishes it and the permission under which you collect it. The source token allows submissions to that source. Readers and contributors receive their own account credentials.

For example, a family can import an agreed household journal; a city team can follow a public bulletin feed whose terms permit the intended use. Check the audience of the destination context before connecting a source. New entries in a published open context will be public too.

Copy the source ID and its one-time token after registration. Run the connector on the computer hosting your Server. The commands below use the release file. In a source checkout, replace `python3 bymyself-server.pyz connect` with `python3 server/connect.py`.

## Follow a JSON Lines file

The file must be UTF-8. Each completed line is one event. `external_id` is a stable ID assigned by the producer, `text` is required, and `title` is optional.

```json
{"external_id":"journal-001","title":"Seedlings","text":"We planted the first row today."}
{"external_id":"journal-002","title":"Watering","text":"The second bed used six litres."}
```

Set the ID issued by your server and run one import. The command asks for the source token without displaying it.

```sh
SOURCE_ID='replace-with-your-registered-source-uuid'
python3 bymyself-server.pyz connect jsonl --source "$SOURCE_ID" --file ./journal.jsonl --once
```

Expect an acknowledgement count and a successful exit. Open the destination context and check the source name on the entries. Run the command a second time and expect zero acknowledged rows when the file has not grown. Omit `--once` to follow new lines, checking every five seconds. A partial final line waits for its newline. Stop the process with Ctrl+C.

A private checkpoint records the file identity, offset and a short content fingerprint after an acknowledged row. A replacement or truncated file starts at its beginning. Replayed IDs with identical contents are safe. Keep rotated files until all their events have been imported. If a writer removes a file before the connector sees its last lines, import that retained file using the same source ID. A changed payload submitted under an existing ID gets HTTP 409. Assign a distinct ID to a correction.

## Follow a public RSS or Atom feed

Supply the publisher’s direct public HTTPS feed URL. The connector accepts RSS 2.0 channels and Atom 1.0 feeds. Start with one poll.

```sh
SOURCE_ID='replace-with-your-registered-source-uuid'
FEED_URL='https://publisher.example/bulletins.xml'
python3 bymyself-server.pyz connect rss --source "$SOURCE_ID" --url "$FEED_URL" --once
```

Replace the example URL with an authorized feed. Running without `--once` polls every five minutes. Use `--interval 900` for a fifteen-minute schedule. ETag and Last-Modified validators avoid downloading an unchanged feed when the publisher supports them.

Each record uses the supplied title and summary, description or content. Its text includes the feed hostname and, when the publisher supplies them, the original article URL and publication or update dates. The connector uses the RSS item link or Atom alternate link and keeps it as text. The ID is derived from the feed URL, item identity, selected contents and provenance. An unchanged item deduplicates across restarts. An updated item produces a new immutable record. The connector fetches the feed document only and imposes a 2 MiB and 1,000-entry limit. Configure the final HTTPS URL on port 443; redirects, private network destinations and feed credentials are unsupported. BYMYSELF sends the source token only to the local ingestion endpoint. A pending feed snapshot is kept on disk until its events have been acknowledged, so a restart can finish a poll after the publisher has changed the feed. Feeds can only provide history the publisher still serves.

## Unattended operation and recovery

The default ingestion origin is `http://127.0.0.1:8765`. For another local port use `--server http://127.0.0.1:PORT`. The bundled Server listens on IPv4 loopback. To run a connector under a service account, create a fresh private token file as that account on the connector host.

```sh
umask 077
python3 -c 'from getpass import getpass; from pathlib import Path; token = getpass("Source token: "); f = Path("source.token").open("x"); f.write(token + "\n"); f.close()'
python3 bymyself-server.pyz connect jsonl --source "$SOURCE_ID" --file ./journal.jsonl --token-file ./source.token
```

The file creation stops if the path already exists. Restrict access to the token file and checkpoint directory. On macOS these paths and the checkpoint database must also be free of extended ACLs. The connector uses `~/.bymyself-connect` by default. Pass `--state-dir /path/to/private/directory` to choose another location. The owner-only directory stores local SQLite files. Feed snapshots in it contain source text in plaintext; protect host storage, backups and the service account accordingly. Preserve the directory when restarting. One connector process per registered input is sufficient.

Continuous mode retries temporary connection failures, HTTP 429 and server-side errors with a delay up to five minutes. One-shot mode returns a failure exit code. Correct malformed input at the reported byte offset, duplicate-ID conflicts or rejected credentials before restarting. Revoking a source stops further deliveries using that credential. To rotate it, replace the connector's token and restart with the same source ID and state directory. Existing records keep their provenance.

## Receive webhook events

Register a **Webhook** source in the destination context. A sender that supports a custom JSON body and bearer authentication can send the same record shape directly.

```http
POST /api/ingest/SOURCE_ID
Authorization: Bearer SOURCE_TOKEN
Content-Type: application/json

{"external_id":"bulletin-007","title":"Service notice","text":"Collection resumes Tuesday."}
```

Expect HTTP 201 for a new event and HTTP 200 for an exact retry, with a local ID and a `duplicate` flag. The limits are 256 characters for the external ID, 240 characters for the title and 65,536 UTF-8 bytes for the text. Remote webhook senders need a reachable TLS endpoint under the operator’s control. Follow the [Server hosting instructions](README.md) before exposing the service. Providers with a different event schema or signature scheme need a trusted adapter that validates the provider's request and transforms it into this format.
