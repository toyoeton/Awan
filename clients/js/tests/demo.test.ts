import assert from "node:assert/strict";
import { Connection, Keypair, SystemProgram, Transaction } from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { buildDemoNftMintTransaction } from "../src/demo-mint";
import { assertDemoCluster, assertDemoEndpoint, chooseOpponentAction, isDemoMintEligible, resetAction, retainActiveDemoRooms } from "../src/demo";
import { DuelView } from "../src/agent-sdk";
import { parseSendFlag, simulateAndMaybeSend } from "../../../scripts/demo-runtime";

const key = () => Keypair.generate().publicKey.toBase58();
const seller = key(); const bot = key(); const bidderA = bot; const bidderB = key(); const mint = key();
const biddingRoom: DuelView = {
  address: key(), seller, nftMint: mint, minPrice: 100n, maxPrice: 1_000n,
  bidderA, bidderB, bidA: 300n, bidB: 200n, turn: bot, currentBid: 300n, nextBidMinimum: 301n,
  durationSeconds: 60n, createdAt: 1n, endsAt: 100n, status: "bidding", rawStatus: "open",
};

function testMintRules() {
  assert.equal(isDemoMintEligible({ decimals: 0, supply: 1n, mintAuthority: null, freezeAuthority: null }), true);
  assert.equal(isDemoMintEligible({ decimals: 1, supply: 1n, mintAuthority: null, freezeAuthority: null }), false);
  assert.equal(isDemoMintEligible({ decimals: 0, supply: 2n, mintAuthority: null, freezeAuthority: null }), false);
  assert.equal(isDemoMintEligible({ decimals: 0, supply: 1n, mintAuthority: key(), freezeAuthority: null }), false);
  assert.equal(isDemoMintEligible({ decimals: 0, supply: 1n, mintAuthority: null, freezeAuthority: key() }), false);
}

function testMintTransaction() {
  const payer = Keypair.generate();
  const owner = Keypair.generate().publicKey;
  const mint = Keypair.generate().publicKey;
  const { transaction, tokenAccount } = buildDemoNftMintTransaction({ payer: payer.publicKey, owner, mint, mintRentLamports: 1_461_600 });
  assert.equal(transaction.instructions.length, 5);
  assert.equal(tokenAccount.toBase58(), getAssociatedTokenAddressSync(mint, owner).toBase58());
  assert.equal(transaction.instructions[0].programId.toBase58(), SystemProgram.programId.toBase58());

  const initialize = transaction.instructions[1];
  assert.equal(initialize.programId.toBase58(), TOKEN_PROGRAM_ID.toBase58());
  assert.equal(initialize.data[0], 0, "uses InitializeMint");
  assert.equal(initialize.data[1], 0, "mint has zero decimals");
  assert.deepEqual(initialize.data.subarray(2, 34), payer.publicKey.toBuffer(), "payer is initial mint authority");
  assert.equal(initialize.data[34], 0, "freeze authority option is None");

  const createAta = transaction.instructions[2];
  assert.equal(createAta.programId.toBase58(), ASSOCIATED_TOKEN_PROGRAM_ID.toBase58());
  const mintTo = transaction.instructions[3];
  assert.equal(mintTo.data[0], 7, "uses MintTo");
  assert.equal(Buffer.from(mintTo.data).readBigUInt64LE(1), 1n, "mints exactly one token");
  const revokeMintAuthority = transaction.instructions[4];
  assert.equal(revokeMintAuthority.data[0], 6, "uses SetAuthority");
  assert.equal(revokeMintAuthority.data[1], 0, "revokes MintTokens authority");
  assert.equal(revokeMintAuthority.data[2], 0, "sets new mint authority to None");
  assert.equal(revokeMintAuthority.keys[0].pubkey.toBase58(), mint.toBase58());
}

function testClusterGuards() {
  assertDemoCluster("devnet");
  assertDemoCluster("localnet");
  assert.throws(() => assertDemoCluster("mainnet"), /devnet or localnet/);
  assertDemoEndpoint("devnet", "https://api.devnet.solana.com");
  assertDemoEndpoint("localnet", "http://127.0.0.1:8899");
  assert.throws(() => assertDemoEndpoint("localnet", "https://api.devnet.solana.com"), /does not match/);
  assert.throws(() => assertDemoEndpoint("devnet", "http://localhost:8899"), /does not match/);
  assert.throws(() => assertDemoEndpoint("devnet", "https://api.mainnet-beta.solana.com"), /does not match/);
  assert.throws(() => assertDemoEndpoint("devnet", "https://devnet.example"), /does not match/);
  assert.throws(() => assertDemoEndpoint("devnet", "https://rpc.example.com"), /does not match/);
  assert.throws(() => assertDemoEndpoint("devnet", "ftp://api.devnet.solana.com"), /HTTP or HTTPS/);
}

