import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve, relative, isAbsolute } from "node:path";
import BN from "bn.js";
import {
  AnchorProvider,
  Idl,
  Program,
  Wallet,
} from "@coral-xyz/anchor";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  getAccount,
  getAssociatedTokenAddressSync,
  getMint,
  getMinimumBalanceForRentExemptMint,
} from "@solana/spl-token";
import {
  Commitment,
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { buildDemoNftMintTransaction } from "../clients/js/src/demo-mint";
import { AWAN_PROGRAM_ADDRESS } from "../clients/js/src/generated/programs/awan";

const LAMPORTS_PER_SOL = 1_000_000_000n;
const MIN_BID = 100_000_000n;
const MAX_PRICE = 1_000_000_000n;
const MIN_DURATION_SECONDS = 60;
const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const CONFIRMED: Commitment = "confirmed";
const PROOF_PATH = resolve("docs/PROOF.md");
const PROGRAM_ID = new PublicKey(AWAN_PROGRAM_ADDRESS);
const BPF_LOADER_UPGRADEABLE_PROGRAM_ID = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
const TOKEN_ACCOUNT_SIZE = 165;

export type ProofWallets = { seller: Keypair; bidderA: Keypair; bidderB: Keypair; minter: Keypair };
export type ProofPlanStep = { number: number; action: string; payer: string; detail: string };
export type ProofPlan = { programId: string; minBidLamports: string; maxPriceLamports: string; durationSeconds: number; steps: ProofPlanStep[] };
export type ProofAccounting = {
  sellerDelta: bigint;
  concederDelta: bigint;
  winnerDelta: bigint;
  sellerFees: bigint;
  concederFees: bigint;
  winnerFees: bigint;
  totalFees: bigint;
  sellerConcedeReceipt: bigint;
  winningBid: bigint;
  rentRefunds: bigint;
};

export function parseProofArgs(args: string[]): { send: boolean; fund: boolean } {
  let send = false;
  let fund = false;
  for (const arg of args) {
    if (arg === "--send" && !send) send = true;
    else if (arg === "--fund" && !fund) fund = true;
    else if (arg === "--help") {
      process.stdout.write("Usage: npm run proof:devnet [-- --send]\n       npm run proof:devnet:fund\n");
      process.exit(0);
    } else throw new Error(`Unknown or repeated option: ${arg}`);
  }
  if (send && fund) throw new Error("--send and --fund cannot be combined.");
  return { send, fund };
}

export function validateRpcEndpoint(endpoint: string, allowedHostsRaw = ""): string {
  let url: URL;
  try { url = new URL(endpoint); } catch { throw new Error("AWAN_RPC must be a valid HTTPS RPC URL."); }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    throw new Error("AWAN_RPC must be an HTTPS URL without embedded username, password, or fragment.");
  }
  const host = url.hostname.toLowerCase();
  if (host === "api.devnet.solana.com") return host;
  const allowedHosts = allowedHostsRaw.split(",").map((value) => value.trim().toLowerCase()).filter(Boolean);
  const validHeliusAllowlist = allowedHosts.includes(host) && (host === "helius-rpc.com" || host.endsWith(".helius-rpc.com"));
  if (!validHeliusAllowlist) {
    throw new Error("RPC host is not allowed. Use the official Devnet host, or explicitly allow the exact Helius host with AWAN_ALLOW_RPC_HOST.");
  }
  return host;
}

export async function assertDevnetGenesis(connection: Pick<Connection, "getGenesisHash">): Promise<void> {
  const genesisHash = await connection.getGenesisHash();
  if (genesisHash !== DEVNET_GENESIS_HASH) {
    throw new Error(`Wrong cluster: expected Devnet genesis ${DEVNET_GENESIS_HASH}, received ${genesisHash}. Aborting before any transaction.`);
  }
}

