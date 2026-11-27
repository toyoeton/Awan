#!/usr/bin/env bash
set -euo pipefail

artifact="target/deploy/awan.so"
program_keypair="target/deploy/awan-keypair.json"
program_id="8vZNXTex9JmPAADsTXVwwfTfVXUjbLBaTtassLD8dqvN"
backup="target/deploy/awan-devnet-backup-$(date -u +%Y%m%dT%H%M%SZ).so"

if [[ $# -ne 1 || "$1" != "--yes" ]]; then
  echo "Usage: npm run deploy:devnet -- --yes" >&2
  echo "This command reads the current Devnet program, saves a backup, then deploys the local artifact." >&2
  echo "No Devnet request or transaction was made; rerun with --yes only when you intend to deploy." >&2
  exit 2
fi

echo "Target cluster: Devnet"
bash scripts/check-elf-flags.sh 0x0 "$artifact"
sha256sum "$artifact"

if [[ ! -f "$program_keypair" ]]; then
  echo "Missing $program_keypair; refusing to deploy." >&2
  exit 1
fi
if ! command -v solana >/dev/null 2>&1; then
  echo "Solana CLI is required to inspect and back up the Devnet program." >&2
  exit 1
fi
derived_program_id="$(solana address -k "$program_keypair")"
if [[ "$derived_program_id" != "$program_id" ]]; then
  echo "Program keypair address $derived_program_id does not match expected program ID $program_id." >&2
  exit 1
fi
program_info="$(solana program show "$program_id" --url devnet --commitment finalized)" || {
  echo "Could not read program metadata from Devnet; refusing to deploy." >&2
  exit 1
}
upgrade_authority="$(awk -F: '/^(Authority|Upgrade Authority):/ { sub(/^[[:space:]]+/, "", $2); print $2; exit }' <<< "$program_info")"
last_deployed_slot="$(awk -F: '/^Last Deployed In Slot:/ { sub(/^[[:space:]]+/, "", $2); print $2; exit }' <<< "$program_info")"
if [[ -z "$upgrade_authority" || -z "$last_deployed_slot" ]]; then
  echo "Devnet program metadata did not include upgrade authority and last-deployed slot; refusing to deploy." >&2
  echo "$program_info" >&2
  exit 1
fi

echo "Program ID: $program_id"
echo "Upgrade authority: $upgrade_authority"
echo "Last deployed slot: $last_deployed_slot"

mkdir -p "$(dirname "$backup")"
echo "Saving current Devnet program to $backup"
solana program dump "$program_id" "$backup" --url devnet --commitment finalized
if [[ ! -s "$backup" ]]; then
  echo "Devnet backup is missing or empty; refusing to deploy." >&2
  exit 1
fi
echo "Backup SHA-256: $(sha256sum "$backup" | awk '{print $1}')"

echo "Deploying $artifact to Devnet under program ID $program_id."
NO_DNA=1 anchor deploy --program-name awan --provider.cluster devnet