function testOpponentStrategy() {
  const waiting = { ...biddingRoom, status: "waiting_for_second_bidder" as const, rawStatus: "awaitingBidders" as const,
    bidderA: null, bidderB: null, turn: null };
  assert.deepEqual(chooseOpponentAction({ room: waiting, opponent: bot, increment: 100n, concedeAt: 700n }), { action: "join", amount: 100n });
  assert.equal(chooseOpponentAction({ room: waiting, opponent: seller, increment: 100n, concedeAt: 700n }).action, "stop");
  assert.equal(chooseOpponentAction({ room: biddingRoom, opponent: key(), increment: 100n, concedeAt: 700n }).action, "stop");
  assert.deepEqual(chooseOpponentAction({ room: { ...biddingRoom, turn: bidderB }, opponent: bot, increment: 100n, concedeAt: 700n }),
    { action: "wait", reason: "Waiting for the opponent's turn." });
  assert.deepEqual(chooseOpponentAction({ room: biddingRoom, opponent: bot, increment: 100n, concedeAt: 700n }), { action: "raise", amount: 400n });
  assert.deepEqual(chooseOpponentAction({ room: biddingRoom, opponent: bot, increment: 500n, concedeAt: 700n }), { action: "concede" });
  assert.deepEqual(chooseOpponentAction({ room: { ...biddingRoom, currentBid: 700n }, opponent: bot, increment: 1n, concedeAt: 700n }), { action: "concede" });
  assert.throws(() => chooseOpponentAction({ room: biddingRoom, opponent: bot, increment: 0n, concedeAt: 700n }), /must be positive/);
}

function testResetSelection() {
  assert.equal(resetAction({ ...biddingRoom, status: "ended" }), "finalize");
  assert.equal(resetAction({ ...biddingRoom, status: "expired", rawStatus: "awaitingBidders" }), "cancel_expired");
  assert.equal(resetAction(biddingRoom), "skip");
  assert.equal(resetAction({ ...biddingRoom, status: "settled", rawStatus: "settled" }), "skip");
  assert.deepEqual(retainActiveDemoRooms([{ duel: "active" }, { duel: "closed" }], ["active"]), [{ duel: "active" }]);
}

function testCommandFlags() {
  assert.deepEqual(parseSendFlag([]), { send: false, positional: [] });
  assert.deepEqual(parseSendFlag(["2", seller, "--send"]), { send: true, positional: ["2", seller] });
  assert.throws(() => parseSendFlag(["--mainnet"]), /Unknown option/);
}

async function testSimulationGate() {
  const signer = Keypair.generate();
  let sends = 0;
  let simulationError: unknown = null;
  const connection = {
    getLatestBlockhash: async () => ({ blockhash: signer.publicKey.toBase58(), lastValidBlockHeight: 99 }),
    simulateTransaction: async () => ({ value: { err: simulationError, logs: [] } }),
    sendTransaction: async () => { sends += 1; return "mock-signature"; },
    confirmTransaction: async () => ({ context: { slot: 1 }, value: { err: null } }),
  } as unknown as Connection;
  const transaction = () => new Transaction().add(SystemProgram.transfer({
    fromPubkey: signer.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1,
  }));
  const dry = await simulateAndMaybeSend(connection, transaction(), [signer], false);
  assert.equal(dry.signature, undefined);
  assert.equal(sends, 0, "dry-run never sends");
  const sent = await simulateAndMaybeSend(connection, transaction(), [signer], true);
  assert.equal(sent.signature, "mock-signature");
  assert.equal(sends, 1, "--send path submits only after successful simulation");
  simulationError = { InstructionError: [0, "Custom"] };
  await assert.rejects(() => simulateAndMaybeSend(connection, transaction(), [signer], true), /simulation failed/);
  assert.equal(sends, 1, "simulation errors never send");
}

async function main() {
  testMintRules();
  testMintTransaction();
  testClusterGuards();
  testOpponentStrategy();
  testResetSelection();
  testCommandFlags();
  await testSimulationGate();
  console.log("Demo tests passed: cluster guards, mint rules, opponent strategy, reset selection/pruning, CLI flags, and simulation-before-send.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
