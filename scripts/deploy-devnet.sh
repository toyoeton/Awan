#!/usr/bin/env bash
set -euo pipefail

target_cluster="devnet"
artifact="target/deploy/awan.so"
program_keypair="target/deploy/awan-keypair.json"
expected_program_id="8vZNXTex9JmPAADsTXVwwfTfVXUjbLBaTtassLD8dqvN"
send=false

if [[ $# -gt 1 || ( $# -eq 1 && "$1" != "--send" ) ]]; then
  echo "Usage: npm run deploy:devnet [-- --send]" >&2
  exit 2
fi
if [[ ${1:-} == "--send" ]]; then send=true; fi

echo "Target cluster: Devnet"
if [[ ! -f "$artifact" ]]; then
  echo "Missing $artifact; run npm run build first." >&2
  exit 1
fi
if ! command -v readelf >/dev/null 2>&1; then
  echo "readelf is required to verify the program artifact before deploy." >&2
  exit 1
fi

flags="$(readelf -h "$artifact" | awk -F: '$1 ~ /Flags/ { gsub(/^[[:space:]]+/, "", $2); print $2 }')"
if [[ -z "$flags" ]]; then
  echo "Could not read ELF Flags from $artifact; refusing to deploy." >&2
  exit 1
fi
echo "Artifact: $artifact"
echo "ELF Flags: $flags"
if [[ "$flags" != 0x0* ]]; then
  echo "Devnet build must use sBPF v0 (Flags 0x0); refusing to deploy." >&2
  exit 1
fi
sha256sum "$artifact"

if [[ "$send" != true ]]; then
  echo "Inspection only: no transaction sent. Add --send only when you intend to deploy this artifact to Devnet."
  exit 0
fi

if [[ ! -f "$program_keypair" ]]; then
  echo "Missing $program_keypair; refusing to deploy." >&2
  exit 1
fi
program_id="$(solana address -k "$program_keypair")"
if [[ "$program_id" != "$expected_program_id" ]]; then
  echo "Program keypair address does not match the declared Awan program ID; refusing to deploy." >&2
  exit 1
fi
echo "Program ID: $program_id"
NO_DNA=1 anchor deploy --program-name awan --provider.cluster devnet
