import {
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { AccountRole, createNoopSigner, type Address } from "@solana/kit";
import { retryRpcRead } from "./retry";
import {
  getCancelListingInstruction,
  getConcedeInstruction,
  getCreateDuelInstruction,
  getDuelDecoder,
  getDuelDiscriminatorBytes,
  getDuelSize,
  getFinalizeInstruction,
  getJoinDuelInstruction,
  getRaiseInstruction,
  DuelStatus,
} from "./generated";

export const AWAN_PROGRAM_ID = new PublicKey("8vZNXTex9JmPAADsTXVwwfTfVXUjbLBaTtassLD8dqvN");
const SYSTEM_ADDRESS = SystemProgram.programId.toBase58();

export type AuctionRoomStatus = "waiting_for_second_bidder" | "bidding" | "ended" | "expired" | "settled";
export type DuelView = {
  address: string;
  seller: string;
  nftMint: string;
  minPrice: bigint;
  maxPrice: bigint;
  bidderA: string | null;
  bidderB: string | null;
  bidA: bigint;
  bidB: bigint;
  turn: string | null;
  currentBid: bigint;
  nextBidMinimum: bigint;
  durationSeconds: bigint;
  createdAt: bigint;
  endsAt: bigint | null;
  status: AuctionRoomStatus;
  rawStatus: "awaitingBidders" | "open" | "settled";
};

export type AuctionErrorCode =
  | "INVALID_INPUT" | "ROOM_NOT_FOUND" | "ACCOUNT_DECODE_FAILED"
  | "RPC_ERROR" | "MANDATE_REQUIRED" | "MANDATE_INVALID"
  | "APPROVAL_REQUIRED" | "EXECUTION_DISABLED";

export class AwanSdkError extends Error {
  constructor(readonly code: AuctionErrorCode, message: string, readonly details?: unknown) {
    super(message);
    this.name = "AwanSdkError";
  }
  toJSON() { return { code: this.code, message: this.message, details: this.details }; }
}

export function deriveDuelAddress(nftMint: PublicKey, seller: PublicKey, programId = AWAN_PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("duel"), nftMint.toBuffer(), seller.toBuffer()], programId)[0];
}

export function deriveVaultAddress(duel: PublicKey, programId = AWAN_PROGRAM_ID): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from("vault"), duel.toBuffer()], programId)[0];
}

function publicKey(value: string, name: string): PublicKey {
  try { return new PublicKey(value); }
  catch { throw new AwanSdkError("INVALID_INPUT", `${name} must be a valid Solana address.`); }
}

function asWeb3Instruction(instruction: any): TransactionInstruction {
  return new TransactionInstruction({
    programId: new PublicKey(instruction.programAddress),
    keys: instruction.accounts.map(({ address, role }: { address: string; role: AccountRole }) => ({
      pubkey: new PublicKey(address),
      isSigner: role === AccountRole.READONLY_SIGNER || role === AccountRole.WRITABLE_SIGNER,
      isWritable: role === AccountRole.WRITABLE || role === AccountRole.WRITABLE_SIGNER,
    })),
    data: Buffer.from(instruction.data),
  });
}

function tx(instruction: any): Transaction {
  return new Transaction().add(asWeb3Instruction(instruction));
}

function decodeRoom(address: PublicKey, accountOwner: PublicKey, data: Buffer, now: bigint, programId: PublicKey): DuelView {
  if (!accountOwner.equals(programId) || data.length !== getDuelSize() ||
      !Buffer.from(data.subarray(0, 8)).equals(Buffer.from(getDuelDiscriminatorBytes()))) {
    throw new AwanSdkError("ACCOUNT_DECODE_FAILED", `Account ${address.toBase58()} is not a valid Awan auction room.`);
  }
  try {
    const duel = getDuelDecoder().decode(data);
    const rawStatus = duel.status === DuelStatus.AwaitingBidders ? "awaitingBidders" :
      duel.status === DuelStatus.Open ? "open" : "settled";
    const bidderA = duel.bidderA === SYSTEM_ADDRESS ? null : duel.bidderA;
    const bidderB = duel.bidderB === SYSTEM_ADDRESS ? null : duel.bidderB;
    const waitingDeadline = duel.createdAt + duel.durationSeconds;
    const expiredWaiting = rawStatus === "awaitingBidders" && now >= waitingDeadline;
    const ended = rawStatus === "open" && now >= duel.endsAt;
    const currentBid = duel.bidA > duel.bidB ? duel.bidA : duel.bidB;
    return {
      address: address.toBase58(), seller: duel.seller, nftMint: duel.nftMint,
      minPrice: duel.minPrice, maxPrice: duel.maxPrice, bidderA, bidderB,
      bidA: duel.bidA, bidB: duel.bidB,
      turn: rawStatus === "open" ? duel.turn : null,
      currentBid, nextBidMinimum: currentBid > 0n ? currentBid + 1n : duel.minPrice,
      durationSeconds: duel.durationSeconds, createdAt: duel.createdAt,
      endsAt: rawStatus === "open" ? duel.endsAt : null,
      status: expiredWaiting ? "expired" : ended ? "ended" :
        rawStatus === "awaitingBidders" ? "waiting_for_second_bidder" : rawStatus === "open" ? "bidding" : "settled",
      rawStatus,
    };
  } catch (error) {
    if (error instanceof AwanSdkError) throw error;
    throw new AwanSdkError("ACCOUNT_DECODE_FAILED", `Could not decode auction room ${address.toBase58()}.`, String(error));
  }
}

