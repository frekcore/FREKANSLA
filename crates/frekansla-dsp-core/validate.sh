#!/usr/bin/env bash
set -uo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." || exit 1
manifest=crates/frekansla-dsp-core/Cargo.toml
failed=0
run() {
  printf '\n>>> %s\n' "$*"
  "$@"
  local status=$?
  printf '<<< exit=%s\n' "$status"
  if (( status != 0 )); then failed=1; fi
}
run git rev-parse HEAD
run git status --short
run uname -a
if [[ -r /proc/cpuinfo ]]; then grep -m1 'model name' /proc/cpuinfo || true; fi
run node --version
run node crates/frekansla-dsp-core/fixtures/reference.mjs
run rustup show active-toolchain
run rustc --version --verbose
run cargo --version
run cargo fmt --manifest-path "$manifest" --all -- --check
run cargo check --manifest-path "$manifest" --locked --all-targets
run cargo clippy --manifest-path "$manifest" --locked --all-targets -- -D warnings
run cargo test --manifest-path "$manifest" --locked
run cargo build --manifest-path "$manifest" --locked --target wasm32-unknown-unknown
run cargo bench --manifest-path "$manifest" --locked --bench blocks
exit "$failed"
