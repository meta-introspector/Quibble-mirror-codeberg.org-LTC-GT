#!/usr/bin/env bash
set -euo pipefail

echo "=== TypeScript build ==="
pnpm build:ts

echo "=== Tauri / Rust cargo check ==="
cd application/src-tauri
cargo check
