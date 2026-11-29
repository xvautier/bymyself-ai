#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

fail() { printf '%s\n' "$*" >&2; exit 1; }

[[ $# -eq 1 && $EUID -eq 0 ]] || fail "Run as root with prepare, bridge, verify, finalize, or rollback."
release_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
[[ "$release_dir" == /opt/coompose-releases/personal-dataset-* ]] || fail "Use a staged site release."
[[ "$(stat -c '%u:%a' "$release_dir")" == 0:700 ]] || fail "Release directory must be root-owned and private."

edge=coompose-caddy-1
active=/opt/coompose/Caddyfile
before=$release_dir/infra/edge/Caddyfile.legacy
bridge=$release_dir/infra/edge/Caddyfile.transition
final=$release_dir/Caddyfile
remote_file=/tmp/bymyself-site-edge.Caddyfile
expected_ip=34.58.82.201

exec 9>/opt/coompose-releases/.personal-dataset.lock
flock -n 9 || fail "Another site or domain rollout is active."

stage_config() {
    docker cp "$1" "$edge:$remote_file" >/dev/null &&
        docker exec "$edge" caddy validate --config "$remote_file" --adapter caddyfile
}

apply_config() {
    stage_config "$1" &&
        docker exec "$edge" caddy reload --config "$remote_file" --adapter caddyfile &&
        cat "$1" >"$active"
}

health() {
    local hostname=$1
    [[ "$(curl --noproxy '*' -fsS --max-time 12 --resolve "$hostname:443:127.0.0.1" "https://$hostname/health")" == ok ]]
}

check_dns() {
    python3 - "$expected_ip" <<'PY'
import socket
import sys
for host in ("bymyself.ai", "www.bymyself.ai"):
    try:
        ips = {info[4][0] for info in socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)}
    except socket.gaierror as error:
        raise SystemExit(f"{host} fails DNS resolution: {error}")
    if ips != {sys.argv[1]}:
        raise SystemExit(f"{host} resolves to {', '.join(sorted(ips))}, expected only {sys.argv[1]}.")
    print(f"{host} resolves to {sys.argv[1]}")
PY
}

check_new_site() (
    set -o pipefail
    local mode=$1 target status
    local curl_args=(--noproxy '*' -fsS --max-time 12)
    if [[ "$mode" == local ]]; then
        curl_args+=(--resolve bymyself.ai:443:127.0.0.1 --resolve www.bymyself.ai:443:127.0.0.1)
    fi
    for target in index.html styles.css icon.png app.js releases.json \
        source/BYMYSELF.ai-source.zip source/BYMYSELF.ai-source.zip.sha256; do
        local route=$target
        if [[ "$target" == index.html ]]; then route=; fi
        curl "${curl_args[@]}" "https://bymyself.ai/$route" | cmp - "$release_dir/site/$target" || return 1
    done
    for target in /themes.css /spatial.css /spatial.js; do
        status=$(curl "${curl_args[@]}" --no-fail -o /dev/null -w '%{http_code}' "https://bymyself.ai$target") || return 1
        [[ "$status" == 404 ]] || return 1
    done
    [[ "$(curl "${curl_args[@]}" https://bymyself.ai/health)" == ok ]] || return 1
    status=$(curl "${curl_args[@]}" -o /dev/null -w '%{http_code} %{redirect_url}' 'https://www.bymyself.ai/?from=www') || return 1
    [[ "$status" == '308 https://bymyself.ai/?from=www' ]]
)

check_legacy_redirects() {
    local host status
    for host in coompose.com www.coompose.com; do
        status=$(curl --noproxy '*' -fsS --max-time 12 --resolve "$host:443:127.0.0.1" \
            -o /dev/null -w '%{http_code} %{redirect_url}' "https://$host/updates?from=legacy") || return 1
        [[ "$status" == '308 https://bymyself.ai/updates?from=legacy' ]] || return 1
    done
}

case "$1" in
    prepare)
        cmp -s "$active" "$before" || fail "The live configuration differs from the reviewed starting point."
        health coompose.com || fail "The current site's HTTPS health check failed."
        [[ "$(docker inspect --format '{{.State.Running}}' "$edge")" == true ]] || fail "The TLS container is down."
        stage_config "$bridge"
        stage_config "$final"
        touch "$release_dir/domain-prepared"
        printf '%s\n' "Both edge configurations validated. Live DNS and edge are unchanged."
        ;;
    bridge)
        [[ -f "$release_dir/domain-prepared" ]] || fail "Prepare the domain configurations first."
        cmp -s "$active" "$before" || fail "The active edge config changed. Review before continuing."
        check_dns
        curl --noproxy '*' -fsS --max-time 12 --resolve coompose.com:443:127.0.0.1 https://coompose.com/ |
            cmp - "$release_dir/site/index.html" || fail "Publish the verified site image before bringing up the new domain."
        if ! apply_config "$bridge" || ! health coompose.com; then
            apply_config "$before" && health coompose.com || fail "Bridge failed and edge rollback could not be verified."
            fail "Bridge failed. Restored the former HTTPS configuration."
        fi
        printf '%s\n' "Both hostnames are configured. Wait for BYMYSELF.ai certificates, then run verify."
        ;;
    verify)
        [[ -f "$release_dir/domain-prepared" ]] || fail "Prepare the domain configurations first."
        check_dns
        check_new_site local && check_new_site public || fail "BYMYSELF.ai HTTPS, assets, or redirect is not ready."
        printf '%s\n' "BYMYSELF.ai HTTPS, public assets, health, and www redirect verified."
        ;;
    finalize)
        [[ -f "$release_dir/domain-prepared" ]] || fail "Prepare the domain configurations first."
        cmp -s "$active" "$bridge" || fail "The dual-domain configuration is not active."
        check_dns
        check_new_site local && check_new_site public || fail "Verify BYMYSELF.ai HTTPS before redirecting the former domain."
        if ! apply_config "$final" || ! check_new_site public || ! check_legacy_redirects; then
            apply_config "$bridge" && health coompose.com || fail "Redirect failed and edge rollback could not be verified."
            fail "Redirect failed. Restored both serving hostnames."
        fi
        printf '%s\n' "BYMYSELF.ai is canonical. Both former HTTPS hostnames redirect permanently."
        ;;
    rollback)
        [[ -f "$release_dir/domain-prepared" ]] || fail "Prepare the domain configurations first."
        if cmp -s "$active" "$final"; then
            apply_config "$bridge" && health coompose.com && check_new_site public
            printf '%s\n' "Restored both serving hostnames. New-host DNS remains active."
        elif cmp -s "$active" "$bridge"; then
            apply_config "$before" && health coompose.com
            printf '%s\n' "Restored the former HTTPS configuration. Restore the new-domain DNS if needed."
        else
            fail "The live edge configuration differs from both reviewed deployment states."
        fi
        ;;
    *)
        fail "Use prepare, bridge, verify, finalize, or rollback."
        ;;
esac
