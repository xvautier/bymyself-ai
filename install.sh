#!/bin/bash
set -euo pipefail

bundle=bymyself.ai.app
legacy_bundle=BYMYSELF.ai.app
destination="$HOME/Applications"
replace=false

usage() {
    printf 'Usage: ./install.sh [--replace] [--destination DIRECTORY]\n'
    printf 'Build and install bymyself.ai locally on macOS 14+ with Xcode 16+.\n'
    printf 'An existing installation is preserved unless you choose --replace.\n'
}

fail() {
    printf '%s\n' "$*" >&2
    exit 1
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --help|-h) usage; exit 0 ;;
        --replace) replace=true; shift ;;
        --destination)
            [[ $# -gt 1 && -n "$2" && "$2" != -* ]] || fail 'Provide a directory after --destination.'
            destination=$2
            shift 2
            ;;
        *) fail "Unknown option: $1" ;;
    esac
done

case "$destination" in
    /*) ;;
    *) destination="$PWD/$destination" ;;
esac
installed="$destination/$bundle"

[[ "$(uname -s)" == Darwin ]] || fail 'This installer requires macOS. See portable/README.md for the portable build.'
macos_version=$(sw_vers -productVersion)
[[ ${macos_version%%.*} -ge 14 ]] || fail 'bymyself.ai requires macOS 14 or later.'
if ! xcode_version=$(xcodebuild -version 2>/dev/null) ||
    [[ ! "$xcode_version" =~ ^Xcode[[:space:]]+([0-9]+) ]] ||
    [[ "${BASH_REMATCH[1]}" -lt 16 ]]; then
    fail 'Install and select Xcode 16 or later, then finish Xcode’s first-launch setup.'
fi
command -v python3 >/dev/null || fail 'Python 3 is required to verify the built app.'

check_existing() {
    existing=
    local candidate
    # Enumerate actual names so a case-insensitive volume finds the legacy bundle once.
    for candidate in "$destination"/*; do
        case "${candidate##*/}" in
            "$bundle"|"$legacy_bundle")
                [[ -z "$existing" ]] || fail "Multiple bymyself.ai app bundles are present in $destination."
                existing=$candidate
                ;;
        esac
    done
    if [[ -n "$existing" ]]; then
        [[ "$replace" == true ]] || fail "Already installed at $existing. To keep a backup and replace it, run ./install.sh --replace."
        [[ -d "$existing" && ! -L "$existing" ]] ||
            fail "The item at $existing is not a regular app bundle."
        local identifier
        identifier=$(plutil -extract CFBundleIdentifier raw -o - "$existing/Contents/Info.plist" 2>/dev/null) ||
            fail "The item at $existing is not a bymyself.ai app bundle."
        [[ "$identifier" == com.coompose.vault ]] ||
            fail "The item at $existing belongs to a different app."
    fi
}

check_existing
cd "$(dirname "$0")"
mkdir -p .build "$destination"

build_lock=
install_lock=
stage=
backup=
backup_app=

cleanup() {
    if [[ -n "$backup_app" && -e "$backup_app" && ! -e "$installed" && ! -L "$installed" ]]; then
        if mv -n "$backup_app" "$existing" && [[ ! -e "$backup_app" ]]; then
            rmdir "$backup"
        else
            printf 'Your previous app is at %s.\n' "$backup_app" >&2
        fi
    fi
    if [[ -n "$stage" ]]; then rm -rf "$stage"; fi
    if [[ -n "$install_lock" ]]; then rmdir "$install_lock"; fi
    if [[ -n "$build_lock" ]]; then rmdir "$build_lock"; fi
}

trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

mkdir .build/.bymyself-install.lock 2>/dev/null || fail 'Another installation is using this source checkout.'
build_lock=.build/.bymyself-install.lock
mkdir "$destination/.bymyself-install.lock" 2>/dev/null || fail "Another installation is using $destination."
install_lock="$destination/.bymyself-install.lock"

BYMYSELF_SIGNING_IDENTITY=- BYMYSELF_UNIVERSAL=1 scripts/build-app
stage=$(mktemp -d "$destination/.bymyself-install.XXXXXX")
ditto "dist/$bundle" "$stage/$bundle"
scripts/verify-app "$stage/$bundle"

check_existing
if [[ -n "$existing" ]]; then
    backup=$(mktemp -d "$destination/.bymyself-previous.XXXXXX")
    backup_app="$backup/${existing##*/}"
    mv -n "$existing" "$backup_app"
    [[ -e "$backup_app" ]] || fail 'Could not preserve the existing app.'
fi

mv -n "$stage/$bundle" "$destination/"
[[ ! -e "$stage/$bundle" ]] || fail "The destination changed during installation. Check $installed."
printf 'Installed %s\n' "$installed"
if [[ -n "$backup_app" ]]; then printf 'Previous app saved at %s\n' "$backup_app"; fi
