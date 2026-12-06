#!/usr/bin/env bash
# Release the program from one build.
#
#   scripts/release.sh          build with the locked dependencies, run every test against that
#                               binary, and record its SHA-256 next to it
#   scripts/release.sh verify   after deploying: check the program bytes on chain match the record,
#                               and show the upgrade authority
#
# Deploy target/deploy/macromemes.so as built here; do not rebuild in between. RPC_URL picks the
# cluster for verify (default: mainnet-beta).
set -euo pipefail
cd "$(dirname "$0")/.."

PROGRAM_ID=7ti5pmbDufcf9BZh6XNMcEcsBi7asox1GNvX4e5HqaFE
SO=target/deploy/macromemes.so
RECORD=$SO.sha256

case "${1:-build}" in
  build)
    cargo build-sbf --manifest-path programs/macromemes/Cargo.toml -- --locked
    # The tests load $SO; cargo test builds only the host-side test code.
    cargo test --manifest-path programs/macromemes/Cargo.toml --locked
    sha256sum "$SO" | tee "$RECORD"
    ;;
  verify)
    [[ -f $RECORD ]] || { echo "No $RECORD: run scripts/release.sh first" >&2; exit 1; }
    dumped=$(mktemp)
    trap 'rm -f "$dumped"' EXIT
    solana program dump "$PROGRAM_ID" "$dumped" --url "${RPC_URL:-mainnet-beta}" >/dev/null
    # The program account can be longer than the binary, after an extend; anything past the
    # binary must then be zero padding.
    expected=$(cut -d' ' -f1 "$RECORD")
    size=$(stat -c %s "$SO")
    actual=$(head -c "$size" "$dumped" | sha256sum | cut -d' ' -f1)
    if [[ $actual != "$expected" ]]; then
      echo "MISMATCH: on chain $actual, released $expected" >&2
      exit 1
    fi
    if tail -c +"$((size + 1))" "$dumped" | tr -d '\0' | grep -q .; then
      echo "MISMATCH: non-zero bytes after the released binary" >&2
      exit 1
    fi
    echo "On-chain program matches the release: $expected"
    solana program show "$PROGRAM_ID" --url "${RPC_URL:-mainnet-beta}"
    ;;
  *)
    echo "usage: scripts/release.sh [verify]" >&2
    exit 1
    ;;
esac