export function createProofPlan(addresses: { seller: string; bidderA: string; bidderB: string; minter: string; mint?: string; duel?: string }): ProofPlan {
  const mint = addresses.mint ?? "<fresh-mint>";
  const duel = addresses.duel ?? "<derived-room-pda>";
  return {
    programId: AWAN_PROGRAM_ADDRESS,
    minBidLamports: MIN_BID.toString(),
    maxPriceLamports: MAX_PRICE.toString(),
    durationSeconds: MIN_DURATION_SECONDS,
    steps: [
      { number: 1, action: "mint_nft", payer: addresses.minter, detail: `Mint ${mint}: decimals 0, supply 1, mint/freeze authority revoked; owner ${addresses.seller}.` },
      { number: 2, action: "prepare_bidder_atas", payer: addresses.minter, detail: "Create both bidders' NFT accounts before the baseline; minter pays rent so concede costs the bidder only its transaction fee." },
      { number: 3, action: "snapshot_balances", payer: "read-only", detail: "Snapshot seller, bidder A, bidder B, and initial NFT holder (seller)." },
      { number: 4, action: "create_duel", payer: addresses.seller, detail: `Room ${duel}; min bid 0.1 SOL, max 1 SOL, duration ${MIN_DURATION_SECONDS}s.` },
      { number: 5, action: "join_duel", payer: addresses.bidderA, detail: "Bidder A joins at 0.1 SOL and deposits 1 SOL." },
      { number: 6, action: "join_duel", payer: addresses.bidderB, detail: "Bidder B joins at 0.1 SOL and deposits 1 SOL; bidder A gets first turn." },
      { number: 7, action: "concede", payer: addresses.bidderA, detail: "Bidder A concedes exactly once; bidder B wins at 0.1 SOL." },
      { number: 8, action: "verify_and_snapshot", payer: "read-only", detail: "Verify account closure, NFT owner, rent refunds, fees, and balance conservation." },
    ],
  };
}

export function formatPlan(plan: ProofPlan): string {
  const lines = [
    `Devnet proof plan — program ${plan.programId}`,
    `Reserve: ${Number(BigInt(plan.minBidLamports)) / 1e9} SOL; max deposit: ${Number(BigInt(plan.maxPriceLamports)) / 1e9} SOL; duration: ${plan.durationSeconds}s`,
    ...plan.steps.map((step) => `${step.number}. ${step.action} | payer: ${step.payer} | ${step.detail}`),
  ];
  return lines.join("\n");
}

export function assertProofAccounting(input: ProofAccounting): void {
  const expectedSellerNet = input.winningBid - input.sellerFees;
  const expectedConcederNet = -input.concederFees;
  const expectedWinnerNet = -input.winningBid - input.winnerFees;
  const deltasSum = input.sellerDelta + input.concederDelta + input.winnerDelta;
  const expectedNetFees = -input.totalFees;
  const failures: string[] = [];
  if (input.sellerConcedeReceipt !== input.winningBid + input.rentRefunds) failures.push("seller concede receipt must equal winning bid plus rent refunds");
  if (input.sellerDelta !== expectedSellerNet) failures.push("seller net balance change must equal winning bid minus seller fees after rent is refunded");
  if (input.concederDelta !== expectedConcederNet) failures.push("conceder's net balance change must equal fees only");
  if (input.winnerDelta !== expectedWinnerNet) failures.push("winner's net balance change must equal the winning bid plus fees");
  if (deltasSum !== expectedNetFees) failures.push("sum of tracked wallet deltas must equal negative total transaction fees");
  if (input.sellerFees + input.concederFees + input.winnerFees !== input.totalFees) failures.push("role fees must add up to total transaction fees");
  if (failures.length) throw new Error(`PROOF ASSERTION FAILED: ${failures.join("; ")}. ` +
    `Observed deltas seller=${input.sellerDelta}, conceder=${input.concederDelta}, winner=${input.winnerDelta}, ` +
    `sum=${deltasSum}, expected sum=${expectedNetFees}.`);
}

export function formatFundingCommands(deficits: Array<{ role: string; address: string; lamports: bigint }>): string {
  if (deficits.length === 0) return "All proof wallets meet the calculated balance requirements. No funding transfer is needed.";
  const commands = deficits.map(({ role, address, lamports }) => {
    const whole = lamports / LAMPORTS_PER_SOL;
    const fraction = (lamports % LAMPORTS_PER_SOL).toString().padStart(9, "0").replace(/0+$/, "");
    const amount = fraction ? `${whole}.${fraction}` : whole.toString();
    return `${role} (${address}): ${amount} SOL\nsolana transfer ${address} ${amount} --url devnet`;
  });
  return ["Funding commands only; this helper sends nothing. Each command uses your current Solana CLI wallet as payer.", ...commands,
    "After funding, run: npm run proof:devnet -- --send"].join("\n");
}

