import assert from "node:assert/strict";
import {
  AccountInfo,
  Keypair,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { AwanClient, AwanSdkError, DuelView } from "../src/agent-sdk";
import { assertKeeperCluster, KeeperOptions, runKeeper } from "../src/keeper";

const key = () => Keypair.generate().publicKey.toBase58();
const seller = key(); const bidderA = key(); const bidderB = key(); const mint = key();
const payer = Keypair.generate();
const now = 1_800_000_000;
const activeRoom: DuelView = {
  address: key(), seller, nftMint: mint, minPrice: 1n, maxPrice: 10n,
  bidderA, bidderB, bidA: 4n, bidB: 5n, turn: bidderA, currentBid: 5n, nextBidMinimum: 6n,
  durationSeconds: 60n, createdAt: BigInt(now - 30), endsAt: BigInt(now + 30), status: "bidding", rawStatus: "open",
};

function makeRoom(overrides: Partial<DuelView> = {}): DuelView { return { ...activeRoom, address: key(), ...overrides }; }
function dummyTransaction() {
  return new Transaction().add(new TransactionInstruction({ programId: SystemProgram.programId, keys: [], data: Buffer.alloc(0) }));
}

function harness(rooms: DuelView[], config: { simulationErrors?: number; feeLamports?: number; missingRecipientAta?: boolean;
  closeAfterFirstRead?: boolean; closeOnSend?: boolean; confirmationErrorAfterSend?: boolean } = {}) {
  const simulations: Array<{ tx: unknown; accounts: string[] }> = [];
  let sends = 0;
  let reads = 0;
  let closed = false;
  const payerBalance = 100_000_000;
  const connection = {
    getBalance: async () => payerBalance,
    getSlot: async () => 500,
    getBlockTime: async () => now,
    getLatestBlockhash: async () => ({ blockhash: payer.publicKey.toBase58(), lastValidBlockHeight: 900 }),
    getFeeForMessage: async () => ({ context: { slot: 500 }, value: config.feeLamports ?? 5_000 }),
    getAccountInfo: async () => config.missingRecipientAta ? null : ({ lamports: 2_000_000 } as AccountInfo<Buffer>),
    getMinimumBalanceForRentExemption: async () => 2_039_280,
    simulateTransaction: async (tx: unknown, simulateConfig: any) => {
      const addresses = simulateConfig.accounts.addresses as string[];
      simulations.push({ tx, accounts: addresses });
      const failed = simulations.length <= (config.simulationErrors ?? 0);
      const accounts = addresses.map((address) => ({
        lamports: address === payer.publicKey.toBase58() ? payerBalance - (config.feeLamports ?? 5_000) : 10_000_000,
        owner: SystemProgram.programId,
        data: ["", "base64"],
        executable: false,
        rentEpoch: 0,
      }));
      return { context: { slot: 500 }, value: { err: failed ? { InstructionError: [0, "Custom"] } : null,
        logs: failed ? ["mock simulation failure"] : [], accounts } };
    },
    sendRawTransaction: async () => { sends += 1; if (config.closeOnSend) closed = true; return "mock-signature"; },
    confirmTransaction: async () => {
      if (config.confirmationErrorAfterSend) throw new Error("confirmation RPC timed out after submission");
      return { context: { slot: 500 }, value: { err: null } };
    },
  };
  const client = {
    listDuels: async () => closed ? [] : rooms,
    getDuel: async (address: string) => {
      reads += 1;
      if (config.closeOnSend && closed) throw new AwanSdkError("ROOM_NOT_FOUND", "No active auction room exists.");
      if (config.closeAfterFirstRead && reads > 1) throw new AwanSdkError("ROOM_NOT_FOUND", "No active auction room exists.");
      return rooms.find((room) => room.address === address)!;
    },
    buildSettle: () => dummyTransaction(),
    buildCancelExpired: () => dummyTransaction(),
  } as unknown as AwanClient;
  const records: any[] = [];
  const options = { cluster: "devnet", connection, client, payer, minBalanceLamports: 0,
    log: (record: any) => records.push(record) } as unknown as KeeperOptions;
  return { options, records, simulations, get sends() { return sends; } };
}

async function main() {
  const expiredTwo = makeRoom({ createdAt: BigInt(now - 120), endsAt: BigInt(now - 60), status: "ended" });
  const expiredOne = makeRoom({ bidderB: null, bidB: 0n, currentBid: 4n, createdAt: BigInt(now - 120),
    endsAt: null, status: "expired", rawStatus: "awaitingBidders" });
  const twoAndOne = harness([expiredTwo, expiredOne]);
  const firstRun = await runKeeper(twoAndOne.options);
  assert.deepEqual(firstRun.map(({ action }) => action), ["finalize", "cancel_expired"]);
  assert.ok(firstRun.every(({ result }) => result === "dry_run"));
  assert.equal(twoAndOne.simulations.length, 2);
  assert.equal(twoAndOne.sends, 0);

  const active = makeRoom();
  const settled = makeRoom({ status: "settled", rawStatus: "settled" });
  const skipped = harness([active, settled]);
  const skippedResults = await runKeeper(skipped.options);
  assert.deepEqual(skippedResults.map(({ result }) => result), ["not_expired", "already_settled"]);
  assert.equal(skipped.simulations.length, 0);

  const resilient = harness([expiredTwo, expiredOne], { simulationErrors: 1 });
  const resilientResults = await runKeeper(resilient.options);
  assert.equal(resilientResults[0].result, "simulation_failed");
  assert.equal(resilientResults[1].result, "dry_run");
  assert.equal(resilient.simulations.length, 2);

  const processed = harness([expiredTwo], { simulationErrors: 1, closeAfterFirstRead: true });
  const processedResults = await runKeeper(processed.options);
  assert.equal(processedResults[0].result, "already_processed");
  assert.equal(processed.sends, 0);

  const capped = harness([expiredTwo], { feeLamports: 100_000 });
  capped.options.send = true;
  capped.options.maxSpendLamports = 50_000;
  const cappedResults = await runKeeper(capped.options);
  assert.equal(cappedResults[0].result, "spend_cap_exceeded");
  assert.equal(capped.sends, 0);

  const rentCap = harness([expiredOne], { missingRecipientAta: true });
  rentCap.options.maxSpendLamports = 2_000_000;
  const rentResult = await runKeeper(rentCap.options);
  assert.equal(rentResult[0].result, "spend_cap_exceeded", "simulated rent plus fee is included in the caller spend cap");

  await assert.rejects(() => runKeeper({ ...harness([expiredTwo]).options, cluster: "mainnet" }), /devnet or localnet/);
  assert.throws(() => assertKeeperCluster("mainnet"), /devnet or localnet/);

  const sent = harness([expiredTwo]);
  sent.options.send = true;
  const sentResults = await runKeeper(sent.options);
  assert.equal(sentResults[0].result, "sent");
  assert.equal(sent.sends, 1);
  assert.match(sentResults[0].explorerUrl ?? "", /cluster=devnet/);

  const duplicateAfterTimeout = harness([expiredTwo], { closeOnSend: true, confirmationErrorAfterSend: true });
  duplicateAfterTimeout.options.send = true;
  const timeoutResults = await runKeeper(duplicateAfterTimeout.options);
  assert.equal(timeoutResults[0].result, "send_error", "confirmation timeout is reported without blind resend");
  const retryResults = await runKeeper(duplicateAfterTimeout.options);
  assert.equal(retryResults.length, 0, "the next run sees a closed room and skips it");
  assert.equal(duplicateAfterTimeout.sends, 1, "a completed transaction is never submitted twice");

  const limited = harness([expiredTwo, expiredOne]);
  limited.options.maxTransactions = 1;
  const limitedResults = await runKeeper(limited.options);
  assert.deepEqual(limitedResults.map(({ result }) => result), ["dry_run", "run_limit"]);

  console.log("Keeper tests passed: expired two-bidder finalize, expired one-bidder cancel, active and settled skip, simulation failure isolation, spend/rent caps, wrong-cluster refusal, and explicit send path.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
