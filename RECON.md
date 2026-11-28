# Awan recon

> **Historical record:** this file contains notes from earlier implementation and testing stages. Some sections below are stale or contradict the current README, QA matrix, and source. Use those current files and code as the source of truth; do not use this document as a release checklist.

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

- Baseline recheck on 2026-11-25: `NO_DNA=1 anchor build` stopped when the installed Anchor/SBF toolchain attempted to uninstall a toolchain under the read-only `/home/ty/.rustup/toolchains` path. It emitted the existing warning that `cdylib` plus `lib` disables LTO. No source changes were made by this check.
- Baseline recheck on 2026-11-25: `npm run test:local` safely refused to run because no validator was listening at `127.0.0.1:8899`; `.keys/` is confirmed gitignored. No Devnet test/deploy was attempted.
- Baseline recheck on 2026-11-25: `npm --prefix app run build` passed. Vite reports the existing 797.67 kB minified JS bundle advisory (500 kB threshold).

- `NO_DNA=1 anchor build`: passed. Warning: crate has both `cdylib` and `lib`, disabling LTO.
- `npm run build --prefix app`: passed. Vite warns the minified JS bundle is about 795 kB, above its 500 kB advisory threshold.
- Local validator: Agave 4.1.2. A disposable wallet in ignored `.keys/` was used; Devnet was not involved.
- `NO_DNA=1 anchor build`: passed after adding `concede`. Existing warning: the crate has both `cdylib` and `lib`, so LTO is disabled.
- `npx codama run js`: passed and regenerated the TypeScript instruction/client from `target/idl/awan.json`, including `getConcedeInstruction` and the typed Awan plugin builder.
- `npm run test:local`: 14 passed on the Agave 4.1.2 Localnet validator. Coverage includes concede success and authorization failures, one-bidder/expired/closed rooms, substituted refund signer and NFT destination, account closure, cancellation refund/NFT return, and lamport conservation. The `finalize` balance assertion now checks each settlement delta and total transaction-fee conservation.
- `npm --prefix app run build`: passed. Vite still reports the existing advisory that the minified bundle exceeds 500 kB.
- Devnet was not accessed, and no Devnet transaction or deployment was performed.
- The one-bidder `cancel_listing` refund CPI required a writable bidder account. `bidder_a` is now marked `mut`, the Codama client account meta was regenerated, and a Localnet regression test confirms the bidder refund and NFT return.
- `Anchor.toml` was not changed. Its provider default is Devnet; `scripts/test-local.sh` explicitly overrides the test cluster and wallet and refuses to run unless localhost is reachable.
- Build preserved the program ID in Rust and the generated IDL.

## Five main risks

1. `create_duel` does not enforce mint supply `1`, decimals `0`, or a positive minimum bid on-chain; those checks are currently frontend-only, so direct clients can bypass them.
2. Agent autonomy is a poor fit for the current account model: program instructions require bidder wallet signatures, and no scoped delegate or mandate is enforced on-chain. A server-held agent key would carry custody and compromise risk.
3. Each bidder must escrow the full max price; this is capital intensive, and no SPL payment asset is supported.
4. Closed room accounts erase directly queryable final state. The UI has no durable settlement receipt or result history.
5. Concede currently creates a missing winner associated token account with the conceder's rent. The account remains open while it holds the NFT; this is normal associated-token-account rent and is not a closed-account refund. The Phantom adapter change also has not had browser connection confirmation.

## Five risks in the agent sprint plan

1. Autopilot requires an agent-controlled signing key. Keeping it server-side adds custody and compromise risk; the current program has no scoped on-chain delegate.
2. Mandate checks must be atomic with execution. An expired, replayed, revoked, or wrong-duel mandate must never authorize a raise, including after retries.
3. Public Devnet RPC and faucet availability are unreliable in this environment; demo seeding needs robust retries and a documented manual fallback.
4. The program supports classic SPL NFTs and exactly two bidders. The UI and tools must reject unsupported token standards and malformed room data rather than implying broader compatibility.
5. Settled rooms are closed, so the agent needs an off-chain transaction/result log to explain outcomes and make keeper retries idempotent.

