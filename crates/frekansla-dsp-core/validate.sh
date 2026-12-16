#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
manifest=crates/frekansla-dsp-core/Cargo.toml
git rev-parse HEAD
git status --short
uname -a
if [[ -r /proc/cpuinfo ]]; then grep -m1 'model name' /proc/cpuinfo || true; fi
node --version
node crates/frekansla-dsp-core/fixtures/reference.mjs
bash scripts/check-rust.sh "$manifest"
cargo bench --manifest-path "$manifest" --locked --bench blocks