export class AwanClient {
  constructor(readonly connection: Connection, readonly programId = AWAN_PROGRAM_ID) {}

  async getDuel(addressInput: string): Promise<DuelView> {
    const address = publicKey(addressInput, "duel address");
    try {
      const account = await retryRpcRead(() => this.connection.getAccountInfo(address, "confirmed"));
      if (!account) throw new AwanSdkError("ROOM_NOT_FOUND", `No active auction room exists at ${address.toBase58()}.`);
      const slot = await retryRpcRead(() => this.connection.getSlot("confirmed"));
      const now = BigInt(await retryRpcRead(() => this.connection.getBlockTime(slot)) ?? Math.floor(Date.now() / 1000));
      return decodeRoom(address, account.owner, account.data, now, this.programId);
    } catch (error) {
      if (error instanceof AwanSdkError) throw error;
      throw new AwanSdkError("RPC_ERROR", "Could not read the auction room from Solana RPC.", String(error));
    }
  }

  async listDuels(): Promise<DuelView[]> {
    try {
      const slot = await retryRpcRead(() => this.connection.getSlot("confirmed"));
      const now = BigInt(await retryRpcRead(() => this.connection.getBlockTime(slot)) ?? Math.floor(Date.now() / 1000));
      const accounts = await retryRpcRead(() => this.connection.getProgramAccounts(this.programId, {
        commitment: "confirmed", filters: [{ dataSize: getDuelSize() }],
      }));
      return accounts.flatMap(({ pubkey, account }) => {
        try { return [decodeRoom(pubkey, account.owner, account.data, now, this.programId)]; }
        catch { return []; }
      });
    } catch (error) {
      throw new AwanSdkError("RPC_ERROR", "Could not list auction rooms from Solana RPC.", String(error));
    }
  }

  buildCreateListing(input: { seller: string; nftMint: string; minPrice: bigint; maxPrice: bigint; durationSeconds: bigint }): Transaction {
    const seller = publicKey(input.seller, "seller");
    const nftMint = publicKey(input.nftMint, "NFT mint");
    if (input.minPrice <= 0n || input.maxPrice < input.minPrice || input.durationSeconds < 60n || input.durationSeconds > 2_592_000n) {
      throw new AwanSdkError("INVALID_INPUT", "Listing requires a positive minimum, a maximum at least as high as the minimum, and duration from 60 to 2,592,000 seconds.");
    }
    const duel = deriveDuelAddress(nftMint, seller, this.programId);
    const vault = deriveVaultAddress(duel, this.programId);
    return tx(getCreateDuelInstruction({
      seller: createNoopSigner(seller.toBase58() as Address), nftMint: nftMint.toBase58(), duel: duel.toBase58(), vault: vault.toBase58(),
      sellerNftAccount: getAssociatedTokenAddressSync(nftMint, seller).toBase58(),
      vaultNftAccount: getAssociatedTokenAddressSync(nftMint, vault, true).toBase58(),
      tokenProgram: TOKEN_PROGRAM_ID.toBase58(), associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID.toBase58(),
      systemProgram: SystemProgram.programId.toBase58(), minPrice: input.minPrice, maxPrice: input.maxPrice,
      durationSeconds: input.durationSeconds,
    } as never));
  }

