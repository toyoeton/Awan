#!/usr/bin/env bash
set -euo pipefail

wallet=".keys/test-wallet.json"
rpc="http://127.0.0.1:8899"

npm run build:local
if ! bash scripts/check-elf-flags.sh 0x3; then
  echo "Localnet tests require an sBPF v3 artifact with ELF Flags 0x3; refusing to run." >&2
  exit 1
fi

if [[ ! -f "$wallet" ]]; then
  echo "Missing local test wallet: $wallet" >&2
  echo "Create it with: solana-keygen new --no-bip39-passphrase --silent -o $wallet" >&2
  exit 1
fi

if ! solana cluster-version --url localhost >/dev/null 2>&1; then
  echo "Local validator is unavailable at $rpc; refusing to run tests." >&2
  exit 1
fi

echo "Target cluster: localnet ($rpc)"
if [[ -n "${TEST_GREP:-}" ]]; then
  echo "Mocha grep: $TEST_GREP"
fi
NO_DNA=1 anchor test --skip-build --skip-local-validator --provider.cluster localnet --provider.wallet "$wallet"
