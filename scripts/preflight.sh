#!/usr/bin/env bash
set -uo pipefail

cd "$(dirname "$0")/.."
failed=0
pass() { printf 'PASS: %s\n' "$1"; }
fail() { printf 'FAIL: %s\n' "$1"; failed=1; }

cluster="$(awk '/^\[provider\]/{inside=1;next}/^\[/{inside=0} inside && /^cluster[[:space:]]*=/{gsub(/["[:space:]]/, "", $3); print $3; exit}' Anchor.toml)"
program="$(sed -n 's/^[[:space:]]*declare_id!("\([^"]*\)");.*/\1/p' programs/awan/src/lib.rs | head -1)"
printf 'Configured cluster: %s\n' "${cluster:-unknown}"
printf 'Program ID: %s\n' "${program:-unknown}"
if [[ "$cluster" == "devnet" && "$program" == "8vZNXTex9JmPAADsTXVwwfTfVXUjbLBaTtassLD8dqvN" ]]; then pass "cluster and program configuration"; else fail "cluster or program configuration"; fi

printf '\nGit status:\n'
git status --short --branch
if [[ -z "$(git status --porcelain)" ]]; then pass "working tree is clean"; else fail "working tree has uncommitted changes"; fi

artifact="target/deploy/awan.so"
if [[ -f "$artifact" ]] && command -v readelf >/dev/null 2>&1; then
  flags="$(readelf -h "$artifact" | awk -F: '$1 ~ /Flags/ {gsub(/^[[:space:]]+/, "", $2); split($2, parts, /[,[:space:]]+/); print parts[1]}')"
  printf 'Artifact ELF Flags: %s\n' "${flags:-unreadable}"
  if [[ "$flags" == "0x0" ]]; then pass "Devnet artifact architecture"; else fail "Devnet artifact must have ELF Flags 0x0"; fi
else
  printf 'Artifact ELF Flags: unavailable (%s missing or readelf unavailable)\n' "$artifact"
  fail "artifact flags could not be read"
fi

printf '\nSecrets scan:\n'
if python3 - <<'PY'
import os, re, subprocess, sys
from pathlib import Path

tracked = subprocess.check_output(["git", "ls-files", "-z"]).decode().split("\0")
paths = [Path(p) for p in tracked if p]
dist = Path("app/dist")
if dist.exists():
    paths += [p for p in dist.rglob("*") if p.is_file()]

patterns = {
    "API token or credential URL": re.compile(r"https?://[^\s\"'<>]*(?:api-key|apikey|access[_-]?token)=([^&\s\"'<>]{8,})", re.I),
    "API key assignment": re.compile(r"(?:api[_-]?key|helius[_-]?key)[\"']?\s*[:=]\s*[\"']?[A-Za-z0-9._-]{12,}", re.I),
    "keypair JSON array": re.compile(r"\[\s*\d{1,3}(?:\s*,\s*\d{1,3}){63}\s*\]"),
    "private-key PEM": re.compile(r"-----BEGIN (?:OPENSSH |RSA |EC )?PRIVATE KEY-----"),
}
base58_pattern = re.compile(r"(?<![1-9A-HJ-NP-Za-km-z])[1-9A-HJ-NP-Za-km-z]{80,90}(?![1-9A-HJ-NP-Za-km-z])")
base58_alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
def base58_decoded_size(value):
    number = 0
    for char in value:
        number = number * 58 + base58_alphabet.index(char)
    return (number.bit_length() + 7) // 8 + len(value) - len(value.lstrip("1"))
findings = []
for path in paths:
    if not path.is_file():
        continue
    if any(part == ".keys" for part in path.parts) or path.suffix.lower() in {".pem", ".key"}:
        findings.append((str(path), "tracked key-material path"))
        continue
    if path.name.startswith(".env") and path.name not in {".env.example"} and path.as_posix() in tracked:
        findings.append((str(path), "tracked environment file"))
        continue
    try:
        content = path.read_bytes()
        if b"\0" in content:
            continue
        text = content.decode("utf-8", "ignore")
    except OSError:
        continue
    for label, pattern in patterns.items():
        if pattern.search(text):
            findings.append((str(path), label))
    if any(base58_decoded_size(match.group()) == 64 for match in base58_pattern.finditer(text)):
        findings.append((str(path), "base58 64-byte key candidate"))
env_files = []
for current, directories, filenames in os.walk("."):
    directories[:] = [name for name in directories if name not in {".git", "node_modules", "target", ".keys"}]
    env_files.extend(Path(current) / name for name in filenames if name.startswith(".env") and name != ".env.example")
for env_file in env_files:
    try:
        env_text = env_file.read_text(errors="ignore")
    except OSError:
        continue
    for label, pattern in patterns.items():
        if pattern.search(env_text):
            findings.append((str(env_file), label))
    if any(base58_decoded_size(match.group()) == 64 for match in base58_pattern.finditer(env_text)):
        findings.append((str(env_file), "base58 64-byte key candidate"))
    for line in env_text.splitlines():
        if line.lstrip().startswith("VITE_SOLANA_RPC_ENDPOINT=") and line.split("=", 1)[1].strip().strip("\"'"):
            findings.append((str(env_file), "local RPC URL must not be stored in this offline checkout"))
if findings:
    for path, kind in findings:
        print(f"Potential {kind}: {path}")
    sys.exit(1)
print("No credential patterns found in tracked files or app/dist.")
PY
then pass "tracked files and production bundle contain no detected credentials"; else fail "potential credential pattern found"; fi

if [[ "$failed" -eq 0 ]]; then
  printf '\nPREFLIGHT: PASS\n'
else
  printf '\nPREFLIGHT: FAIL\n'
fi
exit "$failed"
