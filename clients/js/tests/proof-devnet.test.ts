import assert from "node:assert/strict";
import { Connection, Keypair, SystemProgram, Transaction } from "@solana/web3.js";
import {
  assertDevnetGenesis,
  assertProofAccounting,
  createProofPlan,
  feeForTransaction,
  formatFundingCommands,
  formatPlan,
  validateRpcEndpoint,
} from "../../../scripts/proof-devnet";

async function testMockedConnectionGuards() {
  const devnet = { getGenesisHash: async () => "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG" };
  await assertDevnetGenesis(devnet);
  const mainnet = { getGenesisHash: async () => "mainnet-genesis-hash" };
  await assert.rejects(() => assertDevnetGenesis(mainnet), /Wrong cluster.*Aborting/);
}

async function testFeeEstimateSetsExplicitPayer() {
  const payer = Keypair.generate();
  const destination = Keypair.generate().publicKey;
  let feeMessageSeen = false;
  const connection = {
    getLatestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 1 }),
    getFeeForMessage: async (message: { accountKeys?: unknown[] }) => {
      feeMessageSeen = true;
      assert.ok(message);
      return { context: { slot: 1 }, value: 5_000 };
    },
  } as unknown as Connection;
  const transaction = new Transaction().add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: destination, lamports: 1 }));
  const fee = await feeForTransaction(connection, transaction, payer.publicKey);
  assert.equal(transaction.feePayer?.toBase58(), payer.publicKey.toBase58());
  assert.equal(fee, 5_000n);
  assert.equal(feeMessageSeen, true);
}

function testPlanAndFundingOutput() {
  const plan = createProofPlan({ seller: "SELLER", bidderA: "BIDDER_A", bidderB: "BIDDER_B", minter: "MINTER" });
  const output = formatPlan(plan);
  assert.match(output, /program 8vZNXTex9JmPAADsTXVwwfTfVXUjbLBaTtassLD8dqvN/);
  assert.match(output, /create_duel/);
  assert.match(output, /concedes exactly once/);
  assert.match(output, /min bid 0\.1 SOL, max 1 SOL/);
  assert.match(output, /prepare_bidder_atas/i);
  const funding = formatFundingCommands([{ role: "bidderA", address: "BIDDER_A", lamports: 1_234_567_890n }]);
  assert.match(funding, /solana transfer BIDDER_A 1\.23456789 --url devnet/);
  assert.match(funding, /sends nothing/);
}

function testAccountingMathAndMismatchFailure() {
  const accounting = {
    sellerDelta: 99_995_000n,
    concederDelta: -10_000n,
    winnerDelta: -100_005_000n,
    sellerFees: 5_000n,
    concederFees: 10_000n,
    winnerFees: 5_000n,
    totalFees: 20_000n,
    sellerConcedeReceipt: 107_000_000n,
    winningBid: 100_000_000n,
    rentRefunds: 7_000_000n,
  };
  assert.doesNotThrow(() => assertProofAccounting(accounting));
  assert.throws(() => assertProofAccounting({ ...accounting, concederDelta: -10_001n }), /PROOF ASSERTION FAILED.*conceder's net balance/);
  assert.throws(() => assertProofAccounting({ ...accounting, sellerConcedeReceipt: 106_999_999n }), /seller concede receipt/);
}

function testAllowlist() {
  assert.equal(validateRpcEndpoint("https://api.devnet.solana.com"), "api.devnet.solana.com");
  assert.equal(validateRpcEndpoint("https://devnet.helius-rpc.com/", "devnet.helius-rpc.com"), "devnet.helius-rpc.com");
  assert.throws(() => validateRpcEndpoint("https://devnet.helius-rpc.com/"), /explicitly allow/);
  assert.throws(() => validateRpcEndpoint("https://rpc.example.net/", "rpc.example.net"), /not allowed/);
  assert.throws(() => validateRpcEndpoint("http://api.devnet.solana.com"), /HTTPS/);
  assert.throws(() => validateRpcEndpoint("https://user:password@api.devnet.solana.com"), /username/);
}

async function main() {
  await testMockedConnectionGuards();
  await testFeeEstimateSetsExplicitPayer();
  testPlanAndFundingOutput();
  testAccountingMathAndMismatchFailure();
  testAllowlist();
  console.log("Proof tooling tests passed: fee-payer estimate, mocked cluster check, plan/funding output, BigInt accounting, mismatch failure, and RPC allowlist.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