function readKeypair(role: keyof ProofWallets): Keypair {
  const path = resolve(`.keys/proof-${role === "bidderA" ? "a" : role === "bidderB" ? "b" : role}.json`);
  if (!existsSync(path)) throw new Error(`Required ignored signer file is missing: ${relative(process.cwd(), path)}.`);
  const rel = relative(process.cwd(), path);
  try { execFileSync("git", ["check-ignore", "-q", rel], { stdio: "ignore" }); }
  catch { throw new Error(`Refusing to read ${rel}: it is not ignored by git.`); }
  try {
    const bytes: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!Array.isArray(bytes) || bytes.length !== 64 || bytes.some((item) => !Number.isInteger(item) || item < 0 || item > 255)) throw new Error();
    return Keypair.fromSecretKey(Uint8Array.from(bytes as number[]));
  } catch { throw new Error(`Could not parse ${rel} as a Solana keypair JSON array.`); }
}

function loadWallets(): ProofWallets {
  return { seller: readKeypair("seller"), bidderA: readKeypair("bidderA"), bidderB: readKeypair("bidderB"), minter: readKeypair("minter") };
}

function assertDistinctWallets(wallets: ProofWallets): void {
  const entries = Object.entries(wallets).map(([role, signer]) => [role, signer.publicKey.toBase58()] as const);
  if (new Set(entries.map(([, address]) => address)).size !== entries.length) throw new Error("Seller, bidder A, bidder B, and minter must be four distinct wallets.");
}

function endpointFromEnv(): string {
  const endpoint = process.env.AWAN_RPC;
  if (!endpoint) throw new Error("Set AWAN_RPC in your terminal to a Devnet RPC endpoint. Do not commit it to a file.");
  validateRpcEndpoint(endpoint, process.env.AWAN_ALLOW_RPC_HOST ?? "");
  return endpoint;
}

function makeProgram(connection: Connection, feePayer: Keypair): Program {
  const wallet = new Wallet(feePayer);
  const provider = new AnchorProvider(connection, wallet, { commitment: CONFIRMED, preflightCommitment: CONFIRMED });
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const idl = require("../app/src/idl/awan.json") as Idl;
  return new Program(idl, provider);
}

function deriveAddresses(mint: PublicKey, seller: PublicKey) {
  const [duel] = PublicKey.findProgramAddressSync([Buffer.from("duel"), mint.toBuffer(), seller.toBuffer()], PROGRAM_ID);
  const [vault] = PublicKey.findProgramAddressSync([Buffer.from("vault"), duel.toBuffer()], PROGRAM_ID);
  return {
    duel,
    vault,
    sellerNft: getAssociatedTokenAddressSync(mint, seller),
    vaultNft: getAssociatedTokenAddressSync(mint, vault, true),
  };
}

async function txWithInstruction(connection: Connection, feePayer: PublicKey, instruction: TransactionInstruction): Promise<Transaction> {
  const blockhash = await connection.getLatestBlockhash(CONFIRMED);
  return new Transaction({ feePayer, ...blockhash }).add(instruction);
}

async function executeStep(
  connection: Connection,
  label: string,
  transaction: Transaction,
  signers: Keypair[],
  send: boolean,
): Promise<string | null> {
  const payer = signers[0];
  transaction.feePayer = payer.publicKey;
  const latest = await connection.getLatestBlockhash(CONFIRMED);
  transaction.recentBlockhash = latest.blockhash;
  transaction.partialSign(...signers);
  if (!send) {
    // State-dependent later steps cannot be simulated against a state overlay on Solana RPC.
    process.stdout.write(`${JSON.stringify({ event: "proof_step", label, simulation: "not-run-dry-run", sent: false })}\n`);
    return null;
  }
  const simulation = await connection.simulateTransaction(transaction, signers);
  if (simulation.value.err) throw new Error(`${label} simulation failed: ${JSON.stringify(simulation.value.err)} ${simulation.value.logs?.join(" | ") ?? ""}`);
  const signature = await connection.sendRawTransaction(transaction.serialize(), { skipPreflight: false, preflightCommitment: CONFIRMED });
  const confirmation = await connection.confirmTransaction({ signature, ...latest }, CONFIRMED);
  if (confirmation.value.err) throw new Error(`${label} confirmation failed: ${JSON.stringify(confirmation.value.err)}; signature ${signature}`);
  process.stdout.write(`${JSON.stringify({ event: "proof_step", label, simulation: "passed", sent: true, signature,
    explorer: `https://explorer.solana.com/tx/${signature}?cluster=devnet` })}\n`);
  return signature;
}

async function getConfirmedTransaction(connection: Connection, signature: string) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const result = await connection.getTransaction(signature, { commitment: "confirmed", maxSupportedTransactionVersion: 0 });
    if (result) return result;
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 500));
  }
  throw new Error(`Confirmed transaction details unavailable after retries: ${signature}`);
}

