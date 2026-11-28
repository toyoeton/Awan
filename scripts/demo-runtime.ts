import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { isAbsolute, relative, resolve } from "node:path";
import { clusterApiUrl, Connection, Keypair, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { assertDemoCluster, assertDemoEndpoint } from "../clients/js/src/demo";

export type DemoRuntime = { cluster: "devnet" | "localnet"; endpoint: string; connection: Connection; payer: Keypair };
export type DemoState = { version: 1; rooms: Array<{ duel: string; mint: string; createdAt: string }> };

export function parseSendFlag(args: string[]): { send: boolean; positional: string[] } {
  let send = false;
  const positional: string[] = [];
  for (const arg of args) {
    if (arg === "--send") {
      if (send) throw new Error("Use --send only once.");
      send = true;
    } else if (arg.startsWith("--")) throw new Error(`Unknown option: ${arg}`);
    else positional.push(arg);
  }
  return { send, positional };
}

function readKeypair(envName: string, defaultPath: string): Keypair {
  const keypairPath = resolve(process.env[envName] ?? defaultPath);
  if (!existsSync(keypairPath)) {
    throw new Error(`Signer file not found at ${keypairPath}. Set ${envName} or create the ignored .keys/ file.`);
  }
  const relativePath = relative(process.cwd(), keypairPath);
  if (!isAbsolute(relativePath) && !relativePath.startsWith("..")) {
    try { execFileSync("git", ["check-ignore", "-q", relativePath], { stdio: "ignore" }); }
    catch { throw new Error("Signer files inside the repository must be gitignored (use .keys/). Refusing to read an unignored file."); }
  }
  try {
    const parsed: unknown = JSON.parse(readFileSync(keypairPath, "utf8"));
    if (!Array.isArray(parsed) || parsed.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) throw new Error();
    return Keypair.fromSecretKey(Uint8Array.from(parsed as number[]));
  } catch {
    throw new Error(`${envName} must point to a Solana JSON-array keypair file.`);
  }
}

export function createDemoRuntime(keypairEnv = "AWAN_DEMO_KEYPAIR", defaultPath = ".keys/demo-wallet.json"): DemoRuntime {
  const clusterValue = process.env.AWAN_CLUSTER ?? "devnet";
  assertDemoCluster(clusterValue);
  const endpoint = process.env.AWAN_RPC_URL ?? (clusterValue === "localnet" ? "http://127.0.0.1:8899" : clusterApiUrl("devnet"));
  assertDemoEndpoint(clusterValue, endpoint);
  return { cluster: clusterValue, endpoint, connection: new Connection(endpoint, "confirmed"),
    payer: readKeypair(keypairEnv, defaultPath) };
}

export async function simulateAndMaybeSend(
  connection: Connection,
  transaction: Transaction,
  signers: Keypair[],
  send: boolean,
): Promise<{ signature?: string; logs: string[] | null }> {
  if (signers.length === 0) throw new Error("At least one signer is required to build the demo transaction.");
  transaction.feePayer = signers[0].publicKey;
  transaction.recentBlockhash = (await connection.getLatestBlockhash("confirmed")).blockhash;
  transaction.partialSign(...signers);
  const simulation = await connection.simulateTransaction(transaction, signers);
  if (simulation.value.err) {
    throw new Error(`Transaction simulation failed: ${JSON.stringify(simulation.value.err)}${simulation.value.logs?.length ? `; ${simulation.value.logs.join(" | ")}` : ""}`);
  }
  if (!send) return { logs: simulation.value.logs };
  const signature = await sendAndConfirmTransaction(connection, transaction, signers, { commitment: "confirmed" });
  return { signature, logs: simulation.value.logs };
}

export function printMode(cluster: string, send: boolean): void {
  process.stdout.write(`${JSON.stringify({ event: "demo_command", cluster, mode: send ? "send" : "dry-run" })}\n`);
  if (!send) process.stdout.write("Dry run: transactions are simulated but not sent. Add --send to write.\n");
}

const statePath = resolve(process.env.AWAN_DEMO_STATE ?? ".keys/demo-state.json");
function assertIgnoredStatePath(): void {
  const rel = relative(process.cwd(), statePath);
  if (isAbsolute(rel) || rel.startsWith("..")) return;
  try { execFileSync("git", ["check-ignore", "-q", rel], { stdio: "ignore" }); }
  catch { throw new Error("Demo state must be stored in an ignored path such as .keys/demo-state.json."); }
}

export function readDemoState(): DemoState {
  assertIgnoredStatePath();
  if (!existsSync(statePath)) return { version: 1, rooms: [] };
  try {
    const value = JSON.parse(readFileSync(statePath, "utf8")) as DemoState;
    if (value.version !== 1 || !Array.isArray(value.rooms)) throw new Error();
    return value;
  } catch { throw new Error(`Could not decode demo state at ${statePath}.`); }
}

export function writeDemoState(state: DemoState): void {
  assertIgnoredStatePath();
  writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
}
