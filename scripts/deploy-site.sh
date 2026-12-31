#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

fail() {
    printf '%s\n' "$*" >&2
    exit 1
}

[[ $# -eq 1 && $EUID -eq 0 ]] || fail "Run as root with prepare, activate, verify, or rollback."
release_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
release=${release_dir##*/}
[[ "$release_dir" == /opt/coompose-releases/personal-dataset-* && "$release" =~ ^personal-dataset-[a-z0-9-]+$ ]] ||
    fail "Use a unique /opt/coompose-releases/personal-dataset-* directory."
[[ "$(stat -c '%u:%a' "$release_dir")" == 0:700 ]] || fail "The release directory must be private and root-owned (0700)."
for command in docker curl cmp flock python3 sha256sum; do
    command -v "$command" >/dev/null || fail "Missing prerequisite: $command."
done

production=/opt/coompose
current_compose=$production/compose.yaml
prior_compose=$release_dir/prior-compose.yaml
prior_edge=$release_dir/prior-edge.Caddyfile
site_compose=$release_dir/site-compose.yaml
rollback_compose=$release_dir/rollback-compose.json
site_image=coompose-site:$release
rollback_image=coompose-app:before-$release
app=coompose-app-1
edge=coompose-caddy-1
candidate_port=13000
site_assets=(index.html trust.html styles.css icon.png app.js releases.json
    source/BYMYSELF.ai-source.zip source/BYMYSELF.ai-source.zip.sha256)
exec 9>/opt/coompose-releases/.personal-dataset.lock
flock -n 9 || fail "Another Coompose site operation is active."

compose() {
    docker compose --project-name coompose --project-directory "$production" "$@"
}

container_id() {
    docker inspect --type container --format '{{.Id}}' "$1"
}

probe_site() (
    set -euo pipefail
    base=$1
    shift
    for file in "${site_assets[@]}"; do
        path=$file
        case "$file" in
            index.html) path= ;;
            trust.html) path=${file%.html} ;;
        esac
        curl --noproxy '*' -fsS --max-time 10 "$@" "$base/$path" |
            cmp - "$release_dir/site/$file" || return 1
    done
    health=$(curl --noproxy '*' -fsS --max-time 10 "$@" "$base/health") || return 1
    [[ "$health" == ok ]] || return 1
    for path in /specs /specs/ /specs.html; do
        redirect=$(curl --noproxy '*' -sS --max-time 10 "$@" --output /dev/null \
            --write-out '%{http_code} %{redirect_url}' "$base$path") || return 1
        [[ "$redirect" == "308 $base/" ]] || { printf 'Unexpected redirect for %s: %s\n' "$path" "$redirect" >&2; return 1; }
    done
    for path in /library /api /mcp /feed.xml /Caddyfile.site /.env /themes.css /spatial.css /spatial.js \
        /concept-one.webp /concept-living.webp /concept-service.webp; do
        code=$(curl --noproxy '*' -sS --max-time 10 "$@" --output /dev/null --write-out '%{http_code}' "$base$path") || return 1
        [[ "$code" == 404 ]] || { printf '%s returned %s, expected 404\n' "$path" "$code" >&2; return 1; }
    done
    printf '%s\n' "Verified exact homepage, assets, health, and retired routes at $base."
)

live_home_digest() {
    local host
    host=$(cat "$release_dir/prior-site-host") || return 1
    curl --noproxy '*' -fsS --max-time 10 --resolve "$host:443:127.0.0.1" "https://$host/" | sha256sum
}

probe_tls() {
    local host redirect
    host=$(cat "$release_dir/prior-site-host") || return 1
    probe_site "https://$host" --resolve "$host:443:127.0.0.1" || return 1
    redirect=$(curl --noproxy '*' -fsS --max-time 10 \
        --resolve "www.$host:443:127.0.0.1" \
        --output /dev/null --write-out '%{http_code} %{redirect_url}' "https://www.$host/") || return 1
    [[ "$redirect" == "308 https://$host/" ]]
}

verify() {
    [[ "$(container_id "$edge")" == "$(cat "$release_dir/prior-edge-id")" ]] || return 1
    [[ "$(docker inspect --format '{{.Image}}' "$app")" == "$(docker image inspect --format '{{.Id}}' "$site_image")" ]] || return 1
    [[ "$(docker inspect --format '{{.State.Health.Status}}' "$app")" == healthy ]] || return 1
    [[ -z "$(docker inspect --format '{{range .Mounts}}{{if or (eq .Type "bind") (eq .Type "volume")}}{{.Destination}}{{end}}{{end}}' "$app")" ]] || return 1
    if [[ -s "$release_dir/prior-app-volume" ]]; then
        docker volume inspect "$(cat "$release_dir/prior-app-volume")" >/dev/null || return 1
    fi
    probe_site http://127.0.0.1:3000 && probe_tls
}

install_compose() {
    local source=$1 temporary
    temporary=$(mktemp "$production/.compose-site-XXXXXX") || return 1
    if ! install -m "$(stat -c %a "$prior_compose")" -o "$(stat -c %u "$prior_compose")" \
        -g "$(stat -c %g "$prior_compose")" "$source" "$temporary" ||
        ! mv -f -- "$temporary" "$current_compose"; then
        rm -f -- "$temporary"
        return 1
    fi
}

restore() {
    local restored_volume
    install_compose "$prior_compose" || return 1
    compose --env-file /dev/null -f "$rollback_compose" up -d --no-deps --no-build --pull never --wait --wait-timeout 60 app || return 1
    [[ "$(docker inspect --format '{{.Image}}' "$app")" == "$(cat "$release_dir/prior-app-image-id")" ]] || return 1
    [[ "$(container_id "$edge")" == "$(cat "$release_dir/prior-edge-id")" ]] || return 1
    restored_volume=$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/app/data"}}{{.Name}}{{end}}{{end}}' "$app") || return 1
    [[ "$restored_volume" == "$(cat "$release_dir/prior-app-volume")" ]] || return 1
    [[ "$(live_home_digest)" == "$(cat "$release_dir/prior-home-sha256")" ]] || return 1
    printf '%s\n' "Restored the previous image, Compose file, and HTTPS content."
}

case "$1" in
    prepare)
        [[ ! -e "$prior_compose" ]] || fail "This release directory was already used. Stage a fresh release."
        [[ -f "$current_compose" && ! -L "$current_compose" ]] || fail "Expected a regular $current_compose."
        if cmp -s "$production/Caddyfile" "$release_dir/Caddyfile"; then
            hostname=bymyself.ai
        elif cmp -s "$production/Caddyfile" "$release_dir/infra/edge/Caddyfile.legacy"; then
            hostname=coompose.com
        else
            fail "Production TLS configuration is in transition or differs from the reviewed Caddyfiles."
        fi
        printf '%s\n' "$hostname" >"$release_dir/prior-site-host"
        cp -- "$production/Caddyfile" "$prior_edge"
        docker compose version >/dev/null
        docker info >/dev/null
        [[ "$(curl --noproxy '*' -fsS --max-time 10 --resolve "$hostname:443:127.0.0.1" "https://$hostname/health")" == ok ]]
        live_home_digest >"$release_dir/prior-home-sha256"
        [[ "$(docker inspect --format '{{.State.Health.Status}}' "$app")" == healthy ]] || fail "Existing application is unhealthy."
        [[ "$(docker inspect --format '{{.State.Running}}' "$edge")" == true ]] || fail "Existing Caddy is down."
        [[ "$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$app")" == "$production" ]] ||
            fail "Existing app has an unexpected working directory."
        current_files=$(docker inspect --format '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$app")
        IFS=, read -r -a files <<< "$current_files"
        (( ${#files[@]} )) || fail "Could not identify the existing app's Compose files."
        legacy_args=()
        for file in "${files[@]}"; do
            [[ "$file" == /* && -r "$file" ]] || fail "Missing existing Compose file: $file."
            legacy_args+=(-f "$file")
        done

        cp -p -- "$current_compose" "$prior_compose"
        container_id "$app" >"$release_dir/prior-app-id"
        container_id "$edge" >"$release_dir/prior-edge-id"
        old_image_id=$(docker inspect --format '{{.Image}}' "$app")
        printf '%s\n' "$old_image_id" >"$release_dir/prior-app-image-id"
        old_volume=$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/app/data"}}{{.Name}}{{end}}{{end}}' "$app")
        : >"$release_dir/prior-app-volume"
        if [[ -n "$old_volume" ]]; then
            printf '%s\n' "$old_volume" >"$release_dir/prior-app-volume"
            docker volume inspect "$old_volume" >"$release_dir/prior-app-volume.json"
        else
            old_image=$(docker inspect --format '{{.Config.Image}}' "$app")
            [[ "$old_image" =~ ^(coompose-site:|coompose-app:before-)personal-dataset-[a-z0-9-]+$ ]] ||
                fail "Expected the legacy app data volume or a known static release."
            [[ -z "$(docker inspect --format '{{range .Mounts}}{{if or (eq .Type "bind") (eq .Type "volume")}}{{.Destination}}{{end}}{{end}}' "$app")" ]] ||
                fail "Unexpected data mounts on the previous static release."
        fi
        docker image tag "$old_image_id" "$rollback_image"
        docker inspect --format '{{json .Config.Env}}' "$app" >"$release_dir/prior-app-environment.json"
        compose "${legacy_args[@]}" config --format json |
            python3 -c 'import json, sys
model = json.load(sys.stdin)
with open(sys.argv[2]) as env_file:
    environment = dict(entry.split("=", 1) for entry in json.load(env_file))
app = model["services"]["app"]
app.pop("build", None)
app.pop("env_file", None)
app["image"] = sys.argv[1]
app["pull_policy"] = "never"
app["environment"] = {key: value.replace("$", "$$") for key, value in environment.items()}
json.dump(model, sys.stdout, indent=2)' "$rollback_image" "$release_dir/prior-app-environment.json" >"$rollback_compose"
        compose --env-file /dev/null -f "$rollback_compose" config --quiet
        rm -- "$release_dir/prior-app-environment.json"

        COOMPOSE_SITE_IMAGE="$site_image" compose --env-file /dev/null -f "$release_dir/compose.yaml" config >"$site_compose"
        compose --env-file /dev/null -f "$site_compose" config --quiet
        docker build --pull=false --network=none --tag "$site_image" "$release_dir"
        candidate=$(docker run -d --network host --read-only --cap-drop ALL --security-opt no-new-privileges:true \
            --tmpfs /tmp:rw,noexec,nosuid,size=8m,mode=1777 --env PORT="$candidate_port" "$site_image")
        trap 'docker rm -f "$candidate" >/dev/null' EXIT
        ready=false
        for _attempt in {1..20}; do
            if [[ "$(docker inspect --format '{{.State.Health.Status}}' "$candidate")" == healthy ]]; then
                ready=true
                break
            fi
            sleep 1
        done
        [[ "$ready" == true ]] || { docker logs "$candidate" >&2; fail "Isolated candidate failed health checks."; }
        probe_site "http://127.0.0.1:$candidate_port"
        touch "$release_dir/prepared"
        printf '%s\n' "Candidate and recovery prerequisites passed for $release. Production traffic is unchanged."
        ;;
    activate)
        [[ -f "$release_dir/prepared" ]] || fail "Run prepare successfully first."
        cmp -s "$current_compose" "$prior_compose" || fail "Production Compose changed after prepare; restage."
        [[ "$(container_id "$app")" == "$(cat "$release_dir/prior-app-id")" ]] || fail "Production app changed after prepare; restage."
        [[ "$(container_id "$edge")" == "$(cat "$release_dir/prior-edge-id")" ]] || fail "Production Caddy changed after prepare; restage."
        cmp "$production/Caddyfile" "$prior_edge" || fail "TLS Caddy configuration changed after prepare; restage."
        docker image inspect "$site_image" "$rollback_image" >/dev/null
        if install_compose "$site_compose" &&
            compose --env-file /dev/null -f "$current_compose" up -d --no-deps --no-build --pull never --wait --wait-timeout 45 app &&
            verify; then
            printf '%s\n' "Activated $release. Verify public HTTPS from a separate client."
        else
            restore || fail "Activation and automatic rollback failed; the saved rollback files are in $release_dir."
            fail "Activation verification failed and the previous application was restored."
        fi
        ;;
    verify)
        [[ -f "$release_dir/prepared" ]] || fail "No prepared release."
        verify || fail "Release verification failed."
        ;;
    rollback)
        [[ -f "$release_dir/prepared" ]] || fail "No prepared release."
        cmp -s "$production/Caddyfile" "$prior_edge" || fail "Roll back the domain configuration before restoring this site's predecessor."
        cmp -s "$current_compose" "$site_compose" || cmp -s "$current_compose" "$prior_compose" ||
            fail "Production Compose is neither this release nor its saved predecessor."
        restore || fail "Rollback verification failed; recovery files are in $release_dir."
        ;;
    *)
        fail "Run with prepare, activate, verify, or rollback."
        ;;
esac