  buildJoinDuel(input: { bidder: string; duel: string; openingBid: bigint }): Transaction {
    const bidder = publicKey(input.bidder, "bidder");
    const duel = publicKey(input.duel, "duel address");
    if (input.openingBid <= 0n) throw new AwanSdkError("INVALID_INPUT", "Opening bid must be positive.");
    return tx(getJoinDuelInstruction({ bidder: createNoopSigner(bidder.toBase58() as Address), duel: duel.toBase58(),
      vault: deriveVaultAddress(duel, this.programId).toBase58(), systemProgram: SystemProgram.programId.toBase58(), openingBid: input.openingBid } as never));
  }

  buildRaise(input: { bidder: string; duel: string; newBid: bigint }): Transaction {
    const bidder = publicKey(input.bidder, "bidder");
    const duel = publicKey(input.duel, "duel address");
    if (input.newBid <= 0n) throw new AwanSdkError("INVALID_INPUT", "Bid must be positive.");
    return tx(getRaiseInstruction({ bidder: createNoopSigner(bidder.toBase58() as Address), duel: duel.toBase58(), newBid: input.newBid } as never));
  }

  buildConcede(input: { conceder: string; room: DuelView }): Transaction {
    const conceder = publicKey(input.conceder, "conceder");
    const duelAddress = publicKey(input.room.address, "duel address");
    const winner = input.room.bidderA === conceder.toBase58() ? input.room.bidderB :
      input.room.bidderB === conceder.toBase58() ? input.room.bidderA : null;
    if (!winner || !input.room.bidderA || !input.room.bidderB) throw new AwanSdkError("INVALID_INPUT", "Conceder must be one of the two joined bidders.");
    if (input.room.status !== "bidding") throw new AwanSdkError("INVALID_INPUT", "Concede is available only while bidding is active.");
    if (input.room.turn !== conceder.toBase58()) throw new AwanSdkError("INVALID_INPUT", "Concede is available only on the conceder's turn.");
    return tx(getConcedeInstruction({
      conceder: createNoopSigner(conceder.toBase58() as Address), duel: duelAddress.toBase58(),
      vault: deriveVaultAddress(duelAddress, this.programId).toBase58(), seller: input.room.seller,
      winner, nftMint: input.room.nftMint,
      vaultNftAccount: getAssociatedTokenAddressSync(publicKey(input.room.nftMint, "NFT mint"), deriveVaultAddress(duelAddress, this.programId), true).toBase58(),
      winnerNftAccount: getAssociatedTokenAddressSync(publicKey(input.room.nftMint, "NFT mint"), publicKey(winner, "winner"), true).toBase58(),
      tokenProgram: TOKEN_PROGRAM_ID.toBase58(), associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID.toBase58(),
      systemProgram: SystemProgram.programId.toBase58(),
    } as never));
  }

  buildSettle(input: { caller: string; room: DuelView }): Transaction {
    const caller = publicKey(input.caller, "caller");
    const duel = publicKey(input.room.address, "duel address");
    if (!input.room.bidderA || !input.room.bidderB || input.room.status !== "ended") {
      throw new AwanSdkError("INVALID_INPUT", "Settlement requires an ended room with two bidders.");
    }
    const aWins = input.room.bidA > input.room.bidB;
    const winner = aWins ? input.room.bidderA : input.room.bidderB;
    const loser = aWins ? input.room.bidderB : input.room.bidderA;
    const mint = publicKey(input.room.nftMint, "NFT mint");
    const vault = deriveVaultAddress(duel, this.programId);
    return tx(getFinalizeInstruction({
      caller: createNoopSigner(caller.toBase58() as Address), duel: duel.toBase58(), vault: vault.toBase58(),
      seller: input.room.seller, winner, loser, nftMint: input.room.nftMint,
      vaultNftAccount: getAssociatedTokenAddressSync(mint, vault, true).toBase58(),
      winnerNftAccount: getAssociatedTokenAddressSync(mint, publicKey(winner, "winner"), true).toBase58(),
      tokenProgram: TOKEN_PROGRAM_ID.toBase58(), associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID.toBase58(),
      systemProgram: SystemProgram.programId.toBase58(),
    } as never));
  }

