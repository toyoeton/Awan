#!/usr/bin/env bash
set -euo pipefail

expected_flags="${1:-}"
artifact="${2:-target/deploy/awan.so}"

if [[ "$expected_flags" != "0x0" && "$expected_flags" != "0x3" ]]; then
  echo "Usage: bash scripts/check-elf-flags.sh <0x0|0x3> [artifact]" >&2
  exit 2
fi
if [[ ! -f "$artifact" ]]; then
  echo "Missing program artifact: $artifact" >&2
  exit 1
fi
if ! command -v readelf >/dev/null 2>&1; then
  echo "readelf is required to inspect the program artifact." >&2
  exit 1
fi

flags="$(readelf -h "$artifact" | awk -F: '$1 ~ /Flags/ { gsub(/^[[:space:]]+/, "", $2); split($2, parts, /[,[:space:]]+/); print parts[1] }')"
if [[ -z "$flags" ]]; then
  echo "Could not read ELF Flags from $artifact." >&2
  exit 1
fi

echo "Artifact: $artifact"
echo "ELF Flags: $flags"
if [[ "$flags" != "$expected_flags" ]]; then
  echo "Expected ELF Flags $expected_flags, found $flags; refusing to continue." >&2
  exit 1
fi
