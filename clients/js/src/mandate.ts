import { createHash, createPublicKey, verify as verifyEd25519 } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import { AgentMandate } from "./agent-sdk";
import { createMandateMessage, createMandateRevocationMessage, MandateV1 } from "./mandate-format";
export { createMandateMessage, createMandateRevocationMessage } from "./mandate-format";
export type { MandateV1 } from "./mandate-format";

export type MandateContext = {
  cluster: "devnet" | "localnet";
  program: string;
  duel: string;
  roomCreatedAt: string;
  agent: string;
  nowSeconds?: number;
  amountLamports?: bigint;
  currentBidLamports?: bigint;
};

export type VerifiedMandate = AgentMandate & {
  version: 1;
  program: string;
  owner: string;
  nonce: string;
  maxBidLamports: bigint;
  maxPerRaiseLamports: bigint;
  signatureBase64: string;
};

export type MandateErrorCode = "INVALID_MANDATE" | "INVALID_SIGNATURE" | "MANDATE_EXPIRED" |
  "OVER_CAP" | "PER_RAISE_LIMIT" | "WRONG_DUEL" | "WRONG_CLUSTER" | "WRONG_PROGRAM" |
  "WRONG_AGENT" | "WRONG_ROOM_INSTANCE" | "REPLAYED_NONCE" | "REVOKED" | "MANDATE_NOT_FOUND" | "WRONG_OWNER" | "INVALID_BID";

export class MandateError extends Error {
  constructor(readonly code: MandateErrorCode, message: string) { super(message); this.name = "MandateError"; }
  toJSON() { return { code: this.code, message: this.message }; }
}

const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
function parseKey(value: string, name: string): PublicKey {
  try { return new PublicKey(value); }
  catch { throw new MandateError("INVALID_MANDATE", `${name} must be a valid Solana public key.`); }
}

function decodeSignature(signatureBase64: string): Buffer {
  const signature = Buffer.from(signatureBase64, "base64");
  if (signature.length !== 64 || signature.toString("base64") !== signatureBase64) {
    throw new MandateError("INVALID_SIGNATURE", "Signature must be canonical base64 Ed25519 bytes.");
  }
  return signature;
}

export function verifyMandateSignature(mandate: MandateV1, signatureBase64: string): boolean {
  const message = canonicalMessage(mandate);
  const owner = parseKey(mandate.owner, "Owner");
  const publicKey = createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(owner.toBytes())]),
    format: "der",
    type: "spki",
  });
  try {
    return verifyEd25519(null, Buffer.from(message, "utf8"), publicKey, decodeSignature(signatureBase64));
  } catch (error) {
    if (error instanceof MandateError) throw error;
    return false;
  }
}

function nonceKey(mandate: MandateV1): string {
  return [mandate.cluster, mandate.program, mandate.owner, mandate.nonce].join(":");
}

function canonicalMessage(mandate: MandateV1): string {
  try { return createMandateMessage(mandate); }
  catch (error) { throw new MandateError("INVALID_MANDATE", error instanceof Error ? error.message : String(error)); }
}

/** In-memory reference registry. Production must persist this registry and its revocation state. */
export class MandateRegistry {
  private readonly records = new Map<string, { mandate: MandateV1; signatureBase64: string; revoked: boolean }>();
  private readonly claimedNonces = new Map<string, string>();

  register(mandate: MandateV1, signatureBase64: string, expected: Pick<MandateContext, "cluster" | "program" | "duel" | "roomCreatedAt">, nowSeconds = Math.floor(Date.now() / 1000)): VerifiedMandate {
    const message = canonicalMessage(mandate);
    const expiresAt = Math.floor(Date.parse(mandate.expiresAt) / 1000);
    if (expiresAt <= nowSeconds) throw new MandateError("MANDATE_EXPIRED", "Mandate has expired.");
    if (mandate.cluster !== expected.cluster) throw new MandateError("WRONG_CLUSTER", "Mandate cluster does not match the server cluster.");
    if (mandate.program !== expected.program) throw new MandateError("WRONG_PROGRAM", "Mandate program does not match the configured Awan program.");
    if (mandate.duel !== expected.duel) throw new MandateError("WRONG_DUEL", "Mandate is bound to a different auction room.");
    if (mandate.roomCreatedAt !== expected.roomCreatedAt) throw new MandateError("WRONG_ROOM_INSTANCE", "Mandate is bound to a different auction room instance.");
    if (!verifyMandateSignature(mandate, signatureBase64)) throw new MandateError("INVALID_SIGNATURE", "Owner signature does not authenticate this mandate.");

    const id = createHash("sha256").update(message, "utf8").digest("hex");
    const claim = nonceKey(mandate);
    if (this.claimedNonces.has(claim)) throw new MandateError("REPLAYED_NONCE", "This mandate nonce has already been registered.");
    this.claimedNonces.set(claim, id);
    this.records.set(id, { mandate: structuredClone(mandate), signatureBase64, revoked: false });
    return this.toVerified(id, this.records.get(id)!);
  }