## Decisions for the sprint

- Keep all program changes limited to the approved `concede` instruction and the shared settlement payout helper.
- Run integration tests only through `npm run test:local`, with a local validator and ignored disposable wallet.
- Use the existing generated client as the base for a typed SDK; keep deterministic bidding policy outside the language model.

## Agent SDK and tool layer

- Added `clients/js/src/agent-sdk.ts`: room reads, PDA derivation, unsigned transaction builders and signer executors for create, join, raise, concede, settle, and expired unfilled-listing cancellation. It uses the checked-in Codama codecs/instructions and classic SPL associated token accounts.
- Added JSON-schema tool definitions and a stdio MCP JSON-RPC entrypoint for list/get/register/revoke/propose/place/settle/cancel. Bid tools fail closed unless a signature-verifying mandate registry or an approval resolver is configured. The standalone server never injects transaction execution.
- `npm run sdk:test`: passed. Unit checks cover all six unsigned builders, proposal and mandate caps, structured cap rejection, schemas, and invalid address handling.
- MCP initialize and `tools/list` smoke check: passed. With network access enabled, `npm run sdk:demo` read three Devnet rooms and produced a read-only `hold` proposal for the one active room because its 4 SOL leading bid had reached the room ceiling. It did not build, sign, or submit a transaction.
- Localnet program build ran inside `npm run test:local`, and Rust unit tests passed. Integration deployment failed on the local Agave 3.1.10 validator with `Failed to parse ELF file: invalid file header`; no Anchor integration tests ran. A separate `anchor build` attempt first failed because `rustup` could not remove a toolchain under the read-only rustup path. The validator was stopped afterward. This differs from the older Agave 4.1.2 result recorded above; the active environment supplied 3.1.10 on this run.
- The frontend build passed before SDK edits; the SDK is not imported by the frontend. Devnet was read-only throughout; no Devnet transactions or deployments were attempted.

## Policy and dry-run

- Added `clients/js/src/policy.ts` with pure `decide(state, mandate, strategy)`, four actions (`raise`, `hold`, `concede`, `none`), mandate/cluster/expiry checks, turn gating, patience, aggression, walk-away valuation, and bid/per-raise caps.
- A cap or walk-away condition on the agent's active turn returns `concede`; `transactionForDecision` maps that action to the generated `concede` instruction builder. No policy path signs or sends.
- `npm run policy:test`: passed 1,500 deterministic generated state combinations plus named cases for walk-away, cap-triggered concede mapping, patience, expiry, terminal state, and invalid strategy values.
- `npm run agent:dry-run` on Devnet returned `concede` for the active room at its 4 SOL listing maximum and built one unsigned instruction in memory. Output confirmed `transactionSent: false`; no transaction was sent.
- The 4 SOL ceiling is the room's on-chain `max_price` (`4,000,000,000` lamports) enforced by `raise`; it is not a fixed SDK default. The policy uses the lesser of strategy maxBid, mandate maxBid, and the room max_price.
- Turn age is measured from when the dry-run process first observes the current turn; the program does not store a per-turn start timestamp, so patience is an off-chain approximation.

## Approval and mandate safety

