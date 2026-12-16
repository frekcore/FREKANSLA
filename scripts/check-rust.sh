#!/usr/bin/env bash
set -euo pipefail

# Run with bash scripts/check-rust.sh [path/to/Cargo.toml].
# Requires Rustup on the execution host. The repository toolchain file
# selects Rust and its components; this script never installs system packages.
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
if ! command -v rustup >/dev/null 2>&1 || ! command -v cargo >/dev/null 2>&1; then
  printf '%s\n' 'Rustup and Cargo must be installed on the execution host (https://rustup.rs/).' >&2
  exit 127
fi
manifest="${1:-tools/rust-smoke/Cargo.toml}"
if [[ ! -f "$manifest" ]]; then
  printf 'Missing manifest: %s\n' "$manifest" >&2
  exit 2
fi
rustup show active-toolchain
rustc --version --verbose
cargo --version
cargo fmt --manifest-path "$manifest" --all -- --check
cargo check --manifest-path "$manifest" --locked --all-targets
cargo clippy --manifest-path "$manifest" --locked --all-targets -- -D warnings
cargo test --manifest-path "$manifest" --locked
cargo build --manifest-path "$manifest" --locked --target wasm32-unknown-unknown