  authorize(id: string, context: MandateContext): VerifiedMandate {
    const record = this.records.get(id);
    if (!record) throw new MandateError("MANDATE_NOT_FOUND", "Mandate is not registered.");
    if (record.revoked) throw new MandateError("REVOKED", "Mandate has been revoked.");
    const { mandate } = record;
    const claim = nonceKey(mandate);
    if (this.claimedNonces.get(claim) !== id) throw new MandateError("REPLAYED_NONCE", "Mandate nonce is not owned by this registered mandate.");
    if (mandate.cluster !== context.cluster) throw new MandateError("WRONG_CLUSTER", "Mandate cluster does not match the requested action.");
    if (mandate.program !== context.program) throw new MandateError("WRONG_PROGRAM", "Mandate program does not match the requested action.");
    if (mandate.duel !== context.duel) throw new MandateError("WRONG_DUEL", "Mandate is bound to a different auction room.");
    if (mandate.roomCreatedAt !== context.roomCreatedAt) throw new MandateError("WRONG_ROOM_INSTANCE", "Mandate is bound to a different auction room instance.");
    if (mandate.agent !== context.agent) throw new MandateError("WRONG_AGENT", "Mandate is bound to a different agent wallet.");
    const nowSeconds = context.nowSeconds ?? Math.floor(Date.now() / 1000);
    if (Math.floor(Date.parse(mandate.expiresAt) / 1000) <= nowSeconds) throw new MandateError("MANDATE_EXPIRED", "Mandate has expired.");
    if (!verifyMandateSignature(mandate, record.signatureBase64)) throw new MandateError("INVALID_SIGNATURE", "Stored signature no longer authenticates the mandate.");

    const maxBid = BigInt(mandate.maxBidLamports);
    const maxPerRaise = BigInt(mandate.maxPerRaiseLamports);
    if (context.amountLamports !== undefined) {
      if (context.amountLamports > maxBid) throw new MandateError("OVER_CAP", "Bid exceeds the mandate maximum.");
      if (context.currentBidLamports !== undefined && context.amountLamports <= context.currentBidLamports) {
        throw new MandateError("INVALID_BID", "Bid must exceed the current bid.");
      }
      if (context.currentBidLamports === undefined || context.amountLamports - context.currentBidLamports > maxPerRaise) {
        throw new MandateError("PER_RAISE_LIMIT", "Raise exceeds the mandate per-raise limit.");
      }
    }
    return this.toVerified(id, record);
  }

  revoke(id: string, ownerSignatureBase64: string): void {
    const record = this.records.get(id);
    if (!record) throw new MandateError("MANDATE_NOT_FOUND", "Mandate is not registered.");
    const message = createMandateRevocationMessage(record.mandate, id);
    const owner = parseKey(record.mandate.owner, "Owner");
    const publicKey = createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, Buffer.from(owner.toBytes())]),
      format: "der",
      type: "spki",
    });
    try {
      if (!verifyEd25519(null, Buffer.from(message, "utf8"), publicKey, decodeSignature(ownerSignatureBase64))) {
        throw new MandateError("WRONG_OWNER", "Revocation signature must come from the mandate owner.");
      }
    } catch (error) {
      if (error instanceof MandateError) throw error;
      throw new MandateError("INVALID_SIGNATURE", "Could not verify the mandate revocation signature.");
    }
    record.revoked = true;
  }

  private toVerified(id: string, record: { mandate: MandateV1; signatureBase64: string; revoked: boolean }): VerifiedMandate {
    const mandate = record.mandate;
    return {
      id, version: 1, program: mandate.program, owner: mandate.owner, nonce: mandate.nonce,
      agent: mandate.agent, duel: mandate.duel, cluster: mandate.cluster,
      maxBid: BigInt(mandate.maxBidLamports), perRaiseLimit: BigInt(mandate.maxPerRaiseLamports),
      maxBidLamports: BigInt(mandate.maxBidLamports), maxPerRaiseLamports: BigInt(mandate.maxPerRaiseLamports),
      expiresAt: Math.floor(Date.parse(mandate.expiresAt) / 1000), revoked: record.revoked,
      signatureBase64: record.signatureBase64,
    };
  }
}

export function mandateErrorResult(error: unknown) {
  if (error instanceof MandateError) return { ok: false as const, error: error.toJSON() };
  return { ok: false as const, error: { code: "INTERNAL_ERROR", message: error instanceof Error ? error.message : String(error) } };
}
