import {
  Connection,
  Keypair,
  PublicKey,
  SimulatedTransactionResponse,
  Transaction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import { AccountLayout } from "@solana/spl-token";
import { AwanClient, AwanSdkError, AuctionRoomStatus, DuelView } from "./agent-sdk";

export type KeeperCluster = "devnet" | "localnet";
export type KeeperAction = "finalize" | "cancel_expired";
export type KeeperOutcome = {
  duel: string;
  action: KeeperAction | "skip";
  result: string;
  reason?: string;
  simulation?: { ok: boolean; error?: unknown; logs?: string[] | null; callerSpendLamports?: number };
  signature?: string;
  explorerUrl?: string;
  balancesBeforeSol?: Record<string, string | null>;
  balancesAfterSol?: Record<string, string | null>;
};

export type KeeperOptions = {
  cluster: string;
  connection: Connection;
  client: AwanClient;
  payer: Keypair;
  send?: boolean;
  maxTransactions?: number;
  delayMs?: number;
  minBalanceLamports?: number;
  maxSpendLamports?: number;
  duelAddresses?: string[];
  log?: (record: KeeperOutcome) => void;
};

export function assertKeeperCluster(cluster: string): asserts cluster is KeeperCluster {
  if (cluster !== "devnet" && cluster !== "localnet") {
    throw new Error("Keeper refuses to run unless AWAN_CLUSTER is devnet or localnet.");
  }
}

function roomAction(room: DuelView, clusterNow: number): KeeperAction | null {
  if (room.rawStatus === "settled" || room.status === "settled") return null;
  if (room.rawStatus === "awaitingBidders") {
    return clusterNow >= Number(room.createdAt + room.durationSeconds) ? "cancel_expired" : null;
  }
  if (room.rawStatus === "open" && room.endsAt !== null && clusterNow >= Number(room.endsAt)) return "finalize";
  return null;
}

function actionFor(client: AwanClient, action: KeeperAction, caller: string, room: DuelView): Transaction {
  // Builder status uses a display-time snapshot; the keeper already checked expiry against RPC block time.
  const clusterExpiredRoom = { ...room, status: action === "finalize" ? "ended" as const : "expired" as const };
  return action === "finalize"
    ? client.buildSettle({ caller, room: clusterExpiredRoom })
    : client.buildCancelExpired({ caller, room: clusterExpiredRoom });
}

function watchedWallets(room: DuelView, payer: PublicKey): PublicKey[] {
  const addresses = [room.seller, room.bidderA, room.bidderB, payer.toBase58()].filter((value): value is string => Boolean(value));
  return [...new Map(addresses.map((value) => [new PublicKey(value).toBase58(), new PublicKey(value)])).values()];
}

function isNotFoundOrProcessed(error: unknown): boolean {
  const value = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return /ROOM_NOT_FOUND|account not found|already processed|alreadyprocessed|duelsettled|already finalized|already cancelled/i.test(value);
}

function accountBalance(account: { lamports: number } | null | undefined): number | null {
  return account?.lamports ?? null;
}

function solBalances(balances: Record<string, number | null>): Record<string, string | null> {
  return Object.fromEntries(Object.entries(balances).map(([address, lamports]) => [
    address, lamports === null ? null : (lamports / 1_000_000_000).toFixed(9),
  ]));
}

function infoBalances(accounts: SimulatedTransactionResponse["accounts"], addresses: PublicKey[]): Record<string, number | null> {
  const result: Record<string, number | null> = {};
  addresses.forEach((address, index) => { result[address.toBase58()] = accountBalance(accounts?.[index]); });
  return result;
}

async function clusterNow(connection: Connection): Promise<number> {
  const slot = await connection.getSlot("confirmed");
  const blockTime = await connection.getBlockTime(slot);
  if (blockTime === null) throw new Error("RPC returned no cluster block time; keeper will not infer expiry from the local clock.");
  return blockTime;
}

async function roomWasAlreadyProcessed(client: AwanClient, duel: string): Promise<boolean> {
  try {
    const room = await client.getDuel(duel);
    return room.rawStatus === "settled" || room.status === "settled";
  } catch (error) {
    return error instanceof AwanSdkError && error.code === "ROOM_NOT_FOUND";
  }
}

async function prepareAndSimulate(
  options: KeeperOptions,
  action: KeeperAction,
  room: DuelView,
): Promise<{ transaction: VersionedTransaction; blockhash: { blockhash: string; lastValidBlockHeight: number }; response: SimulatedTransactionResponse; before: Record<string, number | null>; after: Record<string, number | null>; spend: number }> {
  const { connection, payer, client } = options;
  const addresses = watchedWallets(room, payer.publicKey);
  const beforeEntries = await Promise.all(addresses.map(async (address) => [address.toBase58(), await connection.getBalance(address, "confirmed")] as const));
  const before = Object.fromEntries(beforeEntries) as Record<string, number | null>;
  const blockhash = await connection.getLatestBlockhash("confirmed");
  const legacy = actionFor(client, action, payer.publicKey.toBase58(), room);
  const message = new TransactionMessage({
    payerKey: payer.publicKey,
    recentBlockhash: blockhash.blockhash,
    instructions: legacy.instructions,
  }).compileToV0Message();
  const transaction = new VersionedTransaction(message);
  transaction.sign([payer]);
  const fee = await connection.getFeeForMessage(message, "confirmed");
  if (fee.value === null) throw new Error("RPC could not estimate the transaction fee; keeper will not continue.");
  // Reserve worst-case rent even when the ATA exists now; it could be closed before inclusion.
  // The program has exactly one caller-paid init_if_needed ATA in either action.
  const creationRent = await connection.getMinimumBalanceForRentExemption(AccountLayout.span, "confirmed");
  const spend = fee.value + creationRent;
  const simulated = await connection.simulateTransaction(transaction, {
    commitment: "confirmed",
    sigVerify: true,
    replaceRecentBlockhash: false,
    accounts: { encoding: "base64", addresses: addresses.map((address) => address.toBase58()) },
  });
  const after = infoBalances(simulated.value.accounts, addresses);
  return { transaction, blockhash, response: simulated.value, before, after, spend };
}

function emit(options: KeeperOptions, record: KeeperOutcome): void {
  (options.log ?? ((value) => process.stdout.write(`${JSON.stringify(value)}\n`)))(record);
}

export async function runKeeper(options: KeeperOptions): Promise<KeeperOutcome[]> {
  assertKeeperCluster(options.cluster);
  const maxTransactions = options.maxTransactions ?? 5;
  const delayMs = options.delayMs ?? 1_000;
  const minBalance = options.minBalanceLamports ?? 50_000_000;
  const maxSpend = options.maxSpendLamports ?? 5_000_000;
  if (!Number.isInteger(maxTransactions) || maxTransactions < 1) throw new Error("maxTransactions must be a positive integer.");
  if (!Number.isInteger(delayMs) || delayMs < 0) throw new Error("delayMs must be a nonnegative integer.");
  if (!Number.isSafeInteger(minBalance) || minBalance < 0 || !Number.isSafeInteger(maxSpend) || maxSpend < 0) {
    throw new Error("Keeper balance and spend limits must be nonnegative safe lamport amounts.");
  }

  const payerBalance = await options.connection.getBalance(options.payer.publicKey, "confirmed");
  if (payerBalance < minBalance) throw new Error(`Keeper balance ${payerBalance} lamports is below the configured minimum ${minBalance}.`);
  const listedRooms = await options.client.listDuels();
  const allowlist = options.duelAddresses ? new Set(options.duelAddresses) : null;
  const rooms = allowlist ? listedRooms.filter((room) => allowlist.has(room.address)) : listedRooms;
  const outcomes: KeeperOutcome[] = [];
  let actionCount = 0;

  for (const listed of rooms) {
    let room: DuelView;
    try { room = await options.client.getDuel(listed.address); }
    catch (error) {
      if (error instanceof AwanSdkError && error.code === "RPC_ERROR") throw error;
      const outcome: KeeperOutcome = { duel: listed.address, action: "skip",
        result: isNotFoundOrProcessed(error) ? "already_processed" : "read_error",
        reason: error instanceof Error ? error.message : String(error) };
      outcomes.push(outcome); emit(options, outcome);
      continue;
    }

    const now = await clusterNow(options.connection);
    const action = roomAction(room, now);
    if (!action) {
      const status: AuctionRoomStatus = room.status;
      const outcome: KeeperOutcome = { duel: room.address, action: "skip",
        result: room.rawStatus === "settled" ? "already_settled" : "not_expired",
        reason: `Room status: ${status}; expiry uses cluster block time ${now}.` };
      outcomes.push(outcome); emit(options, outcome); continue;
    }
    if (actionCount >= maxTransactions) {
      const outcome: KeeperOutcome = { duel: room.address, action: "skip", result: "run_limit", reason: `Configured maximum is ${maxTransactions} actions per run.` };
      outcomes.push(outcome); emit(options, outcome); continue;
    }
    actionCount += 1;

    let prepared: Awaited<ReturnType<typeof prepareAndSimulate>>;
    try { prepared = await prepareAndSimulate(options, action, room); }
    catch (error) {
      const outcome: KeeperOutcome = { duel: room.address, action, result: isNotFoundOrProcessed(error) ? "already_processed" : "simulation_error",
        reason: error instanceof Error ? error.message : String(error) };
      outcomes.push(outcome); emit(options, outcome); continue;
    }
    if (prepared.response.err !== null) {
      if (await roomWasAlreadyProcessed(options.client, room.address)) {
        const outcome: KeeperOutcome = { duel: room.address, action, result: "already_processed",
          reason: "Room closed or settled after it was listed; no transaction was sent.",
          simulation: { ok: false, error: prepared.response.err, logs: prepared.response.logs },
          balancesBeforeSol: solBalances(prepared.before), balancesAfterSol: solBalances(prepared.after) };
        outcomes.push(outcome); emit(options, outcome); continue;
      }
      const outcome: KeeperOutcome = { duel: room.address, action, result: "simulation_failed",
        simulation: { ok: false, error: prepared.response.err, logs: prepared.response.logs },
        balancesBeforeSol: solBalances(prepared.before), balancesAfterSol: solBalances(prepared.after) };
      outcomes.push(outcome); emit(options, outcome); continue;
    }
    if (prepared.spend > maxSpend) {
      const outcome: KeeperOutcome = { duel: room.address, action, result: "spend_cap_exceeded",
        reason: `Simulated keeper spend ${prepared.spend} lamports exceeds cap ${maxSpend}.`,
        simulation: { ok: true, callerSpendLamports: prepared.spend, logs: prepared.response.logs },
        balancesBeforeSol: solBalances(prepared.before), balancesAfterSol: solBalances(prepared.after) };
      outcomes.push(outcome); emit(options, outcome); continue;
    }
    if (!options.send) {
      const outcome: KeeperOutcome = { duel: room.address, action, result: "dry_run",
        simulation: { ok: true, callerSpendLamports: prepared.spend, logs: prepared.response.logs },
        balancesBeforeSol: solBalances(prepared.before), balancesAfterSol: solBalances(prepared.after) };
      outcomes.push(outcome); emit(options, outcome); continue;
    }

    // Refresh the room and cluster clock after simulation; simulate the rebuilt transaction immediately before sending.
    try {
      room = await options.client.getDuel(listed.address);
      const sendTime = await clusterNow(options.connection);
      if (roomAction(room, sendTime) !== action) {
        const outcome: KeeperOutcome = { duel: room.address, action: "skip", result: "state_changed", reason: "Room is no longer eligible after the pre-send reread." };
        outcomes.push(outcome); emit(options, outcome); continue;
      }
      prepared = await prepareAndSimulate(options, action, room);
      if (prepared.response.err !== null || prepared.spend > maxSpend) {
        if (prepared.response.err !== null && await roomWasAlreadyProcessed(options.client, room.address)) {
          const outcome: KeeperOutcome = { duel: room.address, action, result: "already_processed",
            reason: "Room closed or settled after the pre-send check; no transaction was sent.",
            simulation: { ok: false, error: prepared.response.err, logs: prepared.response.logs },
            balancesBeforeSol: solBalances(prepared.before), balancesAfterSol: solBalances(prepared.after) };
          outcomes.push(outcome); emit(options, outcome); continue;
        }
        const outcome: KeeperOutcome = { duel: room.address, action, result: prepared.response.err !== null ? "simulation_failed" : "spend_cap_exceeded",
          reason: prepared.response.err === null ? `Simulated keeper spend ${prepared.spend} lamports exceeds cap ${maxSpend}.` : undefined,
          simulation: { ok: prepared.response.err === null, error: prepared.response.err ?? undefined,
            callerSpendLamports: prepared.spend, logs: prepared.response.logs },
          balancesBeforeSol: solBalances(prepared.before), balancesAfterSol: solBalances(prepared.after) };
        outcomes.push(outcome); emit(options, outcome); continue;
      }
      const signature = await options.connection.sendRawTransaction(prepared.transaction.serialize(), { maxRetries: 0, skipPreflight: false });
      const confirmed = await options.connection.confirmTransaction({ signature, ...prepared.blockhash }, "confirmed");
      if (confirmed.value.err) throw new Error(`Transaction ${signature} failed: ${JSON.stringify(confirmed.value.err)}`);
      const afterEntries = await Promise.all(Object.keys(prepared.before).map(async (address) => [address,
        await options.connection.getBalance(new PublicKey(address), "confirmed")] as const));
      const after = Object.fromEntries(afterEntries) as Record<string, number | null>;
      const explorerUrl = options.cluster === "devnet"
        ? `https://explorer.solana.com/tx/${signature}?cluster=devnet`
        : undefined;
      const outcome: KeeperOutcome = { duel: room.address, action, result: "sent", signature, explorerUrl,
        simulation: { ok: true, callerSpendLamports: prepared.spend, logs: prepared.response.logs },
        balancesBeforeSol: solBalances(prepared.before), balancesAfterSol: solBalances(after) };
      outcomes.push(outcome); emit(options, outcome);
      if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    } catch (error) {
      const outcome: KeeperOutcome = { duel: listed.address, action,
        result: isNotFoundOrProcessed(error) ? "already_processed" : "send_error",
        reason: error instanceof Error ? error.message : String(error) };
      outcomes.push(outcome); emit(options, outcome);
    }
  }
  return outcomes;
}