async function snapshot(connection: Connection, wallets: ProofWallets): Promise<Record<string, bigint>> {
  const entries = [
    ["seller", wallets.seller.publicKey],
    ["bidderA", wallets.bidderA.publicKey],
    ["bidderB", wallets.bidderB.publicKey],
  ] as const;
  const values = await Promise.all(entries.map(([, key]) => connection.getBalance(key, CONFIRMED)));
  return Object.fromEntries(entries.map(([role], index) => [role, BigInt(values[index])]));
}

async function readDeployedSlot(connection: Connection): Promise<number> {
  const programAccount = await connection.getAccountInfo(PROGRAM_ID, CONFIRMED);
  if (!programAccount || !programAccount.executable || !programAccount.owner.equals(BPF_LOADER_UPGRADEABLE_PROGRAM_ID) || programAccount.data.length < 36) {
    throw new Error(`Program ${PROGRAM_ID.toBase58()} is missing or is not an upgradeable executable.`);
  }
  const stateTag = programAccount.data.readUInt32LE(0);
  if (stateTag !== 2) throw new Error("Program account has an unexpected upgradeable-loader state.");
  const programDataAddress = new PublicKey(programAccount.data.subarray(4, 36));
  const programData = await connection.getAccountInfo(programDataAddress, CONFIRMED);
  if (!programData || !programData.owner.equals(BPF_LOADER_UPGRADEABLE_PROGRAM_ID) || programData.data.length < 12 || programData.data.readUInt32LE(0) !== 3) {
    throw new Error("ProgramData account is missing or has an unexpected upgradeable-loader state.");
  }
  const slot = Number(programData.data.readBigUInt64LE(4));
  if (!Number.isSafeInteger(slot)) throw new Error("Program last-deployed slot is outside the safe integer range.");
  return slot;
}

export async function feeForTransaction(connection: Connection, transaction: Transaction, feePayer: PublicKey): Promise<bigint> {
  transaction.feePayer = feePayer;
  const { blockhash } = await connection.getLatestBlockhash(CONFIRMED);
  transaction.recentBlockhash = blockhash;
  const fee = await connection.getFeeForMessage(transaction.compileMessage(), CONFIRMED);
  if (fee.value === null) throw new Error("Could not estimate transaction fee from the RPC.");
  return BigInt(fee.value);
}

function addRequired(required: Map<string, bigint>, address: string, amount: bigint): void {
  required.set(address, (required.get(address) ?? 0n) + amount);
}

async function logFundingDeficits(connection: Connection, wallets: ProofWallets, mintedRent: number, tokenRent: number, duelRent: number, feeEstimates: Record<string, bigint>): Promise<Array<{ role: string; address: string; lamports: bigint }>> {
  const required = new Map<string, bigint>();
  const oneSol = LAMPORTS_PER_SOL;
  addRequired(required, wallets.minter.publicKey.toBase58(), BigInt(mintedRent + tokenRent * 3) + feeEstimates.minter + 100_000_000n);
  addRequired(required, wallets.seller.publicKey.toBase58(), BigInt(duelRent + tokenRent) + feeEstimates.seller + 100_000_000n);
  addRequired(required, wallets.bidderA.publicKey.toBase58(), oneSol + feeEstimates.bidderA + 200_000_000n);
  addRequired(required, wallets.bidderB.publicKey.toBase58(), oneSol + feeEstimates.bidderB + 200_000_000n);
  const addresses = [...required.keys()];
  const balances = await connection.getMultipleAccountsInfo(addresses.map((address) => new PublicKey(address)), CONFIRMED);
  const deficits: Array<{ role: string; address: string; lamports: bigint }> = [];
  addresses.forEach((address, index) => {
    const balance = BigInt(balances[index]?.lamports ?? 0);
    const need = required.get(address) ?? 0n;
    if (balance < need) {
      const role = Object.entries(wallets).find(([, wallet]) => wallet.publicKey.toBase58() === address)?.[0] ?? "wallet";
      deficits.push({ role, address, lamports: need - balance });
    }
  });
  return deficits;
}

