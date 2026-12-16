#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.."
manifest=crates/frekansla-dsp-core/Cargo.toml
git rev-parse HEAD
git status --short
uname -a
if [[ -r /proc/cpuinfo ]]; then grep -m1 'model name' /proc/cpuinfo || true; fi
if [[ -r /proc/meminfo ]]; then grep -m1 '^MemTotal:' /proc/meminfo || true; fi
node --version
node crates/frekansla-dsp-core/fixtures/reference.mjs
bash scripts/check-rust.sh "$manifest"
# Build before measuring so compiler RSS and CPU are not conflated with DSP.
cargo bench --manifest-path "$manifest" --locked --bench blocks --no-run
# Cargo JSON selects the exact executable, never a stale glob match.
binary="$(cargo bench --manifest-path "$manifest" --locked --bench blocks --no-run --message-format=json | node -e '
let s=""; process.stdin.on("data",c=>s+=c); process.stdin.on("end",()=>{
 const a=s.trim().split("\n").filter(Boolean).map(JSON.parse).filter(x=>x.reason==="compiler-artifact" && x.target.name==="blocks" && x.executable);
 if(a.length!==1) process.exit(1); console.log(a[0].executable);
});')"
test -x "$binary"
if [[ -x /usr/bin/time ]]; then
  /usr/bin/time -v "$binary"
else
  echo 'GNU time unavailable; process CPU and RSS not measured' >&2
  "$binary"
fi

# Build real, runnable Wasm ABI, not just an rlib. No private code.
RUSTFLAGS="-C link-arg=--strip-all" cargo build --manifest-path "$manifest" --locked --release --target wasm32-unknown-unknown --bin wasm_bridge
wasm=crates/frekansla-dsp-core/target/wasm32-unknown-unknown/release/wasm_bridge.wasm
node crates/frekansla-dsp-core/browser/abi.test.mjs "$wasm"
status=0
node crates/frekansla-dsp-core/browser/browser.test.mjs "$wasm" || status=1
# Transfer the verified public binary to the downstream private repo without publishing a release.
printf 'CVLN_WASM_BASE64='; base64 -w0 "$wasm"; printf '\n'

# RUST-004: public synthetic browser qualification, never private application code.
qualification_tmp="${RUNNER_TEMP:-$(mktemp -d)}"
python3 -m venv "$qualification_tmp/rust004-venv"
"$qualification_tmp/rust004-venv/bin/pip" install --disable-pip-version-check --timeout 30 --retries 1 playwright==1.56.0 psutil==7.1.0
qpy="$qualification_tmp/rust004-venv/bin/python"
# Preserve security and browser-start failures without preventing other measurements.
"$qpy" crates/frekansla-dsp-core/browser/qualification.py "$wasm" chromium || status=1
"$qpy" -m playwright install --with-deps webkit
"$qpy" crates/frekansla-dsp-core/browser/qualification.py "$wasm" webkit || status=1
# Prioritize deterministic diagnostics in RUST-007; retain the repeatable RUST-006 profiler.
"$qpy" crates/frekansla-dsp-core/browser/diagnostic.py "$wasm" webkit || status=1
"$qpy" crates/frekansla-dsp-core/browser/diagnostic.py "$wasm" chromium || status=1
exit "$status"
