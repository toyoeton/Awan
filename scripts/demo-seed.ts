import { getMint, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { AwanClient, deriveDuelAddress } from "../clients/js/src/agent-sdk";
import { isDemoMintEligible } from "../clients/js/src/demo";
import { createDemoRuntime, parseSendFlag, printMode, readDemoState, simulateAndMaybeSend, writeDemoState } from "./demo-runtime";

const LAMPORTS_PER_SOL = 1_000_000_000n;
function positiveLamports(name: string, fallback: bigint): bigint {
  const value = process.env[name];
  if (value === undefined) return fallback;
  if (!/^[1-9][0-9]*$/.test(value)) throw new Error(`${name} must be a positive integer number of lamports.`);
  return BigInt(value);
}

async function main() {
  const { send, positional } = parseSendFlag(process.argv.slice(2));
  if (positional.length) throw new Error("Usage: npm run demo:seed [--send]");
  const runtime = createDemoRuntime();
  printMode(runtime.cluster, send);
  const seller = runtime.payer.publicKey;
  const minPrice = positiveLamports("AWAN_DEMO_MIN_PRICE_LAMPORTS", LAMPORTS_PER_SOL / 10n);
  const maxPrice = positiveLamports("AWAN_DEMO_MAX_PRICE_LAMPORTS", 2n * LAMPORTS_PER_SOL);
  const durationSeconds = positiveLamports("AWAN_DEMO_DURATION_SECONDS", 120n);
  const maxRooms = Number(process.env.AWAN_DEMO_MAX_ROOMS ?? 5);
  if (maxPrice <= minPrice) throw new Error("AWAN_DEMO_MAX_PRICE_LAMPORTS must be higher than the minimum price.");
  if (durationSeconds < 60n || durationSeconds > 2_592_000n) throw new Error("Demo duration must be from 60 to 2,592,000 seconds.");
  if (!Number.isInteger(maxRooms) || maxRooms < 1 || maxRooms > 10) throw new Error("AWAN_DEMO_MAX_ROOMS must be an integer from 1 to 10.");

  const client = new AwanClient(runtime.connection);
  const holdings = await runtime.connection.getParsedTokenAccountsByOwner(seller, { programId: TOKEN_PROGRAM_ID }, "confirmed");
  const existingState = readDemoState();
  const existingDemoMints = new Set(existingState.rooms.map(({ mint }) => mint));
  const candidates = [] as Array<{ mint: PublicKey; tokenAccount: PublicKey }>;
  for (const { pubkey, account } of holdings.value) {
    const info = (account.data as any).parsed?.info;
    if (!info || info.tokenAmount.decimals !== 0 || info.tokenAmount.amount !== "1" || existingDemoMints.has(info.mint)) continue;
    const mint = new PublicKey(info.mint);
    const mintInfo = await getMint(runtime.connection, mint, "confirmed", TOKEN_PROGRAM_ID);
    if (!isDemoMintEligible({ decimals: mintInfo.decimals, supply: mintInfo.supply,
      mintAuthority: mintInfo.mintAuthority?.toBase58() ?? null,
      freezeAuthority: mintInfo.freezeAuthority?.toBase58() ?? null })) continue;
    if (!getAssociatedTokenAddressSync(mint, seller).equals(pubkey)) continue;
    candidates.push({ mint, tokenAccount: pubkey });
  }
  if (candidates.length === 0) {
    process.stdout.write("No eligible, unlisted classic SPL one-of-one NFTs were found in the demo seller wallet.\n");
    process.stdout.write("Mint them first with: npm run mint:nft -- <count> <seller-address> [--send]\n");
    return;
  }

  let selected = 0;
  for (const candidate of candidates) {
    if (selected >= maxRooms) break;
    const duel = deriveDuelAddress(candidate.mint, seller);
    if (await runtime.connection.getAccountInfo(duel, "confirmed")) {
      process.stdout.write(`${JSON.stringify({ event: "seed_skip", mint: candidate.mint.toBase58(), duel: duel.toBase58(), reason: "room already exists" })}\n`);
      continue;
    }
    const transaction = client.buildCreateListing({ seller: seller.toBase58(), nftMint: candidate.mint.toBase58(),
      minPrice, maxPrice, durationSeconds });
    const result = await simulateAndMaybeSend(runtime.connection, transaction, [runtime.payer], send);
    selected += 1;
    process.stdout.write(`${JSON.stringify({ event: send ? "room_created" : "room_preview", mint: candidate.mint.toBase58(),
      nftAccount: candidate.tokenAccount.toBase58(), duel: duel.toBase58(), minPriceLamports: minPrice.toString(),
      maxPriceLamports: maxPrice.toString(), durationSeconds: durationSeconds.toString(),
      mintRules: "verified: decimals 0, supply 1, no mint/freeze authority", simulation: "passed", signature: result.signature ?? null })}\n`);
    if (send && result.signature) {
      existingState.rooms.push({ duel: duel.toBase58(), mint: candidate.mint.toBase58(), createdAt: new Date().toISOString() });
      writeDemoState(existingState);
    }
  }
  if (selected === 0) process.stdout.write("No new auction rooms were selected.\n");
}

main().catch((error) => { process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 1; });
