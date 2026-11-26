import assert from "node:assert/strict";
import { createPrivateKey, sign } from "node:crypto";
import { Keypair } from "@solana/web3.js";
import { AskFirstQueue } from "../src/ask-first";
import {
  createMandateMessage,
  createMandateRevocationMessage,
  MandateError,
  MandateRegistry,
  MandateV1,
} from "../src/mandate";

const PKCS8_SEED_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const owner = Keypair.generate();
const outsider = Keypair.generate();
const agent = Keypair.generate();
const duel = Keypair.generate().publicKey.toBase58();
const program = "8vZNXTex9JmPAADsTXVwwfTfVXUjbLBaTtassLD8dqvN";
const now = 1_800_000_000;

function signMessage(keypair: Keypair, message: string): string {
  const privateKey = createPrivateKey({
    key: Buffer.concat([PKCS8_SEED_PREFIX, Buffer.from(keypair.secretKey.subarray(0, 32))]),
    format: "der", type: "pkcs8",
  });
  return sign(null, Buffer.from(message, "utf8"), privateKey).toString("base64");
}

function mandate(overrides: Partial<MandateV1> = {}): MandateV1 {
  return {
    version: 1,
    cluster: "devnet",
    program,
    duel,
    owner: owner.publicKey.toBase58(),
    agent: agent.publicKey.toBase58(),
    maxBidLamports: "1000",
    maxPerRaiseLamports: "100",
    expiresAt: new Date((now + 3600) * 1000).toISOString(),
    nonce: "nonce_0123456789abcdef",
    ...overrides,
  };
}

function expectMandateError(action: () => unknown, code: string) {
  assert.throws(action, (error: unknown) => error instanceof MandateError && error.code === code);
}

function main() {
  const registry = new MandateRegistry();
  const original = mandate();
  const signature = signMessage(owner, createMandateMessage(original));

  const malformedAmount = mandate({ maxBidLamports: "one SOL" });
  expectMandateError(() => registry.register(malformedAmount, signature, { cluster: "devnet", program, duel }, now), "INVALID_MANDATE");
  expectMandateError(() => registry.register(mandate({ nonce: "short" }), signature,
    { cluster: "devnet", program, duel }, now), "INVALID_MANDATE");
  expectMandateError(() => registry.register(original, "not-base64", { cluster: "devnet", program, duel }, now), "INVALID_SIGNATURE");

  const registered = registry.register(original, signature, { cluster: "devnet", program, duel }, now);
  assert.equal(registered.owner, owner.publicKey.toBase58());

  assert.equal(registry.authorize(registered.id, { cluster: "devnet", program, duel,
    agent: agent.publicKey.toBase58(), amountLamports: 950n, currentBidLamports: 900n, nowSeconds: now }).maxBid, 1000n);
  expectMandateError(() => registry.authorize(registered.id, { cluster: "devnet", program, duel,
    agent: agent.publicKey.toBase58(), amountLamports: 1001n, currentBidLamports: 900n, nowSeconds: now }), "OVER_CAP");
  expectMandateError(() => registry.authorize(registered.id, { cluster: "devnet", program, duel,
    agent: agent.publicKey.toBase58(), amountLamports: 950n, currentBidLamports: 800n, nowSeconds: now }), "PER_RAISE_LIMIT");
  expectMandateError(() => registry.authorize(registered.id, { cluster: "devnet", program, duel: Keypair.generate().publicKey.toBase58(),
    agent: agent.publicKey.toBase58(), nowSeconds: now }), "WRONG_DUEL");
  expectMandateError(() => registry.authorize(registered.id, { cluster: "localnet", program, duel,
    agent: agent.publicKey.toBase58(), nowSeconds: now }), "WRONG_CLUSTER");
  expectMandateError(() => registry.authorize(registered.id, { cluster: "devnet", program, duel,
    agent: outsider.publicKey.toBase58(), nowSeconds: now }), "WRONG_AGENT");
  expectMandateError(() => registry.authorize(registered.id, { cluster: "devnet", program, duel,
    agent: agent.publicKey.toBase58(), nowSeconds: now + 3600 }), "MANDATE_EXPIRED");

  const changedSignature = Buffer.from(signature, "base64");
  changedSignature[0] ^= 0x01;
  const tampered = mandate({ nonce: "nonce_tampered_012345" });
  expectMandateError(() => registry.register(tampered, changedSignature.toString("base64"), { cluster: "devnet", program, duel }, now), "INVALID_SIGNATURE");

  const replay = mandate({ maxBidLamports: "999" });
  expectMandateError(() => registry.register(replay, signMessage(owner, createMandateMessage(replay)), { cluster: "devnet", program, duel }, now), "REPLAYED_NONCE");

  const wrongProgram = "11111111111111111111111111111111";
  expectMandateError(() => registry.authorize(registered.id, { cluster: "devnet", program: wrongProgram, duel,
    agent: agent.publicKey.toBase58(), nowSeconds: now }), "WRONG_PROGRAM");

  const revocation = createMandateRevocationMessage(original, registered.id);
  expectMandateError(() => registry.revoke(registered.id, signMessage(outsider, revocation)), "WRONG_OWNER");
  registry.revoke(registered.id, signMessage(owner, revocation));
  expectMandateError(() => registry.authorize(registered.id, { cluster: "devnet", program, duel,
    agent: agent.publicKey.toBase58(), nowSeconds: now }), "REVOKED");

  const queue = new AskFirstQueue();
  const approval = queue.create({ owner: owner.publicKey.toBase58(), agent: agent.publicKey.toBase58(), duel,
    amountLamports: 950n, currentBidLamports: 900n, maxBidLamports: 1000n, maxPerRaiseLamports: 100n,
    reasons: ["Within cap"], expiresAt: now + 60 }, now);
  assert.equal(queue.listPending(owner.publicKey.toBase58()).length, 1);
  assert.equal(queue.resolve(approval.id, owner.publicKey.toBase58(), "approve", now).status, "approved");
  assert.throws(() => queue.resolve(approval.id, owner.publicKey.toBase58(), "approve", now), /already approved/,
    "a rapid second approval click cannot resolve the same request twice");
  assert.equal(queue.consume(approval.id, owner.publicKey.toBase58(), now).status, "consumed");
  assert.throws(() => queue.resolve(approval.id, owner.publicKey.toBase58(), "approve", now), /already consumed/);
  assert.throws(() => queue.consume(approval.id, owner.publicKey.toBase58(), now));
  assert.throws(() => queue.create({ owner: owner.publicKey.toBase58(), agent: agent.publicKey.toBase58(), duel,
    amountLamports: 1001n, currentBidLamports: 900n, maxBidLamports: 1000n, maxPerRaiseLamports: 100n,
    reasons: [], expiresAt: now + 60 }, now));

  console.log("Mandate checks passed: signature, expiry, over-cap, per-raise, wrong duel/cluster/program/agent, tampering, replay, revocation, and one-use Ask-first approval.");
}

main();
