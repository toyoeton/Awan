# Awan recon

## Project shape

- Program: Anchor Rust program `awan`, ID `8vZNXTex9JmPAADsTXVwwfTfVXUjbLBaTtassLD8dqvN`.
- Instructions: `create_duel`, `join_duel`, `raise`, `finalize`, `concede`, and `cancel_listing`.
- Main state: one `Duel` account per `(NFT mint, seller)` PDA. It stores seller, mint, min/max prices, two bidder keys and bids, turn, duration, timestamps, status, and bump.
- Escrow: SOL is held at a `vault` PDA; the NFT is held in its associated classic SPL Token account. Each bidder deposits the full `max_price` on joining.
- Bid asset: native SOL (lamports), not an SPL payment token.
- Timing: the listing has a window for a second bidder. After bidder B joins, a new timer starts. Raises are rejected after the bidding deadline. An unfilled listing can be cancelled after its join window; an ended duel needs a separate `finalize` transaction.
- Settlement pays the winning bid to the seller, refunds the winner's unused max-price deposit, returns the other deposit, and transfers the NFT. The room is closed on settlement/cancellation, so the app does not retain an on-chain receipt.

## Settlement payout notes

- Each bidder deposits `max_price` into the vault when joining; bid raises only update the room state and do not move additional SOL.
- `finalize` selects the higher stored bid (bidder B wins a tie), transfers that bid from the vault to the seller, returns `max_price - winning_bid` to the winner, and returns one full `max_price` deposit to the other bidder.
- The vault then transfers the NFT to the winner's associated token account and closes the escrow token account. The escrow token account's rent goes to the seller. Closing the duel also returns the duel account's rent to the seller, who funded listing creation.
- The caller pays the transaction fee and, when the winner's associated token account does not exist, currently pays its rent. That associated token account remains open because it holds the NFT.
- The settlement tests must measure all system-wallet and affected account lamport deltas, including the vault and rent-bearing token/duel accounts, then compare the total to the negative transaction fee. Assertions that compare only bidder balances to their pre-escrow balances are invalid when snapshots are taken immediately before settlement.
- `concede` is available only to the active bidder whose turn it is, while a full room is open and before its deadline. It treats the other bidder's standing bid as the winning bid, refunds the conceder fully, transfers the NFT to the other bidder, and closes the room and escrow token account. It shares `settle_payout` with `finalize`.

## Client and UI

- `clients/js/src/generated` is a Codama-generated client with instruction, account codec, PDA, and program helpers. It is generated from the Anchor IDL; there is no higher-level SDK for agent use yet.
- `example.ts` is a Localnet example using `@solana/kit` plus web3.js/SPL Token setup.
- `app/` is a React/Vite frontend using Anchor, web3.js, wallet-adapter, and the direct Phantom adapter. The app defaults to Devnet, with an environment override for local rehearsal.
- No agent policy, mandate verification, MCP tools, keeper, approval flow, or agent UI exists yet.

## Tests and checks

- `NO_DNA=1 anchor build`: passed. Warning: crate has both `cdylib` and `lib`, disabling LTO.
- `npm run build --prefix app`: passed. Vite warns the minified JS bundle is about 795 kB, above its 500 kB advisory threshold.
- Local validator: Agave 4.1.2. A disposable wallet in ignored `.keys/` was used; Devnet was not involved.
- `NO_DNA=1 anchor build`: passed after adding `concede`. Existing warning: the crate has both `cdylib` and `lib`, so LTO is disabled.
- `npx codama run js`: passed and regenerated the TypeScript instruction/client from `target/idl/awan.json`, including `getConcedeInstruction` and the typed Awan plugin builder.
- `npm run test:local`: 12 passed on the Agave 4.1.2 Localnet validator. Coverage includes concede success and authorization failures, one-bidder/expired/closed rooms, substituted NFT destination, account closure, and lamport conservation. The existing `finalize` balance assertion now checks each settlement delta and total transaction-fee conservation.
- `npm --prefix app run build`: passed. Vite still reports the existing advisory that the minified bundle exceeds 500 kB.
- Devnet was not accessed, and no Devnet transaction or deployment was performed.
- A Localnet probe of the existing one-bidder `cancel_listing` path failed: the refund CPI needs the bidder account writable, but `bidder_a` is not marked `mut` in that instruction's account struct. The likely one-line fix is `#[account(mut)]` on `bidder_a`; it is outside the approved concede-only program scope, so it was not applied. The concede test checks that one-bidder rooms reject concede with `DuelNotFull` and leaves them for the cancel path.
- `Anchor.toml` was not changed. Its provider default is Devnet; `scripts/test-local.sh` explicitly overrides the test cluster and wallet and refuses to run unless localhost is reachable.
- Build preserved the program ID in Rust and the generated IDL.

## Five main risks

1. `create_duel` does not enforce mint supply `1`, decimals `0`, or a positive minimum bid on-chain; those checks are currently frontend-only, so direct clients can bypass them.
2. Agent autonomy is a poor fit for the current account model: program instructions require bidder wallet signatures, and no scoped delegate or mandate is enforced on-chain. A server-held agent key would carry custody and compromise risk.
3. Each bidder must escrow the full max price; this is capital intensive, and no SPL payment asset is supported.
4. Closed room accounts erase directly queryable final state. The UI has no durable settlement receipt or result history.
5. Concede currently creates a missing winner associated token account with the conceder's rent. The account remains open while it holds the NFT; this is normal associated-token-account rent and is not a closed-account refund. The Phantom adapter change also has not had browser connection confirmation.

## Decisions for the sprint

- Keep all program changes limited to the approved `concede` instruction and the shared settlement payout helper.
- Run integration tests only through `npm run test:local`, with a local validator and ignored disposable wallet.
- Use the existing generated client as the base for a typed SDK; keep deterministic bidding policy outside the language model.
