import { clusterApiUrl, Connection } from "@solana/web3.js";
import { AwanClient, AgentMandate, AwanSdkError } from "../clients/js/src/agent-sdk";
import { PolicyStrategy, runDryRun } from "../clients/js/src/policy";

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} before running the dry-run policy.`);
  return value;
}
function bigintEnv(name: string, fallback?: bigint): bigint {
  const value = process.env[name];
  if (value === undefined && fallback !== undefined) return fallback;
  if (!value || !/^[1-9][0-9]*$/.test(value)) throw new Error(`${name} must be a positive integer string in lamports.`);
  return BigInt(value);
}

async function main() {
  const cluster = process.env.AWAN_CLUSTER ?? "devnet";
  if (cluster !== "devnet" && cluster !== "localnet") throw new Error("AWAN_CLUSTER must be devnet or localnet.");
  const endpoint = process.env.AWAN_RPC_URL ?? (cluster === "devnet" ? clusterApiUrl("devnet") : "http://127.0.0.1:8899");
  const client = new AwanClient(new Connection(endpoint, "confirmed"));
  const duelAddress = requiredEnv("AWAN_DRY_RUN_DUEL");
  const room = await client.getDuel(duelAddress);
  const agent = requiredEnv("AWAN_DRY_RUN_AGENT");
  const now = Math.floor(Date.now() / 1000);
  // These env values are a dry-run preview only; they are not a signed or verified mandate.
  const mandate: AgentMandate = {
    id: "dry-run-preview", agent, duel: duelAddress, cluster,
    maxBid: bigintEnv("AWAN_DRY_RUN_MAX_BID_LAMPORTS", room.maxPrice),
    perRaiseLimit: bigintEnv("AWAN_DRY_RUN_PER_RAISE_LAMPORTS", room.maxPrice),
    expiresAt: now + Number(process.env.AWAN_DRY_RUN_EXPIRY_SECONDS ?? 3600), revoked: false,
  };
  const strategy: PolicyStrategy = {
    maxBid: bigintEnv("AWAN_DRY_RUN_STRATEGY_CAP_LAMPORTS", mandate.maxBid),
    valuation: bigintEnv("AWAN_DRY_RUN_VALUATION_LAMPORTS", mandate.maxBid),
    minIncrement: bigintEnv("AWAN_DRY_RUN_MIN_INCREMENT_LAMPORTS", 1n),
    aggression: Number(process.env.AWAN_DRY_RUN_AGGRESSION ?? 0),
    patience: Number(process.env.AWAN_DRY_RUN_PATIENCE_SECONDS ?? 0),
    walkAway: Number(process.env.AWAN_DRY_RUN_WALK_AWAY ?? 1),
  };
  await runDryRun({ client, duelAddress, cluster, mandate, strategy,
    pollMs: Number(process.env.AWAN_DRY_RUN_POLL_MS ?? 5000),
    iterations: Number(process.env.AWAN_DRY_RUN_ITERATIONS ?? 1),
    log: (entry) => console.log(JSON.stringify({ ...entry, authority: "unverified dry-run preview" })),
  });
  console.log("Dry run finished. No transaction was signed or sent.");
}

main().catch((error) => {
  console.error(error instanceof AwanSdkError ? JSON.stringify(error.toJSON()) : error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