function writeProofDocument(input: {
  timestamp: string; deployedSlot: number; mint: string; duel: string; nftHolderBefore: string; nftHolderAfter: string; links: Array<{ label: string; signature: string }>;
  walletAddresses: Record<string, string>;
  before: Record<string, bigint>; after: Record<string, bigint>; assertions: Array<{ name: string; status: "PASS" | "FAIL"; evidence: string }>;
}): void {
  const linkLines = input.links.map(({ label, signature }) => `- ${label}: https://explorer.solana.com/tx/${signature}?cluster=devnet`).join("\n");
  const balanceLines = ["seller", "bidderA", "bidderB"].map((role) => `| ${role} (${input.walletAddresses[role]}) | ${input.before[role]} | ${input.after[role]} | ${input.after[role] - input.before[role]} |`).join("\n");
  const assertionLines = input.assertions.map((assertion) => `| ${assertion.status} | ${assertion.name} | ${assertion.evidence} |`).join("\n");
  const contents = `# Devnet proof run\n\nGenerated by npm run proof:devnet -- --send.\n\n- Date (UTC): ${input.timestamp}\n- Cluster: Devnet (genesis ${DEVNET_GENESIS_HASH})\n- Program: ${AWAN_PROGRAM_ADDRESS}\n- Program last-deployed slot: ${input.deployedSlot}\n- Mint: ${input.mint} ([explorer](https://explorer.solana.com/address/${input.mint}?cluster=devnet))\n- Auction room: ${input.duel} ([explorer](https://explorer.solana.com/address/${input.duel}?cluster=devnet))\n- NFT holder before auction: ${input.nftHolderBefore}\n- NFT holder after settlement: ${input.nftHolderAfter}\n\n## Transactions\n\n${linkLines}\n\n## SOL balances (lamports)\n\n| Wallet | Before | After | Delta |\n| --- | ---: | ---: | ---: |\n${balanceLines}\n\n## Assertions\n\n| Result | Assertion | Evidence |\n| --- | --- | --- |\n${assertionLines}\n`;
  writeFileSync(PROOF_PATH, contents);
}

