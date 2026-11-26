import { getMinimumBalanceForRentExemptMint } from "@solana/spl-token";
import { Keypair, PublicKey } from "@solana/web3.js";
import { buildDemoNftMintTransaction } from "../clients/js/src/demo-mint";
import { parseSendFlag, createDemoRuntime, printMode, simulateAndMaybeSend } from "./demo-runtime";

async function main() {
  const { send, positional } = parseSendFlag(process.argv.slice(2));
  if (positional.length !== 2) throw new Error("Usage: npm run mint:nft -- <count> <owner> [--send]");
  if (!/^[1-9][0-9]*$/.test(positional[0])) throw new Error("Count must be a positive integer from 1 to 10.");
  const count = Number(positional[0]);
  if (count > 10) throw new Error("Count is limited to 10 NFTs per run.");
  let owner: PublicKey;
  try { owner = new PublicKey(positional[1]); }
  catch { throw new Error("Owner must be a valid Solana wallet address."); }

  const runtime = createDemoRuntime();
  printMode(runtime.cluster, send);
  const rent = await getMinimumBalanceForRentExemptMint(runtime.connection);
  for (let index = 0; index < count; index += 1) {
    const mint = Keypair.generate();
    const { transaction, tokenAccount } = buildDemoNftMintTransaction({ payer: runtime.payer.publicKey, owner,
      mint: mint.publicKey, mintRentLamports: rent });
    const result = await simulateAndMaybeSend(runtime.connection, transaction, [runtime.payer, mint], send);
    process.stdout.write(`${JSON.stringify({ event: send ? "nft_minted" : "nft_preview", index: index + 1,
      mint: mint.publicKey.toBase58(), owner: owner.toBase58(), tokenAccount: tokenAccount.toBase58(),
      decimals: 0, supply: 1, mintAuthority: null, freezeAuthority: null,
      simulation: "passed", signature: result.signature ?? null })}\n`);
  }
  process.stdout.write("These are classic SPL one-of-one NFTs without Metaplex metadata.\n");
}

main().catch((error) => { process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 1; });
