import { AwanClient } from "../clients/js/src/agent-sdk";
import { runKeeper } from "../clients/js/src/keeper";
import { createDemoRuntime, parseSendFlag, printMode, readDemoState, writeDemoState } from "./demo-runtime";

async function main() {
  const { send, positional } = parseSendFlag(process.argv.slice(2));
  if (positional.length) throw new Error("Usage: npm run demo:reset [--send]");
  const runtime = createDemoRuntime();
  printMode(runtime.cluster, send);
  const state = readDemoState();
  if (state.rooms.length === 0) {
    process.stdout.write("No rooms are registered in the local demo state.\n");
    return;
  }
  const client = new AwanClient(runtime.connection);
  const outcomes = await runKeeper({
    cluster: runtime.cluster,
    connection: runtime.connection,
    client,
    payer: runtime.payer,
    send,
    maxTransactions: Number(process.env.AWAN_DEMO_RESET_MAX_TRANSACTIONS ?? 5),
    delayMs: Number(process.env.AWAN_DEMO_RESET_DELAY_MS ?? 1_000),
    minBalanceLamports: Number(process.env.AWAN_DEMO_RESET_MIN_BALANCE_LAMPORTS ?? 50_000_000),
    maxSpendLamports: Number(process.env.AWAN_DEMO_RESET_MAX_SPEND_LAMPORTS ?? 5_000_000),
    duelAddresses: state.rooms.map(({ duel }) => duel),
  });
  for (const outcome of outcomes) process.stdout.write(`${JSON.stringify({ event: "demo_reset", ...outcome })}\n`);
  if (send) {
    const complete = new Set(outcomes.filter(({ result }) => result === "sent" || result === "already_processed" || result === "already_settled")
      .map(({ duel }) => duel));
    writeDemoState({ ...state, rooms: state.rooms.filter(({ duel }) => !complete.has(duel)) });
  }
  process.stdout.write("Reset only finalizes ended two-bidder rooms and cancels expired one-bidder listings. Active rooms remain untouched until they expire or a bidder concedes.\n");
}

main().catch((error) => { process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 1; });
