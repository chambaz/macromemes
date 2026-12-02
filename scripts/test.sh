#!/usr/bin/env bash
# Build the program and run its tests against the mainnet Phoenix binaries.
set -euo pipefail
cd "$(dirname "$0")/.."
cargo build-sbf --manifest-path programs/macromemes/Cargo.toml
cargo test --manifest-path programs/macromemes/Cargo.toml "$@"
