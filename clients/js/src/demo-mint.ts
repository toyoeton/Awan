import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  AuthorityType,
  MINT_SIZE,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  createInitializeMintInstruction,
  createMintToInstruction,
  createSetAuthorityInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { PublicKey, SystemProgram, Transaction } from "@solana/web3.js";

export function buildDemoNftMintTransaction(input: {
  payer: PublicKey;
  owner: PublicKey;
  mint: PublicKey;
  mintRentLamports: number;
}): { transaction: Transaction; tokenAccount: PublicKey } {
  const tokenAccount = getAssociatedTokenAddressSync(input.mint, input.owner);
  const transaction = new Transaction().add(
    SystemProgram.createAccount({ fromPubkey: input.payer, newAccountPubkey: input.mint,
      lamports: input.mintRentLamports, space: MINT_SIZE, programId: TOKEN_PROGRAM_ID }),
    createInitializeMintInstruction(input.mint, 0, input.payer, null, TOKEN_PROGRAM_ID),
    createAssociatedTokenAccountIdempotentInstruction(input.payer, tokenAccount, input.owner, input.mint,
      TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID),
    createMintToInstruction(input.mint, tokenAccount, input.payer, 1, [], TOKEN_PROGRAM_ID),
    createSetAuthorityInstruction(input.mint, input.payer, AuthorityType.MintTokens, null, [], TOKEN_PROGRAM_ID),
  );
  return { transaction, tokenAccount };
}