- Bid buttons first create a two-minute, one-use approval request and display the amount and room. The user must explicitly approve it, then Phantom still opens the transaction for wallet review and signature. Concede also asks for explicit confirmation before the wallet prompt.
- The auction UI can produce an Ed25519 signed mandate message bound to the connected owner, agent wallet, program ID, room, cluster, max total bid, max per-raise, expiry, and a random nonce. It is a message signature, not a transaction, and contains no key material.
- MCP registration checks the live room and configured cluster/program, validates the owner signature, rejects replayed nonces, and stores the mandate in a process-local registry. Every proposed or placed bid rechecks signature, revocation, scope, expiry, agent, total cap, and per-raise cap. Revocation requires the owner to sign a separate domain-specific message.
- Registry state is in memory and disappears when the MCP process restarts. No agent transaction signer or execute callback is configured; `awan_place_bid` therefore returns `EXECUTION_DISABLED` after validation rather than sending. The mandate is an off-chain policy, not an on-chain delegation, and it cannot cause a transaction without the bidder's wallet signature.
- The UI defaults the mandate expiry to one hour. Only Devnet and Localnet RPC endpoints are accepted for mandate creation. Do not treat the current in-memory registry as production-ready; durable storage, concurrency-safe nonce claims/revocation, authn/authz around the MCP endpoint, and a reviewed signing/execution architecture are needed before mainnet use.
- `npm run mandate:test`: passed signature validation, expiry, total/per-raise caps, wrong duel/cluster/program/agent, tampering, nonce replay, signed revocation, and single-use Ask-first approval checks. `npm run sdk:test`, `npm run policy:test`, and `npm --prefix app run build` also passed. Vite reports a 997.74 kB minified JS chunk warning.

## Program hardening and keeper

- `create_duel` now rejects any mint unless decimals are zero, supply is exactly one, mint authority is `None`, and freeze authority is `None`. This limits the program to immutable classic SPL one-of-one mints. Token-2022, programmable NFTs, and enforcing the presence or correctness of Metaplex metadata remain unsupported.
- `join_duel` rejects the seller from joining either bidder slot. A single wallet is also prevented from occupying both slots.
- Shared `settle_payout` transfers the full nonzero token amount currently held by escrow before closing the token account. A valid post-fix listing cannot have more than one token: the mint must have supply one and mint authority revoked. Thus an extra-token success-path fixture is unreachable through the supported listing flow; the full-balance transfer protects close-account behavior for any legacy/pre-fix escrow.
- Fixes are isolated on `feat/concede`: `6218120` mint checks, `ebadb8b` seller cannot bid, and `ca4e832` full escrow-token transfer. Four named rejection tests cover mint decimals, supply, mint authority, and freeze authority; a named test covers seller joining. The tests were TypeScript-compiled, but the Anchor integration suite still needs to run in the user's terminal with compatible Agave 4.1.2; this environment has Agave 3.1.10.
- Inspection of `finalize` and `cancel_listing` shows both are permissionless after their respective expiry, and the caller is the transaction fee payer. Finalize initializes the winner's associated token account with `payer=caller`; cancellation initializes the seller's with `payer=caller`. Either can therefore cost current rent-exempt minimum in addition to the transaction fee. The keeper caps this estimated cost using `AWAN_KEEPER_MAX_SPEND_LAMPORTS` and reserves current token-account rent even if the account exists at simulation time.
- Added a dry-run-default keeper in `clients/js/src/keeper.ts` and `scripts/keeper.ts`. It reads block time from the selected cluster, supports only `finalize` and `cancel_expired`, simulates every transaction, re-reads eligible rooms before sends, applies a transaction-count cap and delay, and emits structured outcomes with seller/bidder/keeper SOL balances before and after. It has explicit cluster, key source, minimum-balance, and caller-spend guards. Watch mode backs off exponentially after RPC failures. No mainnet cluster is accepted.
- `npm run keeper:test`: passed mocked-RPC cases for expired two-bidder finalize, expired one-bidder cancellation, active/settled skips, simulation failure isolation, spend and potential ATA rent caps, wrong-cluster refusal, run transaction limit, and the explicit mocked send path. `tests/awan.ts` includes a localnet integration test that creates fresh rooms and sends finalize/cancel through the keeper; it must be run manually with compatible Agave 4.1.2.
- Keeper Devnet dry-run attempted with the ignored `.keys/test-wallet.json`, `AWAN_KEEPER_MIN_BALANCE_LAMPORTS=0`, and no `--send`. It stopped before listing rooms because this environment could not reach `https://api.devnet.solana.com` (`fetch failed` during the initial balance request). No Devnet transaction has been sent. Re-run `AWAN_CLUSTER=devnet AWAN_KEEPER_KEYPAIR=.keys/keeper.json npm run keeper` in a network-enabled terminal to produce the requested three-room report.
