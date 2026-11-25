import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve, relative, isAbsolute } from "node:path";
import { clusterApiUrl, Connection, Keypair } from "@solana/web3.js";
import { AwanClient, AwanSdkError } from "../clients/js/src/agent-sdk";
import { assertKeeperCluster, runKeeper } from "../clients/js/src/keeper";

type CliOptions = { send: boolean; watch: boolean; intervalSeconds: number; maxTransactions: number; delayMs: number };

function numberEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  if (!/^(0|[1-9][0-9]*)$/.test(raw)) throw new Error(`${name} must be a nonnegative integer lamport/second value.`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) throw new Error(`${name} is too large.`);
  return value;
}

function parseArgs(args: string[]): CliOptions {
  let send = false; let watch = false; let intervalSeconds = 30;
  let maxTransactions = numberEnv("AWAN_KEEPER_MAX_TRANSACTIONS", 5);
  let delayMs = numberEnv("AWAN_KEEPER_DELAY_MS", 1_000);
  for (let index = 0; index < args.length; index += 1) {
    const value = args[index];
    if (value === "--send") send = true;
    else if (value === "--watch") watch = true;
    else if (value === "--interval") {
      const raw = args[++index];
      if (!raw || !/^[1-9][0-9]*$/.test(raw)) throw new Error("--interval requires a positive number of seconds.");
      intervalSeconds = Number(raw);
    } else if (value === "--max-transactions") {
      const raw = args[++index];
      if (!raw || !/^[1-9][0-9]*$/.test(raw)) throw new Error("--max-transactions requires a positive integer.");
      maxTransactions = Number(raw);
    } else if (value === "--delay-ms") {
      const raw = args[++index];
      if (!raw || !/^(0|[1-9][0-9]*)$/.test(raw)) throw new Error("--delay-ms requires a nonnegative integer.");
      delayMs = Number(raw);
    } else if (value === "--help") {
      process.stdout.write("Usage: npm run keeper [-- --send] [--watch --interval 30] [--max-transactions 5] [--delay-ms 1000]\n");
      process.exit(0);
    } else throw new Error(`Unknown keeper option: ${value}`);
  }
  return { send, watch, intervalSeconds, maxTransactions, delayMs };
}

function loadKeeper(): Keypair {
  const secret = process.env.AWAN_KEEPER_SECRET_KEY;
  if (secret) {
    let bytes: unknown;
    try { bytes = JSON.parse(secret); } catch { throw new Error("AWAN_KEEPER_SECRET_KEY must be a JSON array of secret-key bytes."); }
    if (!Array.isArray(bytes) || bytes.some((item) => !Number.isInteger(item) || item < 0 || item > 255)) {
      throw new Error("AWAN_KEEPER_SECRET_KEY must be a JSON array of byte values.");
    }
    return Keypair.fromSecretKey(Uint8Array.from(bytes as number[]));
  }

  const configuredPath = process.env.AWAN_KEEPER_KEYPAIR;
  const keypairPath = resolve(configuredPath ?? ".keys/keeper.json");
  if (!existsSync(keypairPath)) throw new Error(`Keeper keypair file not found at ${keypairPath}. Set AWAN_KEEPER_KEYPAIR or place one in ignored .keys/.`);
  const relativePath = relative(process.cwd(), keypairPath);
  if (!isAbsolute(relativePath) && !relativePath.startsWith("..")) {
    try { execFileSync("git", ["check-ignore", "-q", relativePath], { stdio: "ignore" }); }
    catch { throw new Error("Keeper keypair inside the repository must be gitignored (use .keys/). Refusing to read an unignored repository file."); }
  }
  const secretKey = JSON.parse(readFileSync(keypairPath, "utf8")) as number[];
  return Keypair.fromSecretKey(Uint8Array.from(secretKey));
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const cluster = process.env.AWAN_CLUSTER ?? "devnet";
  assertKeeperCluster(cluster);
  const endpoint = process.env.AWAN_RPC_URL ?? (cluster === "localnet" ? "http://127.0.0.1:8899" : clusterApiUrl("devnet"));
  const lowerEndpoint = endpoint.toLowerCase();
  if (lowerEndpoint.includes("mainnet") || (cluster === "localnet" && lowerEndpoint.includes("devnet")) ||
      (cluster === "devnet" && (lowerEndpoint.includes("localhost") || lowerEndpoint.includes("127.0.0.1")))) {
    throw new Error(`RPC endpoint does not match the configured ${cluster} cluster.`);
  }
  const payer = loadKeeper();
  const connection = new Connection(endpoint, "confirmed");
  const client = new AwanClient(connection);
  const minBalanceLamports = numberEnv("AWAN_KEEPER_MIN_BALANCE_LAMPORTS", 50_000_000);
  const maxSpendLamports = numberEnv("AWAN_KEEPER_MAX_SPEND_LAMPORTS", 5_000_000);
  process.stderr.write(`${JSON.stringify({ event: "keeper_start", cluster, endpoint, mode: options.send ? "send" : "dry-run",
    keeper: payer.publicKey.toBase58(), minBalanceLamports, maxSpendLamports, maxTransactions: options.maxTransactions,
    watch: options.watch, intervalSeconds: options.intervalSeconds })}\n`);

  let backoffMs = 1_000;
  do {
    try {
      await runKeeper({ cluster, connection, client, payer, send: options.send,
        maxTransactions: options.maxTransactions, delayMs: options.delayMs,
        minBalanceLamports, maxSpendLamports });
      backoffMs = 1_000;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`${JSON.stringify({ event: "keeper_run_error", cluster, message })}\n`);
      if (!options.watch) throw error;
      if (error instanceof AwanSdkError && error.code !== "RPC_ERROR") throw error;
      await new Promise((resolveDelay) => setTimeout(resolveDelay, backoffMs));
      backoffMs = Math.min(backoffMs * 2, 60_000);
    }
    if (!options.watch) break;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, options.intervalSeconds * 1_000));
  } while (true);
}

main().catch((error) => {
  process.stderr.write(`${JSON.stringify({ event: "keeper_fatal", message: error instanceof Error ? error.message : String(error) })}\n`);
  process.exitCode = 1;
});
