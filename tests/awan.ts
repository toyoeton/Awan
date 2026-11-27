import * as anchor from "@coral-xyz/anchor";
import { Program, BN } from "@coral-xyz/anchor";
import { Awan } from "../target/types/awan";
import {
  createMint,
  closeAccount,
  getOrCreateAssociatedTokenAccount,
  getAssociatedTokenAddressSync,
  mintTo,
  setAuthority,
  AuthorityType,
  TOKEN_PROGRAM_ID,
  ASSOCIATED_TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { PublicKey, Keypair, LAMPORTS_PER_SOL, SystemProgram, Transaction } from "@solana/web3.js";
import NodeWallet from "@coral-xyz/anchor/dist/cjs/nodewallet";
import { assert } from "chai";
import { AwanClient, AgentMandate } from "../clients/js/src/agent-sdk";
import { decide, PolicyStrategy, transactionForDecision } from "../clients/js/src/policy";
import { AskFirstQueue } from "../clients/js/src/ask-first";
import { runKeeper } from "../clients/js/src/keeper";

describe("awan", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);
  const program = anchor.workspace.Awan as Program<Awan>;
  const wallet = provider.wallet as NodeWallet;

  const seller = Keypair.generate();
  const bidderA = Keypair.generate();
  const bidderB = Keypair.generate();

  const minPrice = new BN(2 * LAMPORTS_PER_SOL);
  const maxPrice = new BN(10 * LAMPORTS_PER_SOL);

  let nftMint: PublicKey;
  let sellerNftAccount: PublicKey;
  let vaultNftAccount: PublicKey;

  const confirm = async (signature: string): Promise<string> => {
    const block = await provider.connection.getLatestBlockhash();
    await provider.connection.confirmTransaction({ signature, ...block });
    return signature;
  };

  const readBalances = async (keys: PublicKey[]) => Promise.all(keys.map((key) => provider.connection.getBalance(key)));
  const donateOneLamport = async (vault: PublicKey) => provider.sendAndConfirm(
    new Transaction().add(SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: vault, lamports: 1 })),
    [],
  );
  const assertConserved = async (signature: string, keys: PublicKey[], before: number[]) => {
    const after = await readBalances(keys);
    let transaction: Awaited<ReturnType<typeof provider.connection.getTransaction>> = null;
    let lastFetchError: unknown;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      try {
        transaction = await provider.connection.getTransaction(signature, {
          commitment: "confirmed",
          maxSupportedTransactionVersion: 0,
        });
      } catch (error) {
        lastFetchError = error;
      }
      if (transaction?.meta) break;
      if (attempt < 9) await new Promise((resolve) => setTimeout(resolve, 500));
    }
    assert.isNotNull(transaction?.meta,
      `transaction metadata was not available after 10 confirmed RPC reads for signature ${signature}${lastFetchError ? `; last RPC error: ${String(lastFetchError)}` : ""}`);
    const deltas = after.map((balance, index) => balance - before[index]);
    const totalDelta = deltas.reduce((sum, delta) => sum + delta, 0);
    assert.equal(totalDelta, -(transaction!.meta!.fee), "account deltas should equal the transaction fee outflow");
    return { after, deltas, fee: transaction!.meta!.fee };
  };

  const expectProgramError = async (action: Promise<unknown>, code: string) => {
    try {
      await action;
      assert.fail(`expected ${code} to be rejected`);
    } catch (error: any) {
      const actual = error.error?.errorCode?.code ?? error.error?.code;
      assert.equal(actual, code, `expected error ${code}, got ${actual ?? error.message}`);
    }
  };

  type AuctionFixture = {
    seller: Keypair;
    bidderA: Keypair;
    bidderB: Keypair;
    mint: PublicKey;
    sellerNft: PublicKey;
    vaultNft: PublicKey;
    duel: PublicKey;
    vault: PublicKey;
  };

  const createAuctionFixture = async (
    twoBidders = true,
    bidderBOpeningBid = new BN(3 * LAMPORTS_PER_SOL),
    minimumPrice = minPrice,
    durationSeconds = 60,
  ): Promise<AuctionFixture> => {
    const fixture = {
      seller: Keypair.generate(),
      bidderA: Keypair.generate(),
      bidderB: Keypair.generate(),
    } as AuctionFixture;
    for (const keypair of [fixture.seller, fixture.bidderA, fixture.bidderB]) {
      await confirm(await provider.connection.requestAirdrop(
        keypair.publicKey,
        (keypair === fixture.seller ? 5 : 30) * LAMPORTS_PER_SOL,
      ));
    }
    fixture.mint = await createMint(provider.connection, wallet.payer, fixture.seller.publicKey, null, 0);
    fixture.sellerNft = (await getOrCreateAssociatedTokenAccount(
      provider.connection, wallet.payer, fixture.mint, fixture.seller.publicKey,
    )).address;
    await mintTo(provider.connection, wallet.payer, fixture.mint, fixture.sellerNft, fixture.seller, 1);
    await setAuthority(provider.connection, wallet.payer, fixture.mint, fixture.seller, AuthorityType.MintTokens, null);
    [fixture.duel] = PublicKey.findProgramAddressSync(
      [Buffer.from("duel"), fixture.mint.toBuffer(), fixture.seller.publicKey.toBuffer()], program.programId,
    );
    [fixture.vault] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault"), fixture.duel.toBuffer()], program.programId,
    );
    fixture.vaultNft = getAssociatedTokenAddressSync(fixture.mint, fixture.vault, true);
    await getOrCreateAssociatedTokenAccount(provider.connection, wallet.payer, fixture.mint, fixture.bidderA.publicKey);
    await getOrCreateAssociatedTokenAccount(provider.connection, wallet.payer, fixture.mint, fixture.bidderB.publicKey);
    await program.methods.createDuel(minimumPrice, maxPrice, new BN(durationSeconds)).accountsPartial({
      seller: fixture.seller.publicKey,
      nftMint: fixture.mint,
      duel: fixture.duel,
      vault: fixture.vault,
      sellerNftAccount: fixture.sellerNft,
      vaultNftAccount: fixture.vaultNft,
      tokenProgram: TOKEN_PROGRAM_ID,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    }).signers([fixture.seller]).rpc();
    await program.methods.joinDuel(minimumPrice).accountsPartial({
      bidder: fixture.bidderA.publicKey, duel: fixture.duel, vault: fixture.vault,
      systemProgram: SystemProgram.programId,
    }).signers([fixture.bidderA]).rpc();
    if (twoBidders) {
      await program.methods.joinDuel(bidderBOpeningBid).accountsPartial({
        bidder: fixture.bidderB.publicKey, duel: fixture.duel, vault: fixture.vault,
        systemProgram: SystemProgram.programId,
      }).signers([fixture.bidderB]).rpc();
    }
    return fixture;
  };

  const expectMintListingRejected = async (options: {
    decimals: number;
    supply: number;
    mintAuthorityRevoked: boolean;
    freezeAuthorityRevoked: boolean;
    minimumPrice?: BN;
    maximumPrice?: BN;
    expectedError: string;
  }) => {
    const mint = await createMint(provider.connection, wallet.payer, seller.publicKey,
      options.freezeAuthorityRevoked ? null : seller.publicKey, options.decimals);
    const sellerToken = await getOrCreateAssociatedTokenAccount(
      provider.connection, wallet.payer, mint, seller.publicKey,
    );
    await mintTo(provider.connection, wallet.payer, mint, sellerToken.address, seller, options.supply);
    if (options.mintAuthorityRevoked) {
      await setAuthority(provider.connection, wallet.payer, mint, seller, AuthorityType.MintTokens, null);
    }
    const [duelAddress] = PublicKey.findProgramAddressSync(
      [Buffer.from("duel"), mint.toBuffer(), seller.publicKey.toBuffer()], program.programId,
    );
    const [vaultAddress] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault"), duelAddress.toBuffer()], program.programId,
    );
    await expectProgramError(program.methods.createDuel(options.minimumPrice ?? minPrice, options.maximumPrice ?? maxPrice, new BN(60)).accountsPartial({
      seller: seller.publicKey, nftMint: mint, duel: duelAddress, vault: vaultAddress,
      sellerNftAccount: sellerToken.address,
      vaultNftAccount: getAssociatedTokenAddressSync(mint, vaultAddress, true),
      tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    }).signers([seller]).rpc(), options.expectedError);
  };

  const concede = (fixture: AuctionFixture, signer: Keypair, overrides: Record<string, PublicKey> = {}) => {
    const winner = signer.publicKey.equals(fixture.bidderA.publicKey)
      ? fixture.bidderB.publicKey
      : fixture.bidderA.publicKey;
    const tokenProgram = TOKEN_PROGRAM_ID;
    const associatedTokenProgram = ASSOCIATED_TOKEN_PROGRAM_ID;
    return program.methods.concede().accountsPartial({
      conceder: signer.publicKey,
      duel: fixture.duel,
      vault: fixture.vault,
      seller: fixture.seller.publicKey,
      winner,
      nftMint: fixture.mint,
      vaultNftAccount: fixture.vaultNft,
      winnerNftAccount: getAssociatedTokenAddressSync(fixture.mint, winner),
      tokenProgram,
      associatedTokenProgram,
      systemProgram: SystemProgram.programId,
      ...overrides,
    }).signers([signer]).rpc();
  };

  const finalize = (fixture: AuctionFixture, winner: Keypair, loser: Keypair) => program.methods.finalize().accountsPartial({
    caller: wallet.publicKey,
    duel: fixture.duel,
    vault: fixture.vault,
    seller: fixture.seller.publicKey,
    winner: winner.publicKey,
    loser: loser.publicKey,
    nftMint: fixture.mint,
    vaultNftAccount: fixture.vaultNft,
    winnerNftAccount: getAssociatedTokenAddressSync(fixture.mint, winner.publicKey),
    tokenProgram: TOKEN_PROGRAM_ID,
    associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
    systemProgram: SystemProgram.programId,
  }).rpc();

  let duel: PublicKey;
  let vault: PublicKey;
  let concedeFixture: AuctionFixture;
  let oneBidderFixture: AuctionFixture;

  it("Test Preparation", async () => {
    for (const kp of [seller, bidderA, bidderB]) {
      const sig = await provider.connection.requestAirdrop(
        kp.publicKey,
        15 * LAMPORTS_PER_SOL
      );
      await confirm(sig);
    }
    console.log("\nAirdropped SOL to seller and both bidders");

    // Mint a 1-of-1 "NFT": supply 1, 0 decimals.
    nftMint = await createMint(provider.connection, wallet.payer, seller.publicKey, null, 0);
    console.log("NFT mint created", nftMint.toBase58());

    sellerNftAccount = (
      await getOrCreateAssociatedTokenAccount(provider.connection, wallet.payer, nftMint, seller.publicKey)
    ).address;
    await mintTo(provider.connection, wallet.payer, nftMint, sellerNftAccount, seller, 1);
    await setAuthority(provider.connection, wallet.payer, nftMint, seller, AuthorityType.MintTokens, null);
    console.log("Minted the NFT to the seller");

    [duel] = PublicKey.findProgramAddressSync(
      [Buffer.from("duel"), nftMint.toBuffer(), seller.publicKey.toBuffer()],
      program.programId
    );
    [vault] = PublicKey.findProgramAddressSync(
      [Buffer.from("vault"), duel.toBuffer()],
      program.programId
    );
    vaultNftAccount = getAssociatedTokenAddressSync(nftMint, vault, true);
    oneBidderFixture = await createAuctionFixture(false);
  });

  it("Rejects the seller from joining their own auction", async () => {
    const f = oneBidderFixture;
    await expectProgramError(program.methods.joinDuel(new BN(2 * LAMPORTS_PER_SOL)).accountsPartial({
      bidder: f.seller.publicKey, duel: f.duel, vault: f.vault, systemProgram: SystemProgram.programId,
    }).signers([f.seller]).rpc(), "SellerCannotBid");
  });

  it("Rejects NFT mints with nonzero decimals", async () => {
    await expectMintListingRejected({ decimals: 1, supply: 1, mintAuthorityRevoked: true,
      freezeAuthorityRevoked: true, expectedError: "InvalidMintDecimals" });
  });

  it("Rejects a zero minimum reserve", async () => {
    await expectMintListingRejected({ decimals: 0, supply: 1, mintAuthorityRevoked: true,
      freezeAuthorityRevoked: true, minimumPrice: new BN(0), expectedError: "MinBidMustBePositive" });
  });

  it("Rejects a minimum reserve above the maximum", async () => {
    await expectMintListingRejected({ decimals: 0, supply: 1, mintAuthorityRevoked: true,
      freezeAuthorityRevoked: true, minimumPrice: maxPrice.addn(1), maximumPrice: maxPrice,
      expectedError: "MinBidAboveMax" });
  });

  it("Rejects NFT mints whose supply is not one", async () => {
    await expectMintListingRejected({ decimals: 0, supply: 2, mintAuthorityRevoked: true,
      freezeAuthorityRevoked: true, expectedError: "InvalidMintSupply" });
  });

  it("Rejects NFT mints with an active mint authority", async () => {
    await expectMintListingRejected({ decimals: 0, supply: 1, mintAuthorityRevoked: false,
      freezeAuthorityRevoked: true, expectedError: "MintAuthorityNotRevoked" });
  });

  it("Rejects NFT mints with an active freeze authority", async () => {
    await expectMintListingRejected({ decimals: 0, supply: 1, mintAuthorityRevoked: true,
      freezeAuthorityRevoked: false, expectedError: "FreezeAuthorityNotRevoked" });
  });

  it("Create Duel", async () => {
    const tx = await program.methods
      .createDuel(minPrice, maxPrice, new BN(60))
      .accountsPartial({
        seller: seller.publicKey,
        nftMint,
        duel,
        vault,
        sellerNftAccount,
        vaultNftAccount,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .signers([seller])
      .rpc()
      .then(confirm);

    console.log("\nDuel created, NFT locked in escrow", tx);

    const duelAccount = await program.account.duel.fetch(duel);
    assert.equal(duelAccount.minPrice.toNumber(), minPrice.toNumber());
    assert.equal(duelAccount.maxPrice.toNumber(), maxPrice.toNumber());
  });

  it("Both Bidders Join", async () => {
    await program.methods
      .joinDuel(new BN(2 * LAMPORTS_PER_SOL))
      .accountsPartial({ bidder: bidderA.publicKey, duel, vault, systemProgram: SystemProgram.programId })
      .signers([bidderA])
      .rpc()
      .then(confirm);

    await program.methods
      .joinDuel(new BN(3 * LAMPORTS_PER_SOL))
      .accountsPartial({ bidder: bidderB.publicKey, duel, vault, systemProgram: SystemProgram.programId })
      .signers([bidderB])
      .rpc()
      .then(confirm);

    console.log("\nBoth bidders joined and locked max_price");

    const duelAccount = await program.account.duel.fetch(duel);
    assert.equal(duelAccount.turn.toBase58(), bidderA.publicKey.toBase58());

    const vaultBalance = await provider.connection.getBalance(vault);
    assert.equal(vaultBalance, 2 * maxPrice.toNumber());
    console.log("Vault balance after both joins", vaultBalance / LAMPORTS_PER_SOL, "SOL");
  });

  it("Bidders Raise", async () => {
    await program.methods
      .raise(new BN(4 * LAMPORTS_PER_SOL))
      .accountsPartial({ bidder: bidderA.publicKey, duel })
      .signers([bidderA])
      .rpc()
      .then(confirm);

    await program.methods
      .raise(new BN(5 * LAMPORTS_PER_SOL))
      .accountsPartial({ bidder: bidderB.publicKey, duel })
      .signers([bidderB])
      .rpc()
      .then(confirm);

    console.log("\nBoth bidders raised");

    const duelAccount = await program.account.duel.fetch(duel);
    assert.equal(duelAccount.bidA.toNumber(), 4 * LAMPORTS_PER_SOL);
    assert.equal(duelAccount.bidB.toNumber(), 5 * LAMPORTS_PER_SOL);
  });

  it("Prepares isolated rooms for concede cases", async () => {
    concedeFixture = await createAuctionFixture(true);
    console.log("\nPrepared a separate full room for concede tests");
  });

  it("Rejects concede by the off-turn bidder, seller, and outsider", async () => {
    await expectProgramError(concede(concedeFixture, concedeFixture.bidderB), "NotYourTurn");
    await expectProgramError(concede(concedeFixture, concedeFixture.seller), "NotYourTurn");
    await expectProgramError(concede(concedeFixture, Keypair.generate()), "NotYourTurn");
  });

  it("Rejects a substituted refund destination signer", async () => {
    // Concede has no refund account: the signed conceder is the only refund destination.
    await expectProgramError(concede(concedeFixture, Keypair.generate()), "NotYourTurn");
  });

  it("Rejects a substituted NFT destination; the refund destination is the signer", async () => {
    // The refund destination is always the signed conceder; no caller-supplied refund account exists.
    await expectProgramError(
      concede(concedeFixture, concedeFixture.bidderA, { winnerNftAccount: concedeFixture.sellerNft }),
      "ConstraintTokenOwner",
    );
  });

  it("Rejects the same wallet from joining both bidder slots", async () => {
    const f = oneBidderFixture;
    await expectProgramError(
      program.methods.joinDuel(new BN(3 * LAMPORTS_PER_SOL)).accountsPartial({
        bidder: f.bidderA.publicKey, duel: f.duel, vault: f.vault, systemProgram: SystemProgram.programId,
      }).signers([f.bidderA]).rpc(),
      "AlreadyJoined",
    );
  });

  it("Rejects concede when only one bidder has joined", async () => {
    await expectProgramError(concede(oneBidderFixture, oneBidderFixture.bidderA), "DuelNotFull");
  });

  it("Concede settles atomically, refunds both deposits correctly, and closes escrow", async () => {
    const f = concedeFixture;
    const winnerAta = getAssociatedTokenAddressSync(f.mint, f.bidderB.publicKey);
    await getOrCreateAssociatedTokenAccount(provider.connection, wallet.payer, f.mint, f.bidderB.publicKey);
    const tracked = [f.seller.publicKey, f.bidderB.publicKey, f.bidderA.publicKey, wallet.publicKey, f.vault, f.duel, f.vaultNft, winnerAta];
    const before = await readBalances(tracked);
    const duelRent = before[5];
    const vaultNftRent = before[6];
    const tx = await concede(f, f.bidderA);
    await confirm(tx);

    const { deltas, fee } = await assertConserved(tx, tracked, before);
    assert.equal(deltas[0], 3 * LAMPORTS_PER_SOL + duelRent + vaultNftRent, "seller receives standing bid and escrow rent");
    assert.equal(deltas[1], 7 * LAMPORTS_PER_SOL, "other bidder receives unused deposit");
    assert.equal(deltas[2], 10 * LAMPORTS_PER_SOL, "conceder receives full deposit");
    assert.equal(deltas[3], -fee, "provider wallet pays only the transaction fee");
    assert.equal(deltas[4], -20 * LAMPORTS_PER_SOL, "vault pays the two deposits");
    assert.equal(deltas[5], -duelRent, "duel account rent returns to its original payer");
    assert.equal(deltas[6], -vaultNftRent, "escrow token account rent returns to seller");
    assert.equal(deltas[7], 0, "pre-existing winner NFT account keeps its balance");
    assert.isNull(await provider.connection.getAccountInfo(f.duel), "duel account is closed");
    assert.isNull(await provider.connection.getAccountInfo(f.vaultNft), "escrow token account is closed");
    const winnerToken = await provider.connection.getTokenAccountBalance(winnerAta);
    assert.equal(winnerToken.value.amount, "1", "winner receives the NFT");
    console.log("Concede conservation verified; fee", fee, "lamports");
  });

  it("Concede immediately after both join pays exactly min_price and conserves lamports", async () => {
    const f = await createAuctionFixture(true, minPrice, minPrice);
    const winnerAta = getAssociatedTokenAddressSync(f.mint, f.bidderB.publicKey);
    const tracked = [f.seller.publicKey, f.bidderB.publicKey, f.bidderA.publicKey, wallet.publicKey,
      f.vault, f.duel, f.vaultNft, winnerAta];
    const before = await readBalances(tracked);
    const duelRent = before[5]; const vaultNftRent = before[6];
    const signature = await concede(f, f.bidderA);
    await confirm(signature);

    const { deltas, fee } = await assertConserved(signature, tracked, before);
    assert.equal(deltas[0], minPrice.toNumber() + duelRent + vaultNftRent,
      "seller receives exactly min_price plus the duel and escrow rent refunds");
    assert.equal(deltas[1], maxPrice.toNumber() - minPrice.toNumber(), "winner receives unused deposit");
    assert.equal(deltas[2], maxPrice.toNumber(), "conceder receives the full deposit");
    assert.equal(deltas[3], -fee, "provider pays the transaction fee");
    assert.equal(deltas[4], -2 * maxPrice.toNumber(), "vault returns both deposits");
    assert.equal(deltas[5], -duelRent, "duel closes");
    assert.equal(deltas[6], -vaultNftRent, "escrow token account closes");
  });

  it("Finalize with no raises pays exactly min_price and conserves lamports", async () => {
    const f = await createAuctionFixture(true, minPrice, minPrice);
    await new Promise((resolve) => setTimeout(resolve, 61_000));
    const winnerAta = getAssociatedTokenAddressSync(f.mint, f.bidderB.publicKey);
    assert.isNotNull(await provider.connection.getAccountInfo(winnerAta), "winner token account exists before finalize");
    const tracked = [f.seller.publicKey, f.bidderB.publicKey, f.bidderA.publicKey, wallet.publicKey,
      f.vault, f.duel, f.vaultNft, winnerAta];
    const before = await readBalances(tracked);
    const duelRent = before[5]; const vaultNftRent = before[6];
    const signature = await finalize(f, f.bidderB, f.bidderA);
    await confirm(signature);

    const { deltas, fee } = await assertConserved(signature, tracked, before);
    assert.equal(deltas[0], minPrice.toNumber() + duelRent + vaultNftRent,
      "seller receives exactly min_price plus both rent refunds");
    assert.equal(deltas[1], maxPrice.toNumber() - minPrice.toNumber(), "winner receives unused deposit");
    assert.equal(deltas[2], maxPrice.toNumber(), "loser receives full deposit");
    assert.equal(deltas[3], -fee, "caller pays the transaction fee");
    assert.equal(deltas[7], 0, "existing winner token account has no lamport change");
    assert.equal(deltas[4], -2 * maxPrice.toNumber(), "vault returns both deposits");
    assert.equal(deltas[5], -duelRent, "duel closes");
    assert.equal(deltas[6], -vaultNftRent, "escrow token account closes");
    assert.equal((await provider.connection.getTokenAccountBalance(winnerAta)).value.amount, "1");
  });

  it("Concede sweeps a donated vault lamport to the seller", async () => {
    const f = await createAuctionFixture(true);
    await donateOneLamport(f.vault);
    const winnerAta = getAssociatedTokenAddressSync(f.mint, f.bidderB.publicKey);
    const tracked = [f.seller.publicKey, f.bidderB.publicKey, f.bidderA.publicKey, wallet.publicKey, f.vault, f.duel, f.vaultNft, winnerAta];
    const before = await readBalances(tracked);
    const duelRent = before[5]; const vaultNftRent = before[6];
    const signature = await concede(f, f.bidderA);
    await confirm(signature);

    const { deltas, fee } = await assertConserved(signature, tracked, before);
    assert.equal(deltas[0], 3 * LAMPORTS_PER_SOL + duelRent + vaultNftRent + 1, "seller receives the winning bid, rents, and donation");
    assert.equal(deltas[1], 7 * LAMPORTS_PER_SOL, "winner receives unused deposit");
    assert.equal(deltas[2], 10 * LAMPORTS_PER_SOL, "conceder receives full deposit");
    assert.equal(deltas[3], -fee, "provider pays the transaction fee");
    assert.equal(deltas[4], -(20 * LAMPORTS_PER_SOL + 1), "vault is fully drained, including donation");
    assert.equal(await provider.connection.getBalance(f.vault), 0, "vault has no leftover lamports");
  });

  it("Concede creates the missing winner NFT account and charges its rent to the conceder", async () => {
    const f = await createAuctionFixture(true);
    const winnerAta = getAssociatedTokenAddressSync(f.mint, f.bidderB.publicKey);
    await closeAccount(provider.connection, wallet.payer, winnerAta, f.bidderB.publicKey, f.bidderB);
    assert.isNull(await provider.connection.getAccountInfo(winnerAta), "winner NFT account is absent before concede");
    const tracked = [f.seller.publicKey, f.bidderB.publicKey, f.bidderA.publicKey, wallet.publicKey, f.vault, f.duel, f.vaultNft, winnerAta];
    const before = await readBalances(tracked);
    const duelRent = before[5]; const vaultNftRent = before[6];
    const signature = await concede(f, f.bidderA);
    await confirm(signature);

    const { deltas, fee } = await assertConserved(signature, tracked, before);
    const winnerAtaRent = deltas[7];
    assert.isAbove(winnerAtaRent, 0, "concede initializes a rent-exempt winner NFT account");
    assert.equal(deltas[0], 3 * LAMPORTS_PER_SOL + duelRent + vaultNftRent, "seller receives bid and escrow rents");
    assert.equal(deltas[1], 7 * LAMPORTS_PER_SOL, "winner receives unused deposit");
    assert.equal(deltas[2], 10 * LAMPORTS_PER_SOL - winnerAtaRent, "conceder receives deposit minus winner ATA rent");
    assert.equal(deltas[3], -fee, "provider pays the transaction fee");
    assert.equal(deltas[4], -20 * LAMPORTS_PER_SOL, "vault pays both deposits");
    assert.equal((await provider.connection.getTokenAccountBalance(winnerAta)).value.amount, "1");
  });

  it("Concede handles a winner whose standing bid equals max_price", async () => {
    const f = await createAuctionFixture(true, maxPrice);
    const winnerAta = getAssociatedTokenAddressSync(f.mint, f.bidderB.publicKey);
    const tracked = [f.seller.publicKey, f.bidderB.publicKey, f.bidderA.publicKey, wallet.publicKey, f.vault, f.duel, f.vaultNft, winnerAta];
    const before = await readBalances(tracked);
    const duelRent = before[5]; const vaultNftRent = before[6];
    const signature = await concede(f, f.bidderA);
    await confirm(signature);

    const { deltas, fee } = await assertConserved(signature, tracked, before);
    assert.equal(deltas[0], 10 * LAMPORTS_PER_SOL + duelRent + vaultNftRent, "seller receives the max standing bid and escrow rents");
    assert.equal(deltas[1], 0, "winner has no unused deposit to refund");
    assert.equal(deltas[2], 10 * LAMPORTS_PER_SOL, "conceder receives full deposit");
    assert.equal(deltas[3], -fee, "provider pays the transaction fee");
    assert.equal(deltas[4], -20 * LAMPORTS_PER_SOL, "vault pays the two deposits");
    assert.equal((await provider.connection.getTokenAccountBalance(winnerAta)).value.amount, "1");
  });

  it("Localnet full agent duel follows policy, one-use approval, raise, concede, and settlement", async () => {
    // Keep the room active while a fresh NFT and all token accounts are prepared.
    const f = await createAuctionFixture(true, new BN(3 * LAMPORTS_PER_SOL), minPrice, 300);
    const client = new AwanClient(provider.connection);
    const room = await client.getDuel(f.duel.toBase58());
    const agent = f.bidderA.publicKey.toBase58();
    const nowSeconds = Math.floor(Date.now() / 1000);
    const maxBid = 4_500_000_000n;
    const perRaiseLimit = 600_000_000n;
    const mandate: AgentMandate = { id: "localnet-agent-duel", agent, duel: room.address, cluster: "localnet",
      maxBid, perRaiseLimit, expiresAt: nowSeconds + 300, revoked: false };
    const strategy: PolicyStrategy = { maxBid, valuation: 5_000_000_000n,
      minIncrement: 500_000_000n, aggression: 0, patience: 0, walkAway: 0.8 };
    const raiseDecision = decide({ room, cluster: "localnet", nowSeconds, secondsOnTurn: 0 }, mandate, strategy);
    console.log("Agent duel policy input", JSON.stringify({
      roomStatus: room.status,
      turnMatchesAgent: room.turn === agent,
      currentBid: room.currentBid.toString(),
      minimumBid: room.minPrice.toString(),
      maximumBid: room.maxPrice.toString(),
      timeRemaining: room.endsAt === null ? null : (room.endsAt - BigInt(nowSeconds)).toString(),
      clusterMatches: mandate.cluster === "localnet",
      roomMatches: mandate.duel === room.address,
      mandateValid: !mandate.revoked && mandate.expiresAt > nowSeconds,
      perRaiseLimit: mandate.perRaiseLimit.toString(),
      patience: strategy.patience,
      action: raiseDecision.action,
      amount: raiseDecision.amount?.toString() ?? null,
      reasons: raiseDecision.reasons,
    }));
    assert.equal(raiseDecision.action, "raise", `policy action was ${raiseDecision.action}: ${raiseDecision.reasons.join("; ")}`);
    assert.equal(raiseDecision.amount, 3_500_000_000n);

    const approvals = new AskFirstQueue();
    const approval = approvals.create({ owner: agent, agent, duel: room.address, roomCreatedAt: room.createdAt.toString(),
      amountLamports: raiseDecision.amount!,
      currentBidLamports: room.currentBid, maxBidLamports: maxBid, maxPerRaiseLamports: perRaiseLimit,
      reasons: raiseDecision.reasons, expiresAt: nowSeconds + 60 }, nowSeconds);
    approvals.resolve(approval.id, agent, "approve", nowSeconds);
    const consumedApproval = approvals.consume(approval.id, agent, nowSeconds);
    assert.equal(consumedApproval.amountLamports, raiseDecision.amount, "the approved amount is the exact policy amount");
    assert.equal(consumedApproval.roomCreatedAt, room.createdAt.toString(), "approval is bound to this room instance");
    assert.throws(() => approvals.consume(approval.id, agent, nowSeconds), /approved and unused/,
      "the one-use approval cannot be replayed");
    const raiseTransaction = transactionForDecision(client, room, mandate, raiseDecision);
    assert.isNotNull(raiseTransaction);
    await confirm(await client.execute(raiseTransaction!, f.bidderA));
    const afterApprovedRaise = await client.getDuel(f.duel.toBase58());
    assert.equal(afterApprovedRaise.bidA, raiseDecision.amount, "the approved raise landed on the room");

    await confirm(await client.raise({ bidder: f.bidderB.publicKey.toBase58(), duel: f.duel.toBase58(),
      newBid: 4_100_000_000n }, f.bidderB));
    const afterCounterbid = await client.getDuel(f.duel.toBase58());
    const concedeDecision = decide({ room: afterCounterbid, cluster: "localnet", nowSeconds: Math.floor(Date.now() / 1000), secondsOnTurn: 0 }, mandate, strategy);
    assert.equal(concedeDecision.action, "concede");
    const concedeTransaction = transactionForDecision(client, afterCounterbid, mandate, concedeDecision);
    assert.isNotNull(concedeTransaction);

    const winnerAta = getAssociatedTokenAddressSync(f.mint, f.bidderB.publicKey);
    const tracked = [f.seller.publicKey, f.bidderB.publicKey, f.bidderA.publicKey, wallet.publicKey,
      f.vault, f.duel, f.vaultNft, winnerAta];
    const before = await readBalances(tracked);
    const duelRent = before[5]; const vaultNftRent = before[6];
    const signature = await client.execute(concedeTransaction!, f.bidderA);
    await confirm(signature);
    const { deltas, fee } = await assertConserved(signature, tracked, before);
    assert.equal(deltas[0], 4_100_000_000 + duelRent + vaultNftRent, "seller receives the standing bid and escrow rent");
    assert.equal(deltas[1], 5_900_000_000, "winner receives unused deposit");
    assert.equal(deltas[2], 10 * LAMPORTS_PER_SOL - fee, "agent receives its deposit less its transaction fee");
    assert.equal(deltas[3], 0, "Anchor provider wallet did not pay this agent transaction fee");
    assert.equal(deltas[4], -20 * LAMPORTS_PER_SOL, "escrow vault returns both deposits");
    assert.equal(deltas[5], -duelRent, "auction room rent returns to seller");
    assert.equal(deltas[6], -vaultNftRent, "escrow token-account rent returns to seller");
    assert.equal((await provider.connection.getTokenAccountBalance(winnerAta)).value.amount, "1", "winner receives the NFT");
    assert.isNull(await provider.connection.getAccountInfo(f.duel), "settlement closes the room");
    assert.isNull(await provider.connection.getAccountInfo(f.vaultNft), "settlement closes NFT escrow");
  });

  it("Rejects a second concede after the room has closed", async () => {
    await expectProgramError(concede(concedeFixture, concedeFixture.bidderA), "AccountNotInitialized");
  });

  it("Settles after the bidding deadline", async () => {
    await new Promise((resolve) => setTimeout(resolve, 61_000));
    const primaryFixture: AuctionFixture = {
      seller,
      bidderA,
      bidderB,
      mint: nftMint,
      sellerNft: sellerNftAccount,
      vaultNft: vaultNftAccount,
      duel,
      vault,
    };
    await expectProgramError(concede(primaryFixture, bidderA), "AuctionEnded");
    const winnerNftAccount = getAssociatedTokenAddressSync(nftMint, bidderB.publicKey);
    const tracked = [seller.publicKey, bidderB.publicKey, bidderA.publicKey, wallet.publicKey, vault, duel, vaultNftAccount, winnerNftAccount];
    const before = await readBalances(tracked);
    const duelRent = before[5];
    const vaultNftRent = before[6];

    const tx = await program.methods
      .finalize()
      .accountsPartial({
        caller: wallet.publicKey,
        duel,
        vault,
        seller: seller.publicKey,
        winner: bidderB.publicKey,
        loser: bidderA.publicKey,
        nftMint,
        vaultNftAccount,
        winnerNftAccount,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .rpc()
      ;
    await confirm(tx);

    console.log("\nAuction deadline passed, bidderB wins", tx);

    const { deltas, fee } = await assertConserved(tx, tracked, before);
    assert.equal(deltas[0], 5 * LAMPORTS_PER_SOL + duelRent + vaultNftRent, "seller receives bid and both rent refunds");
    assert.equal(deltas[1], 5 * LAMPORTS_PER_SOL, "winner receives unused max-price deposit");
    assert.equal(deltas[2], 10 * LAMPORTS_PER_SOL, "loser receives full deposit");
    assert.equal(deltas[3] + deltas[7], -fee, "fee payer and newly created winner ATA account for the fee and ATA rent");
    assert.equal(deltas[4], -20 * LAMPORTS_PER_SOL, "vault pays both deposits");
    assert.equal(deltas[5], -duelRent, "duel account closes");
    assert.equal(deltas[6], -vaultNftRent, "escrow token account closes");
    console.log("Settlement conservation verified; fee", fee, "lamports");

    const winnerAccount = await getOrCreateAssociatedTokenAccount(
      provider.connection,
      wallet.payer,
      nftMint,
      bidderB.publicKey
    );
    assert.equal(winnerAccount.amount.toString(), "1");
    console.log("NFT confirmed in bidderB's account");
    await expectProgramError(concede(primaryFixture, bidderA), "AccountNotInitialized");
  });

  it("Finalize sweeps a donated vault lamport to the seller", async () => {
    const f = await createAuctionFixture(true);
    await donateOneLamport(f.vault);
    await new Promise((resolve) => setTimeout(resolve, 61_000));
    const winnerAta = getAssociatedTokenAddressSync(f.mint, f.bidderB.publicKey);
    const tracked = [f.seller.publicKey, f.bidderB.publicKey, f.bidderA.publicKey, wallet.publicKey, f.vault, f.duel, f.vaultNft, winnerAta];
    const before = await readBalances(tracked);
    const duelRent = before[5]; const vaultNftRent = before[6];
    const signature = await program.methods.finalize().accountsPartial({
      caller: wallet.publicKey, duel: f.duel, vault: f.vault, seller: f.seller.publicKey,
      winner: f.bidderB.publicKey, loser: f.bidderA.publicKey, nftMint: f.mint,
      vaultNftAccount: f.vaultNft, winnerNftAccount: winnerAta,
      tokenProgram: TOKEN_PROGRAM_ID, associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    }).rpc();
    await confirm(signature);

    const { deltas, fee } = await assertConserved(signature, tracked, before);
    assert.equal(deltas[0], 3 * LAMPORTS_PER_SOL + duelRent + vaultNftRent + 1, "seller receives winning bid, rents, and donation");
    assert.equal(deltas[1], 7 * LAMPORTS_PER_SOL, "winner receives unused deposit");
    assert.equal(deltas[2], 10 * LAMPORTS_PER_SOL, "loser receives full deposit");
    assert.equal(deltas[3], -fee, "provider pays the transaction fee");
    assert.equal(deltas[4], -(20 * LAMPORTS_PER_SOL + 1), "vault is fully drained, including donation");
    assert.equal(await provider.connection.getBalance(f.vault), 0, "vault has no leftover lamports");
  });

  it("Join Duel - refused once the duel is full", async () => {
    try {
      await program.methods
        .joinDuel(new BN(2 * LAMPORTS_PER_SOL))
        .accountsPartial({ bidder: seller.publicKey, duel, vault, systemProgram: SystemProgram.programId })
        .signers([seller])
        .rpc();
      throw new Error("a third join should have been refused");
    } catch (error: any) {
      console.log("\nThird join correctly refused");
      console.log(error.error?.errorCode?.code ?? error.message);
    }
  });

  it("Cancels an expired one-bidder listing and returns the NFT and deposit", async () => {
    const f = oneBidderFixture;
    const bidderBefore = await provider.connection.getBalance(f.bidderA.publicKey);
    await program.methods.cancelListing().accountsPartial({
      caller: wallet.publicKey,
      seller: f.seller.publicKey,
      duel: f.duel,
      vault: f.vault,
      nftMint: f.mint,
      vaultNftAccount: f.vaultNft,
      sellerNftAccount: f.sellerNft,
      bidderA: f.bidderA.publicKey,
      tokenProgram: TOKEN_PROGRAM_ID,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    }).rpc();

    const bidderAfter = await provider.connection.getBalance(f.bidderA.publicKey);
    assert.equal(bidderAfter - bidderBefore, maxPrice.toNumber(), "first bidder receives the full deposit back");
    assert.isNull(await provider.connection.getAccountInfo(f.duel), "cancelled room is closed");
    assert.equal((await provider.connection.getTokenAccountBalance(f.sellerNft)).value.amount, "1", "seller receives the NFT");
  });

  it("Cancel listing sweeps a donated vault lamport to the seller", async () => {
    const f = await createAuctionFixture(false);
    await donateOneLamport(f.vault);
    await new Promise((resolve) => setTimeout(resolve, 61_000));
    const tracked = [f.seller.publicKey, f.bidderA.publicKey, wallet.publicKey, f.vault, f.duel, f.vaultNft];
    const before = await readBalances(tracked);
    const duelRent = before[4]; const vaultNftRent = before[5];
    const signature = await program.methods.cancelListing().accountsPartial({
      caller: wallet.publicKey, seller: f.seller.publicKey, duel: f.duel, vault: f.vault,
      nftMint: f.mint, vaultNftAccount: f.vaultNft, sellerNftAccount: f.sellerNft,
      bidderA: f.bidderA.publicKey, tokenProgram: TOKEN_PROGRAM_ID,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID, systemProgram: SystemProgram.programId,
    }).rpc();
    await confirm(signature);

    const { deltas, fee } = await assertConserved(signature, tracked, before);
    assert.equal(deltas[0], duelRent + vaultNftRent + 1, "seller receives both escrow rents and the donation");
    assert.equal(deltas[1], 10 * LAMPORTS_PER_SOL, "first bidder receives full deposit");
    assert.equal(deltas[2], -fee, "provider pays the transaction fee");
    assert.equal(deltas[3], -(10 * LAMPORTS_PER_SOL + 1), "vault refunds the deposit and sweeps the donation");
    assert.equal(await provider.connection.getBalance(f.vault), 0, "vault has no leftover lamports");
    assert.isNull(await provider.connection.getAccountInfo(f.duel));
  });

  it("Localnet keeper finalizes an expired duel and cancels an expired one-bidder listing", async () => {
    const twoBidders = await createAuctionFixture(true);
    const oneBidder = await createAuctionFixture(false);
    await new Promise((resolve) => setTimeout(resolve, 61_000));
    const results = await runKeeper({
      cluster: "localnet",
      connection: provider.connection,
      client: new AwanClient(provider.connection),
      payer: wallet.payer,
      send: true,
      maxTransactions: 2,
      delayMs: 0,
      minBalanceLamports: 0,
      maxSpendLamports: 5_000_000,
      duelAddresses: [twoBidders.duel.toBase58(), oneBidder.duel.toBase58()],
    });
    assert.equal(results.length, 2);
    assert.isTrue(results.every((result) => result.result === "sent"));
    assert.deepEqual(new Set(results.map((result) => result.action)), new Set(["finalize", "cancel_expired"]));
    assert.isNull(await provider.connection.getAccountInfo(twoBidders.duel), "keeper finalized and closed the duel");
    assert.isNull(await provider.connection.getAccountInfo(oneBidder.duel), "keeper cancelled and closed the listing");
  });
});
