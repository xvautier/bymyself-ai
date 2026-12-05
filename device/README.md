# Bymyself One isolated device preview

Use **Add a Device** in the Mac vault to open Bymyself Devices, a separate sandboxed companion for Bonjour discovery and manual HTTPS addresses. It hands off to a browser only after the user confirms the address. The vault keeps its existing offline sandbox and passes no vault files to the companion. On iPhone, Android, Mac and Windows, open the same address in a supported browser. The device page can be installed as a web app where the browser supports installation. [Install on iPhone](https://support.apple.com/guide/iphone/iph42ab2f3a7/ios) · [Install in Safari on Mac](https://support.apple.com/en-ca/104996) · [Install in Chrome](https://support.google.com/chrome/answer/9658361)

The owner creates a named member and issues a ten-minute, one-use code for each client. Revocable browser sessions are independent. A user asks a local model directly and can follow up using recent turns held in the page's memory. The service gives the model only the current member's explicit request and conversation context. It has no vault or workspace access, transcript database, remote tool execution, or Internet fallback. The preview runs one inference request at a time. [Household requirements and release gates](../docs/bymyself-os.md) · [Hardware and test plan](../hardware/README.md)

## Choose an offline topology

Standalone use leaves Ethernet disconnected and wireless/discovery disabled. In the dedicated-client preview, use a cable-only switch or a physically isolated access point with **no uplink**, with the appliance and dedicated clients on that segment. Keep cellular, ordinary Wi-Fi, extra cables, and automatic network switching disabled on those clients. Use a LAN-only DNS resolver and a trusted, pre-provisioned HTTPS certificate. This setup does not require an Internet or cloud connection.

Inspect the actual network and each client before connecting them. Disconnect any uplink or dual-homed client. On the appliance, use static addresses without default gateways and scope Avahi to the dedicated interface. Verify that the model and its notices are present locally, including the exact Ollama tag, and that the installed Caddy, Avahi, Python 3.10+ with SQLite 3.35+, and Linux `ip` CLI operate offline. Download and authenticate any missing dependencies on a separate intake machine before bringing them onto the appliance. [Avahi interface settings](https://github.com/avahi/avahi/blob/master/man/avahi-daemon.conf.5.xml.in) · [Caddy TLS configuration](https://caddyserver.com/docs/caddyfile/directives/tls)

Use a local DNS name that resolves to the appliance address only on the isolated segment. Install the certificate's trust chain on the dedicated clients before testing. Do not bypass browser certificate errors. Resolve a missing trust chain or wrong address before proceeding.

## Commission a preview appliance

Commands below run from a reviewed repository checkout on the Linux appliance. Replace the example state path variables, interface, address, hostname, certificate paths, and model tag with the values verified for the device. The state directory and key belong to the dedicated operator account. The example uses an unprivileged HTTPS port.

```bash
set -euo pipefail
export BYMYSELF_DEVICE_STATE="$HOME/.bymyself-device/state.sqlite3"
export BYMYSELF_DEVICE_INTERFACE=enp1s0
export BYMYSELF_DEVICE_ADDRESS=192.168.50.2
export BYMYSELF_DEVICE_SUBNET=192.168.50.0/24
export BYMYSELF_DEVICE_ORIGIN=https://one.home.arpa:8443
export BYMYSELF_DEVICE_CERT="$HOME/device-tls/one.fullchain.pem"
export BYMYSELF_DEVICE_KEY="$HOME/device-tls/one.key"
export BYMYSELF_DEVICE_CA="$HOME/device-tls/household-ca.pem"
export BYMYSELF_DEVICE_MODEL=qwen2.5-coder:1.5b
umask 077

command -v python3 ip caddy avahi-publish-service ollama openssl curl
ip -4 address show dev "$BYMYSELF_DEVICE_INTERFACE"
python3 -m device check-isolation --interface "$BYMYSELF_DEVICE_INTERFACE" \
  --lan-address "$BYMYSELF_DEVICE_ADDRESS"
openssl x509 -in "$BYMYSELF_DEVICE_CERT" -noout -checkend 86400
openssl verify -CAfile "$BYMYSELF_DEVICE_CA" -verify_hostname one.home.arpa "$BYMYSELF_DEVICE_CERT"
```

Expect the dedicated address, no IPv4 or IPv6 default route, a valid certificate that matches local DNS, and an isolated physical topology confirmed by inspection. Where a certificate uses an intermediate, provide that chain to `openssl verify -untrusted` and use the full chain for Caddy. Stop if the network, address, certificate, trust chain, or any required executable fails verification. Confirm both loopback ports and the appliance HTTPS port are free before starting any new service.

Start a local model runtime in its own terminal with cloud features disabled. Use operator-approved model files already on the appliance. Stop if its local model list omits the chosen exact tag or reports a cloud model. [Ollama cloud settings](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features) · [Ollama chat API](https://docs.ollama.com/api/chat)

```bash
OLLAMA_NO_CLOUD=1 OLLAMA_HOST=127.0.0.1:11435 ollama serve
```

Initialize the appliance once, generate its HTTPS front end, validate it, then start the loopback service in its own terminal. Use the same checked-out source and variables in each terminal.

```bash
python3 -m device --state "$BYMYSELF_DEVICE_STATE" init --name "Bymyself Home" \
  --profile home --origin "$BYMYSELF_DEVICE_ORIGIN"
python3 -m device --state "$BYMYSELF_DEVICE_STATE" proxy-config \
  --lan-address "$BYMYSELF_DEVICE_ADDRESS" --lan-subnet "$BYMYSELF_DEVICE_SUBNET" \
  --certificate "$BYMYSELF_DEVICE_CERT" --key "$BYMYSELF_DEVICE_KEY" \
  > "$HOME/.bymyself-device/Caddyfile"
caddy validate --config "$HOME/.bymyself-device/Caddyfile" --adapter caddyfile
python3 -m device --state "$BYMYSELF_DEVICE_STATE" serve --model "$BYMYSELF_DEVICE_MODEL" --model-port 11435
```

Expect `Valid configuration` and a device service listening on `127.0.0.1:8976`. Keep the original state file on subsequent starts. The `init` command rejects an existing file. Stop if the local model cannot be verified. Start Caddy in another terminal.

```bash
caddy run --config "$HOME/.bymyself-device/Caddyfile" --adapter caddyfile
```

From a dedicated client on the isolated segment, verify local DNS and HTTPS before starting discovery. Install the approved trust chain on the client or pass the known CA explicitly for this test.

```bash
curl --cacert "$BYMYSELF_DEVICE_CA" --fail --silent --show-error \
  https://one.home.arpa:8443/api/device
```

Expect the device name and `"paired": false`, with no member details. Verify the correct source before sharing the address or any code. Verify a denied connection from outside the dedicated segment without connecting the appliance to another network. Only then start the local DNS-SD advertiser. Leave it running while discovery is needed.

```bash
python3 -m device --state "$BYMYSELF_DEVICE_STATE" advertise
```

## Add and revoke members

Run owner commands on the appliance console. Use the ID printed by `member-add` or select an existing ID from `members`. Create a new code for each client, give it directly to its intended member, and keep it out of chat and logs.

```bash
member_id=$(python3 -m device --state "$BYMYSELF_DEVICE_STATE" member-add "Household test member")
python3 -m device --state "$BYMYSELF_DEVICE_STATE" pair-code --member "$member_id"
python3 -m device --state "$BYMYSELF_DEVICE_STATE" devices
```

On Mac, choose **Add a Device** in the candidate vault app and verify the discovered device name and exact HTTPS address before opening it. Other clients open the same local address and enter the code in the secure device page. Use Safari **Add to Home Screen** on iPhone or **Add to Dock** on Mac, or the supported browser's **Install** action on Android and Windows. Complete pairing in the installed browser app if it uses its own session. Check that a second named member has a separate session, that a reused code fails, and that a question reaches the on-box model. Exercise a follow-up, logout, and owner revocation.

Revoke one client or remove a member and every associated session and unused code.

```bash
python3 -m device --state "$BYMYSELF_DEVICE_STATE" revoke DEVICE_ID
python3 -m device --state "$BYMYSELF_DEVICE_STATE" member-remove MEMBER_ID
```

Verify the revoked client needs a new invitation. To take sharing offline, stop the advertiser, Caddy, and the device service in that order. Stop the dedicated model runtime if unused. Confirm the appliance disappears from discovery and its HTTPS address stops responding. For standalone use, unplug the sharing cable and keep all networking and radios disabled. Retain the protected state for restoration, or revoke invitations and sessions before placing the appliance back in service.
