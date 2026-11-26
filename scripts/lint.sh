#!/usr/bin/env bash
set -euo pipefail

echo "Rust static lint (allow the existing settle_payout argument-count exception)"
NO_DNA=1 cargo clippy --workspace --all-targets -- -D warnings -A clippy::too_many_arguments

echo "TypeScript type check"
npx tsc --noEmit -p tsconfig.qa.json
npx tsc -b app/tsconfig.json

echo "Whitespace check"
git diff --check