  buildCancelExpired(input: { caller: string; room: DuelView }): Transaction {
    const caller = publicKey(input.caller, "caller");
    const duel = publicKey(input.room.address, "duel address");
    if (input.room.rawStatus !== "awaitingBidders" || input.room.status !== "expired") {
      throw new AwanSdkError("INVALID_INPUT", "Only an expired listing still waiting for bidders can be cancelled.");
    }
    const seller = publicKey(input.room.seller, "seller");
    const mint = publicKey(input.room.nftMint, "NFT mint");
    const vault = deriveVaultAddress(duel, this.programId);
    return tx(getCancelListingInstruction({
      caller: createNoopSigner(caller.toBase58() as Address), duel: duel.toBase58(), seller: seller.toBase58(), vault: vault.toBase58(),
      nftMint: mint.toBase58(), vaultNftAccount: getAssociatedTokenAddressSync(mint, vault, true).toBase58(),
      sellerNftAccount: getAssociatedTokenAddressSync(mint, seller).toBase58(),
      bidderA: input.room.bidderA ?? undefined, tokenProgram: TOKEN_PROGRAM_ID.toBase58(),
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID.toBase58(), systemProgram: SystemProgram.programId.toBase58(),
    } as never));
  }

  async execute(transaction: Transaction, signer: Keypair): Promise<string> {
    try {
      transaction.feePayer = signer.publicKey;
      return await sendAndConfirmTransaction(this.connection, transaction, [signer], { commitment: "confirmed" });
    } catch (error) {
      throw new AwanSdkError("RPC_ERROR", "Transaction execution failed.", String(error));
    }
  }

  async createListing(input: Parameters<AwanClient["buildCreateListing"]>[0], signer: Keypair): Promise<string> {
    if (input.seller !== signer.publicKey.toBase58()) throw new AwanSdkError("INVALID_INPUT", "Listing signer must be the seller.");
    return this.execute(this.buildCreateListing(input), signer);
  }
  async joinDuel(input: Parameters<AwanClient["buildJoinDuel"]>[0], signer: Keypair): Promise<string> {
    if (input.bidder !== signer.publicKey.toBase58()) throw new AwanSdkError("INVALID_INPUT", "Join signer must be the bidder.");
    return this.execute(this.buildJoinDuel(input), signer);
  }
  async raise(input: Parameters<AwanClient["buildRaise"]>[0], signer: Keypair): Promise<string> {
    if (input.bidder !== signer.publicKey.toBase58()) throw new AwanSdkError("INVALID_INPUT", "Raise signer must be the bidder.");
    return this.execute(this.buildRaise(input), signer);
  }
  async concede(input: Parameters<AwanClient["buildConcede"]>[0], signer: Keypair): Promise<string> {
    if (input.conceder !== signer.publicKey.toBase58()) throw new AwanSdkError("INVALID_INPUT", "Concede signer must be the conceder.");
    return this.execute(this.buildConcede(input), signer);
  }
  async settle(input: Parameters<AwanClient["buildSettle"]>[0], signer: Keypair): Promise<string> {
    if (input.caller !== signer.publicKey.toBase58()) throw new AwanSdkError("INVALID_INPUT", "Settlement signer must be the caller.");
    return this.execute(this.buildSettle(input), signer);
  }
  async cancelExpired(input: Parameters<AwanClient["buildCancelExpired"]>[0], signer: Keypair): Promise<string> {
    if (input.caller !== signer.publicKey.toBase58()) throw new AwanSdkError("INVALID_INPUT", "Cancellation signer must be the caller.");
    return this.execute(this.buildCancelExpired(input), signer);
  }
}

export type AgentMandate = { id: string; agent: string; duel: string; cluster: "devnet" | "localnet"; maxBid: bigint; perRaiseLimit: bigint; expiresAt: number; revoked: boolean };
export type BidProposal = { action: "raise" | "hold" | "none"; amount?: bigint; reasons: string[] };

export function proposeBid(room: DuelView, mandate: AgentMandate, minIncrement: bigint, nowSeconds = Math.floor(Date.now() / 1000)): BidProposal {
  if (mandate.revoked || mandate.expiresAt <= nowSeconds) return { action: "none", reasons: ["Mandate is revoked or expired."] };
  if (mandate.duel !== room.address) return { action: "none", reasons: ["Mandate is for a different auction room."] };
  if (room.status !== "bidding") return { action: "none", reasons: ["Auction is not accepting bids."] };
  if (room.turn !== mandate.agent) return { action: "hold", reasons: ["It is not the agent's turn."] };
  if (minIncrement <= 0n) throw new AwanSdkError("INVALID_INPUT", "Minimum increment must be positive.");
  const amount = room.currentBid + minIncrement;
  const cap = mandate.maxBid < room.maxPrice ? mandate.maxBid : room.maxPrice;
  if (amount > cap || amount - room.currentBid > mandate.perRaiseLimit) return { action: "hold", reasons: ["The next valid raise exceeds the active mandate limits."] };
  return { action: "raise", amount, reasons: ["It is the agent's turn and the next raise is within the mandate caps."] };
}
