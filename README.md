# Awan

Awan is a two-bidder NFT auction MVP on Solana. A seller lists an NFT into program-controlled escrow, two distinct buyers lock the room's maximum SOL amount, and they take turns raising bids. On settlement, the seller receives the winning bid, the winner receives the NFT and unused deposit, and the other bidder receives their deposit back.

## NFT listing requirements

The current program supports classic SPL Token one-of-one NFTs only. Before listing, the mint must have:

- `decimals = 0`
- `supply = 1`
- no mint authority
- no freeze authority

Listings that fail these checks are rejected on chain. Metaplex metadata is used by the app for display when available; the auction program escrows the SPL token itself. Token-2022 and programmable NFT standards are not supported by this MVP.

## Local development

Use `npm run test:local` only with a local validator running and the disposable wallet at `.keys/test-wallet.json`. The test script refuses to use the cluster in `Anchor.toml`. The local Anchor integration suite must be run with the known-compatible Agave version described in `RECON.md`.

## Keeper

The keeper scans Awan rooms and handles only expired rooms: two-bidder rooms are finalized; unfilled or one-bidder listings are cancelled after their listing deadline. It reads expiry using the cluster block time.

Dry-run is the default. It builds and simulates each eligible transaction, writes structured JSON logs, and sends nothing:

```sh
npm run keeper
```

Explicit sending requires `--send` and a keeper keypair supplied through `AWAN_KEEPER_SECRET_KEY` (JSON byte array), `AWAN_KEEPER_KEYPAIR`, or the ignored `.keys/keeper.json` path. The keypair is never read from a tracked repository file. The default cluster is Devnet; set `AWAN_CLUSTER=localnet` for a local validator. `AWAN_RPC_URL` can override the endpoint only when it matches that cluster.

```sh
npm run keeper -- --send
npm run keeper -- --watch --interval 30
npm run keeper -- --watch --interval 30 --send --max-transactions 5 --delay-ms 1000
```

Configuration:

- `AWAN_KEEPER_MIN_BALANCE_LAMPORTS` sets the minimum wallet balance (default `50000000`, or `0.05 SOL`).
- `AWAN_KEEPER_MAX_SPEND_LAMPORTS` caps the estimated fee plus one possible associated-token-account rent (default `5000000`, or `0.005 SOL`).
- `AWAN_KEEPER_MAX_TRANSACTIONS` sets the maximum actions per run (default `5`); `--max-transactions` overrides it.
- `AWAN_KEEPER_DELAY_MS` sets the delay between sends (default `1000`); `--delay-ms` overrides it.

The keeper account is the transaction fee payer. `finalize` can also charge it rent to create the winner's associated token account; cancellation can charge rent to create the seller's token account. Before sending, the keeper simulates and reserves the current rent-exempt amount even if the account exists at simulation time. It refuses the action if estimated caller spend exceeds the configured cap. These are permissionless program instructions: any signer can call them.

Keeper unit tests use mocked RPC. Structured logs include the auction room, action, simulation outcome, and seller/bidder/keeper balances before and after in SOL. `tests/awan.ts` also contains a localnet integration test that sends one finalize and one cancellation transaction against isolated rooms; run it manually with `npm run test:local` and the compatible Agave version. This test does not target Devnet.

## Agent safety

The UI's bid approval is a local one-use prompt followed by the wallet's normal transaction review. Signed agent mandates are off-chain, room-scoped policy statements, not on-chain delegates. The MCP registry is memory-only and resets when the server restarts; MCP transaction execution remains disabled by default. Do not use the current mandate registry as production authorization storage.
