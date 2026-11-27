import { PublicKey } from "@solana/web3.js";

export type MandateV1 = {
  version: 1;
  cluster: "devnet" | "localnet";
  program: string;
  duel: string;
  roomCreatedAt: string;
  owner: string;
  agent: string;
  maxBidLamports: string;
  maxPerRaiseLamports: string;
  expiresAt: string;
  nonce: string;
};

function key(value: string, field: string): string {
  try { return new PublicKey(value).toBase58(); }
  catch { throw new Error(`${field} must be a valid Solana public key.`); }
}
function amount(value: string, field: string): bigint {
  if (!/^[1-9][0-9]*$/.test(value)) throw new Error(`${field} must be a positive integer lamport string.`);
  const parsed = BigInt(value);
  if (parsed > 18_446_744_073_709_551_615n) throw new Error(`${field} exceeds u64.`);
  return parsed;
}
function sol(lamports: bigint): string {
  const whole = lamports / 1_000_000_000n;
  const fraction = (lamports % 1_000_000_000n).toString().padStart(9, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

export function createMandateMessage(mandate: MandateV1): string {
  if (mandate.version !== 1) throw new Error("Only mandate version 1 is supported.");
  const maxBid = amount(mandate.maxBidLamports, "Max bid");
  const maxPerRaise = amount(mandate.maxPerRaiseLamports, "Max per raise");
  if (maxPerRaise > maxBid) throw new Error("Max per raise cannot exceed the maximum total bid.");
  if (mandate.cluster !== "devnet" && mandate.cluster !== "localnet") throw new Error("Cluster must be devnet or localnet.");
  if (!/^(0|[1-9][0-9]*)$/.test(mandate.roomCreatedAt) || BigInt(mandate.roomCreatedAt) > 9_223_372_036_854_775_807n) {
    throw new Error("Room creation time must be a nonnegative i64 timestamp string.");
  }
  const expiryMs = Date.parse(mandate.expiresAt);
  if (!Number.isFinite(expiryMs) || new Date(expiryMs).toISOString() !== mandate.expiresAt) throw new Error("Expiry must be a canonical ISO timestamp.");
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(mandate.nonce)) throw new Error("Nonce must be 16 to 128 URL-safe characters.");
  return [
    "Awan Agent Mandate v1",
    "Domain: awan://agent-mandate",
    `Cluster: ${mandate.cluster}`,
    `Program: ${key(mandate.program, "Program")}`,
    `Duel: ${key(mandate.duel, "Duel")}`,
    `Room created at: ${mandate.roomCreatedAt}`,
    `Owner: ${key(mandate.owner, "Owner")}`,
    `Agent: ${key(mandate.agent, "Agent")}`,
    `Max bid: ${sol(maxBid)} SOL (${maxBid} lamports)`,
    `Max per raise: ${sol(maxPerRaise)} SOL (${maxPerRaise} lamports)`,
    `Expires: ${mandate.expiresAt}`,
    `Nonce: ${mandate.nonce}`,
  ].join("\n");
}

export function createMandateRevocationMessage(mandate: MandateV1, mandateId: string): string {
  return [
    "Awan Agent Mandate Revocation v1",
    "Domain: awan://agent-mandate/revoke",
    `Cluster: ${mandate.cluster}`,
    `Program: ${key(mandate.program, "Program")}`,
    `Duel: ${key(mandate.duel, "Duel")}`,
    `Owner: ${key(mandate.owner, "Owner")}`,
    `Mandate: ${mandateId}`,
    `Nonce: ${mandate.nonce}`,
  ].join("\n");
}