async function main(): Promise<void> {
  const options = parseProofArgs(process.argv.slice(2));
  const endpoint = endpointFromEnv();
  const connection = new Connection(endpoint, CONFIRMED);
  await assertDevnetGenesis(connection);
  const wallets = loadWallets();
  assertDistinctWallets(wallets);
  const mint = Keypair.generate();
  const addresses = deriveAddresses(mint.publicKey, wallets.seller.publicKey);
  const bidderAAta = getAssociatedTokenAddressSync(mint.publicKey, wallets.bidderA.publicKey);
  const bidderBAta = getAssociatedTokenAddressSync(mint.publicKey, wallets.bidderB.publicKey);
  const mintRent = await getMinimumBalanceForRentExemptMint(connection);
  const tokenRent = await connection.getMinimumBalanceForRentExemption(TOKEN_ACCOUNT_SIZE, CONFIRMED);
  const duelRent = await connection.getMinimumBalanceForRentExemption(226, CONFIRMED);
  const plan = createProofPlan({ seller: wallets.seller.publicKey.toBase58(), bidderA: wallets.bidderA.publicKey.toBase58(),
    bidderB: wallets.bidderB.publicKey.toBase58(), minter: wallets.minter.publicKey.toBase58(), mint: mint.publicKey.toBase58(), duel: addresses.duel.toBase58() });
  process.stdout.write(`${formatPlan(plan)}\n`);
  const program = makeProgram(connection, wallets.minter) as any;
  const mintBuild = buildDemoNftMintTransaction({ payer: wallets.minter.publicKey, owner: wallets.seller.publicKey, mint: mint.publicKey, mintRentLamports: mintRent });
  const prepareBidderAtas = new Transaction().add(
    createAssociatedTokenAccountIdempotentInstruction(wallets.minter.publicKey, bidderAAta, wallets.bidderA.publicKey, mint.publicKey,
      TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID),
    createAssociatedTokenAccountIdempotentInstruction(wallets.minter.publicKey, bidderBAta, wallets.bidderB.publicKey, mint.publicKey,
      TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID),
  );
  const createIx = await program.methods.createDuel(new BN(MIN_BID.toString()), new BN(MAX_PRICE.toString()), new BN(MIN_DURATION_SECONDS))
    .accounts({ seller: wallets.seller.publicKey, nftMint: mint.publicKey, duel: addresses.duel, vault: addresses.vault,
      sellerNftAccount: addresses.sellerNft, vaultNftAccount: addresses.vaultNft, tokenProgram: TOKEN_PROGRAM_ID,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId }).instruction();
  const joinAIx = await program.methods.joinDuel(new BN(MIN_BID.toString())).accounts({ bidder: wallets.bidderA.publicKey,
    duel: addresses.duel, vault: addresses.vault, systemProgram: SystemProgram.programId }).instruction();
  const joinBIx = await program.methods.joinDuel(new BN(MIN_BID.toString())).accounts({ bidder: wallets.bidderB.publicKey,
    duel: addresses.duel, vault: addresses.vault, systemProgram: SystemProgram.programId }).instruction();
  const minterFees = await feeForTransaction(connection, new Transaction().add(...mintBuild.transaction.instructions), wallets.minter.publicKey);
  const minterAtaFee = await feeForTransaction(connection, prepareBidderAtas, wallets.minter.publicKey);
  const sellerFee = await feeForTransaction(connection, new Transaction().add(createIx), wallets.seller.publicKey);
  const joinAFee = await feeForTransaction(connection, new Transaction().add(joinAIx), wallets.bidderA.publicKey);
  const joinBFee = await feeForTransaction(connection, new Transaction().add(joinBIx), wallets.bidderB.publicKey);
  const concedeFee = joinAFee;
  const fundingDeficits = await logFundingDeficits(connection, wallets, mintRent, tokenRent, duelRent, {
    minter: minterFees + minterAtaFee, seller: sellerFee, bidderA: joinAFee + concedeFee, bidderB: joinBFee,
  });
  if (options.fund) {
    process.stdout.write(`${formatFundingCommands(fundingDeficits)}\n`);
    return;
  }
  if (fundingDeficits.length) {
    process.stdout.write(`${formatFundingCommands(fundingDeficits)}\n`);
    throw new Error("Insufficient wallet balance. Fund the listed shortfalls, then rerun; no transaction was sent.");
  }
  process.stdout.write(`Preflight balances sufficient. Program ID ${AWAN_PROGRAM_ADDRESS}; both bidder ATA rents are funded by minter before the balance snapshot.\n`);
  if (!options.send) {
    process.stdout.write("DRY-RUN: no transactions sent. State-dependent instructions are listed but not simulated because Devnet RPC simulations do not include prior unsent transactions. Add --send to simulate, send, and confirm each step in sequence.\n");
    return;
  }

  const slot = await readDeployedSlot(connection);
  const signatures: Array<{ label: string; signature: string }> = [];
  const run = async (label: string, tx: Transaction, signers: Keypair[]) => {
    const signature = await executeStep(connection, label, tx, signers, true);
    if (!signature) throw new Error(`${label} did not produce a signature in send mode.`);
    signatures.push({ label, signature });
    return signature;
  };

  await run("Mint compliant NFT", mintBuild.transaction, [wallets.minter, mint]);
  const mintedAccount = await getMint(connection, mint.publicKey, CONFIRMED, TOKEN_PROGRAM_ID);
  if (mintedAccount.decimals !== 0 || mintedAccount.supply !== 1n || mintedAccount.mintAuthority !== null || mintedAccount.freezeAuthority !== null) {
    throw new Error("Fresh mint failed on-chain compliance verification (expected decimals 0, supply 1, and no mint/freeze authority).");
  }
  await run("Create bidder NFT accounts (minter pays rent)", prepareBidderAtas, [wallets.minter]);
  const before = await snapshot(connection, wallets);
  const createTx = await txWithInstruction(connection, wallets.seller.publicKey, createIx);
  await run("Create auction room", createTx, [wallets.seller]);
  const joinATx = await txWithInstruction(connection, wallets.bidderA.publicKey, joinAIx);
  await run("Bidder A joins", joinATx, [wallets.bidderA]);
  const joinBTx = await txWithInstruction(connection, wallets.bidderB.publicKey, joinBIx);
  await run("Bidder B joins", joinBTx, [wallets.bidderB]);
  const duel: any = await program.account.duel.fetch(addresses.duel, CONFIRMED);
  const conceder = duel.turn.equals(wallets.bidderA.publicKey) ? wallets.bidderA : wallets.bidderB;
  const winner = conceder.publicKey.equals(wallets.bidderA.publicKey) ? wallets.bidderB : wallets.bidderA;
  const winningBid = BigInt((winner.publicKey.equals(wallets.bidderA.publicKey) ? duel.bidA : duel.bidB).toString());
  if (winningBid !== MIN_BID) throw new Error(`Expected winner standing bid ${MIN_BID}, found ${winningBid}. Refusing to concede.`);
  const winnerTokenAccount = getAssociatedTokenAddressSync(mint.publicKey, winner.publicKey);
  const vaultNftRentBefore = BigInt((await connection.getAccountInfo(addresses.vaultNft, CONFIRMED))?.lamports ?? 0);
  const duelRentBefore = BigInt((await connection.getAccountInfo(addresses.duel, CONFIRMED))?.lamports ?? 0);
  const concedeIx = await program.methods.concede().accounts({ conceder: conceder.publicKey, duel: addresses.duel, vault: addresses.vault,
    seller: wallets.seller.publicKey, winner: winner.publicKey, nftMint: mint.publicKey, vaultNftAccount: addresses.vaultNft,
    winnerNftAccount: winnerTokenAccount, tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
    systemProgram: SystemProgram.programId }).instruction();
  const concedeTx = await txWithInstruction(connection, conceder.publicKey, concedeIx);
  await run("Current bidder concedes (single concede)", concedeTx, [conceder]);
  const after = await snapshot(connection, wallets);

  const txResults = await Promise.all(signatures.map(async ({ label, signature }) => ({ label, signature, tx: await getConfirmedTransaction(connection, signature) })));
  const fees = new Map<string, bigint>();
  // The mint and both bidder ATA setup transactions happen before the baseline snapshot.
  for (const { tx } of txResults.slice(2)) {
    const feePayer = tx.transaction.message.getAccountKeys().staticAccountKeys[0].toBase58();
    fees.set(feePayer, (fees.get(feePayer) ?? 0n) + BigInt(tx.meta?.fee ?? 0));
  }
  const sellerFees = fees.get(wallets.seller.publicKey.toBase58()) ?? 0n;
  const bidderAFees = fees.get(wallets.bidderA.publicKey.toBase58()) ?? 0n;
  const bidderBFees = fees.get(wallets.bidderB.publicKey.toBase58()) ?? 0n;
  const totalFees = [...fees.values()].reduce((sum, fee) => sum + fee, 0n);
  const concedeTxResult = txResults[txResults.length - 1].tx;
  const keys = concedeTxResult.transaction.message.getAccountKeys().staticAccountKeys;
  const sellerIndex = keys.findIndex((key) => key.equals(wallets.seller.publicKey));
  if (sellerIndex < 0) throw new Error("Seller missing from concede transaction metadata.");
  const sellerConcedeReceipt = BigInt(concedeTxResult.meta?.postBalances[sellerIndex] ?? 0) - BigInt(concedeTxResult.meta?.preBalances[sellerIndex] ?? 0);
  const rentRefunds = duelRentBefore + vaultNftRentBefore;
  const concederRole = conceder.publicKey.equals(wallets.bidderA.publicKey) ? "bidderA" : "bidderB";
  const winnerRole = winner.publicKey.equals(wallets.bidderA.publicKey) ? "bidderA" : "bidderB";
  const roleFee = (role: string) => role === "bidderA" ? bidderAFees : bidderBFees;
  const sellerDelta = after.seller - before.seller;
  const bidderADelta = after.bidderA - before.bidderA;
  const bidderBDelta = after.bidderB - before.bidderB;
  // B is the expected winner because bidder A receives the first turn; keep the checks role-aware.
  const accounting: ProofAccounting = {
    sellerDelta,
    concederDelta: concederRole === "bidderA" ? bidderADelta : bidderBDelta,
    winnerDelta: winnerRole === "bidderB" ? bidderBDelta : bidderADelta,
    sellerFees,
    concederFees: roleFee(concederRole),
    winnerFees: roleFee(winnerRole),
    totalFees,
    sellerConcedeReceipt,
    winningBid,
    rentRefunds,
  };
  let accountingError: Error | null = null;
  try { assertProofAccounting(accounting); } catch (error) { accountingError = error instanceof Error ? error : new Error(String(error)); }
  const finalWinnerToken = await getAccount(connection, winnerTokenAccount, CONFIRMED, TOKEN_PROGRAM_ID);
  const roomAfter = await connection.getAccountInfo(addresses.duel, CONFIRMED);
  const nftOwnershipPass = finalWinnerToken.owner.equals(winner.publicKey) && finalWinnerToken.amount === 1n;
  const assertions = [
    { name: "fresh mint has zero decimals, supply one, and no authorities", status: mintedAccount.decimals === 0 && mintedAccount.supply === 1n && mintedAccount.mintAuthority === null && mintedAccount.freezeAuthority === null ? "PASS" as const : "FAIL" as const,
      evidence: `decimals=${mintedAccount.decimals}; supply=${mintedAccount.supply}; mintAuthority=${mintedAccount.mintAuthority}; freezeAuthority=${mintedAccount.freezeAuthority}` },
    { name: "seller receives exactly 0.1 SOL plus rent refunds", status: sellerConcedeReceipt === winningBid + rentRefunds ? "PASS" as const : "FAIL" as const,
      evidence: `winningBid=${winningBid}; duel rent=${duelRentBefore}; vault NFT rent=${vaultNftRentBefore}; concede receipt=${sellerConcedeReceipt}` },
    { name: "conceder is refunded; net SOL cost is fees only", status: accounting.concederDelta === -accounting.concederFees ? "PASS" as const : "FAIL" as const,
      evidence: `conceder=${conceder.publicKey.toBase58()}; delta=${accounting.concederDelta}; fees=${accounting.concederFees}` },
    { name: "winner receives NFT and net SOL cost is 0.1 SOL plus fees", status: finalWinnerToken.owner.equals(winner.publicKey) && finalWinnerToken.amount === 1n && (winnerRole === "bidderB" ? bidderBDelta : bidderADelta) === -winningBid - roleFee(winnerRole) ? "PASS" as const : "FAIL" as const,
      evidence: `winner=${winner.publicKey.toBase58()}; tokenAmount=${finalWinnerToken.amount}; balanceDelta=${winnerRole === "bidderB" ? bidderBDelta : bidderADelta}; fees=${roleFee(winnerRole)}` },
    { name: "all tracked balance deltas conserve lamports after fees", status: sellerDelta + bidderADelta + bidderBDelta === -totalFees ? "PASS" as const : "FAIL" as const,
      evidence: `sum=${sellerDelta + bidderADelta + bidderBDelta}; expected=${-totalFees}; fees=${totalFees}` },
    { name: "duel account is closed", status: roomAfter === null ? "PASS" as const : "FAIL" as const, evidence: roomAfter ? "account still exists" : "account not found" },
    { name: "combined BigInt assertions pass", status: accountingError === null ? "PASS" as const : "FAIL" as const,
      evidence: accountingError?.message ?? "seller, conceder, winner, and total-fee deltas match" },
  ];
  if (!nftOwnershipPass) assertions.push({ name: "winner owns exactly one NFT", status: "FAIL", evidence: "winner ATA did not hold one NFT" });
  const failed = assertions.filter((assertion) => assertion.status === "FAIL");
  writeProofDocument({ timestamp: new Date().toISOString(), deployedSlot: slot, mint: mint.publicKey.toBase58(), duel: addresses.duel.toBase58(),
    nftHolderBefore: wallets.seller.publicKey.toBase58(), nftHolderAfter: winner.publicKey.toBase58(), links: signatures,
    walletAddresses: { seller: wallets.seller.publicKey.toBase58(), bidderA: wallets.bidderA.publicKey.toBase58(), bidderB: wallets.bidderB.publicKey.toBase58() },
    before, after, assertions });
  process.stdout.write(`\nNFT owner after settlement: ${winner.publicKey.toBase58()}\n`);
  process.stdout.write(`Seller receipt components: winning bid ${winningBid} + duel rent ${duelRentBefore} + vault NFT account rent ${vaultNftRentBefore} lamports.\n`);
  process.stdout.write(`Conceder: ${conceder.publicKey.toBase58()}; winner: ${winner.publicKey.toBase58()}; total fees: ${totalFees} lamports.\n`);
  if (failed.length) throw new Error(`Proof failed: ${failed.map((item) => item.name).join(", ")}${accountingError ? `; ${accountingError.message}` : ""}. See docs/PROOF.md.`);
  process.stdout.write("All proof assertions passed. Report written to docs/PROOF.md.\n");
}

if (require.main === module) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  });
}
