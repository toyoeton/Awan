import assert from "node:assert/strict";
import { Keypair, Transaction } from "@solana/web3.js";
import { AwanClient, AwanSdkError, AWAN_PROGRAM_ID, DuelView, proposeBid } from "../src/agent-sdk";
import { AWAN_TOOL_DEFINITIONS, callAwanTool } from "../src/agent-tools";

const key = () => Keypair.generate().publicKey.toBase58();
const seller = key(); const mint = key(); const duel = key();
const bidderA = key(); const bidderB = key(); const agent = bidderA;
const baseRoom: DuelView = {
  address: duel, seller, nftMint: mint, minPrice: 10n, maxPrice: 100n,
  bidderA, bidderB, bidA: 20n, bidB: 15n, turn: agent, currentBid: 20n,
  nextBidMinimum: 21n, durationSeconds: 120n, createdAt: 1n, endsAt: 9999999999n,
  status: "bidding", rawStatus: "open",
};
const client = new AwanClient({} as never);

function assertUnsigned(tx: Transaction) {
  assert.equal(tx.instructions.length, 1);
  assert.equal(tx.signatures.length, 0);
  assert.equal(tx.feePayer, undefined);
  assert.equal(tx.instructions[0].programId.toBase58(), "8vZNXTex9JmPAADsTXVwwfTfVXUjbLBaTtassLD8dqvN");
}

async function main() {
  assertUnsigned(client.buildCreateListing({ seller, nftMint: mint, minPrice: 10n, maxPrice: 100n, durationSeconds: 60n }));
  assertUnsigned(client.buildCreateListing({ seller, nftMint: mint, minPrice: 10n, maxPrice: 10n, durationSeconds: 60n }));
  assertUnsigned(client.buildJoinDuel({ bidder: bidderA, duel, openingBid: 10n }));
  assertUnsigned(client.buildRaise({ bidder: bidderA, duel, newBid: 21n }));
  assertUnsigned(client.buildConcede({ conceder: bidderA, room: baseRoom }));
  assertUnsigned(client.buildSettle({ caller: seller, room: { ...baseRoom, status: "ended" } }));
  assertUnsigned(client.buildCancelExpired({ caller: seller, room: { ...baseRoom, bidderA: null, bidderB: null,
    status: "expired", rawStatus: "awaitingBidders" } }));

  const proposal = proposeBid(baseRoom, { id: "m", agent, duel, cluster: "devnet", maxBid: 25n,
    perRaiseLimit: 10n, expiresAt: 9_999_999_999, revoked: false }, 2n);
  assert.equal(proposal.amount, 22n);
  const capped = proposeBid(baseRoom, { id: "m", agent, duel, cluster: "devnet", maxBid: 21n,
    perRaiseLimit: 10n, expiresAt: 9_999_999_999, revoked: false }, 2n);
  assert.equal(capped.action, "hold");
  assert.equal(AWAN_TOOL_DEFINITIONS.length, 8);

  const mockClient = {
    programId: AWAN_PROGRAM_ID,
    getDuel: async () => baseRoom,
    buildRaise: () => new Transaction(),
  } as unknown as AwanClient;
  const toolResult = await callAwanTool({ client: mockClient, cluster: "devnet",
    authorizeMandate: async () => ({ id: "m", agent, duel, cluster: "devnet", maxBid: 21n,
      perRaiseLimit: 10n, expiresAt: 9_999_999_999, revoked: false }), execute: async () => "should-not-run" },
  "awan_place_bid", { duelAddress: duel, bidder: agent, amountLamports: "22", mandateId: "m" });
  assert.equal(toolResult.ok, false);
  if (!toolResult.ok) assert.equal(toolResult.error.code, "INVALID_INPUT");

  const noExecution = await callAwanTool({ client: mockClient, cluster: "devnet",
    authorizeMandate: async () => ({ id: "m", agent, duel, cluster: "devnet", maxBid: 50n,
      perRaiseLimit: 10n, expiresAt: 9_999_999_999, revoked: false }) },
  "awan_place_bid", { duelAddress: duel, bidder: agent, amountLamports: "21", mandateId: "m" });
  assert.equal(noExecution.ok, false);
  if (!noExecution.ok) assert.equal(noExecution.error.code, "EXECUTION_DISABLED");

  assert.throws(() => client.buildRaise({ bidder: "invalid", duel, newBid: 1n }), (error: unknown) => error instanceof AwanSdkError && error.code === "INVALID_INPUT");
  assert.throws(() => client.buildCreateListing({ seller, nftMint: mint, minPrice: 0n, maxPrice: 10n, durationSeconds: 60n }),
    (error: unknown) => error instanceof AwanSdkError && error.code === "INVALID_INPUT");
  assert.throws(() => client.buildCreateListing({ seller, nftMint: mint, minPrice: 11n, maxPrice: 10n, durationSeconds: 60n }),
    (error: unknown) => error instanceof AwanSdkError && error.code === "INVALID_INPUT");
  const lowFundsClient = new AwanClient({ sendTransaction: async () => { throw new Error("insufficient funds for fee and rent"); } } as never);
  await assert.rejects(() => lowFundsClient.execute(new Transaction(), Keypair.generate()),
    (error: unknown) => error instanceof AwanSdkError && error.code === "RPC_ERROR" && /insufficient funds/.test(String(error.details)),
    "agent wallet funding errors return a structured failure and are not silently retried");
  console.log("SDK unit checks passed: six unsigned builders, proposal cap, tool cap, schema count, and invalid input.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
