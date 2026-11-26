import { PublicKey } from "@solana/web3.js";
import { AwanClient } from "../clients/js/src/agent-sdk";
import { chooseOpponentAction } from "../clients/js/src/demo";
import { createDemoRuntime, parseSendFlag, printMode, simulateAndMaybeSend } from "./demo-runtime";

const LAMPORTS_PER_SOL = 1_000_000_000n;
function lamportsEnv(name: string, fallback: bigint): bigint {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  if (!/^[1-9][0-9]*$/.test(raw)) throw new Error(`${name} must be a positive integer number of lamports.`);
  return BigInt(raw);
}
function positiveNumberEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  if (!/^[1-9][0-9]*$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw new Error(`${name} must be a positive integer.`);
  return Number(raw);
}

async function main() {
  const { send, positional } = parseSendFlag(process.argv.slice(2));
  if (positional.length !== 1) throw new Error("Usage: npm run demo:opponent -- <auction-room-address> [--send]");
  let duel: PublicKey;
  try { duel = new PublicKey(positional[0]); }
  catch { throw new Error("Auction room address must be a valid Solana address."); }
  const runtime = createDemoRuntime("AWAN_OPPONENT_KEYPAIR", ".keys/opponent-wallet.json");
  const bot = runtime.payer.publicKey.toBase58();
  const increment = lamportsEnv("AWAN_DEMO_BOT_INCREMENT_LAMPORTS", LAMPORTS_PER_SOL / 10n);
  const client = new AwanClient(runtime.connection);
  const maxActions = positiveNumberEnv("AWAN_DEMO_BOT_MAX_ACTIONS", 20);
  const pollMs = positiveNumberEnv("AWAN_DEMO_BOT_POLL_MS", 3_000);
  let concedeAt: bigint | undefined = process.env.AWAN_DEMO_BOT_CONCEDE_AT_LAMPORTS
    ? lamportsEnv("AWAN_DEMO_BOT_CONCEDE_AT_LAMPORTS", 0n) : undefined;
  let actions = 0;
  printMode(runtime.cluster, send);

  for (;;) {
    const room = await client.getDuel(duel.toBase58());
    if (concedeAt === undefined) concedeAt = room.maxPrice < LAMPORTS_PER_SOL ? room.maxPrice : LAMPORTS_PER_SOL;
    const decision = chooseOpponentAction({ room, opponent: bot, increment, concedeAt });
    process.stdout.write(`${JSON.stringify({ event: "opponent_decision", duel: room.address, action: decision.action,
      amountLamports: "amount" in decision ? decision.amount.toString() : null,
      concedeAtLamports: concedeAt.toString(), reason: "fixed increment and fixed concede price" })}\n`);

    if (decision.action === "stop") return;
    if (decision.action === "wait") {
      if (!send) return;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, pollMs));
      continue;
    }
    if (actions >= maxActions) {
      process.stdout.write(`Stopped at the configured action limit (${maxActions}).\n`);
      return;
    }

    const transaction = decision.action === "join"
      ? client.buildJoinDuel({ bidder: bot, duel: room.address, openingBid: decision.amount })
      : decision.action === "raise"
        ? client.buildRaise({ bidder: bot, duel: room.address, newBid: decision.amount })
        : client.buildConcede({ conceder: bot, room });
    const result = await simulateAndMaybeSend(runtime.connection, transaction, [runtime.payer], send);
    actions += 1;
    process.stdout.write(`${JSON.stringify({ event: send ? "opponent_transaction_sent" : "opponent_transaction_preview",
      duel: room.address, action: decision.action, amountLamports: "amount" in decision ? decision.amount.toString() : null,
      simulation: "passed", signature: result.signature ?? null })}\n`);
    if (!send || decision.action === "concede") return;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, pollMs));
  }
}

main().catch((error) => { process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 1; });
