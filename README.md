# Awan

Awan is a two-bidder NFT auction on Solana: a seller escrows a supported one-of-one NFT, two buyers lock the listed maximum deposit, and they take turns raising the bid. The contract awards the NFT to the winner, pays the seller the winning bid, and returns unused or losing deposits. Ask first can recommend a bounded raise or concede; the bidder reviews the action and signs it with their wallet.

**Devnet record supplied by the maintainer:** program `8vZNXTex9JmPAADsTXVwwfTfVXUjbLBaTtassLD8dqvN` was upgraded at slot `527123256`; the deployed bytes were reported identical to the `build:devnet` v0 artifact. This offline preparation did not query Devnet or independently repeat the byte comparison. A complete current seller-to-winner manual run: `<<CONFIRM>>`.

| Capability | Status | What is available now |
| --- | --- | --- |
| Two-bidder auction and NFT escrow | Implemented | Classic SPL one-of-one NFTs, positive reserve, fixed turns, and on-chain settlement. |
| Ask first raise approval | Implemented | The deterministic policy proposes an amount; the user approves once and Phantom signs the transaction. |
| Concede | Implemented | The bidder whose turn it is can concede; settlement transfers the NFT and pays/refunds escrow atomically. |
| Keeper settlement | Implemented | Finds expired rooms and can finalize or cancel them; it simulates first and requires explicit `--send`. |
| Mandate signing and verification | Implemented | The owner signs scoped limits and the MCP registry verifies them off-chain. It has no transaction executor. |
| Autopilot execution | Roadmap | **Mandate and verification now, execution next.** Autopilot currently recommends actions only. |
| Devnet deployment | Maintainer-reported | Upgrade slot `527123256`; dumped bytes reportedly matched the v0 build. Use the verification snippet below to repeat the check. |
| Mainnet | Roadmap | Devnet-only prototype; mainnet requires complete integration testing, persistent authorization, and independent review. |

## Architecture

```mermaid
flowchart TD
  Seller[Seller wallet] -->|list NFT| App[React app and SDK]
  A[Bidder A] -->|join, raise, concede| App
  B[Bidder B] -->|join, raise, concede| App
  App -->|signed instructions| Program[Awan Anchor program]
  Program --> Room[Room PDA]
  Program --> Vault[Escrow vault and NFT token account]
  App --> Policy[Deterministic agent policy]
  Policy -->|Ask first proposal| Approval[One-use approval]
  Approval -->|owner approves| App
  Policy -->|Autopilot preview| Mandate[Off-chain signed mandate verifier]
  Mandate -. no transaction executor configured .-> Disabled[Execution disabled]
```

The auction program is the authority for room state, escrow, bid turns, and settlement. The JavaScript SDK provides typed room reads and unsigned builders. The frontend discovers browser wallets through Wallet Standard; Phantom is supported through its Standard Wallet provider. Agent policy lives off-chain and never selects an amount using NFT text or an LLM. Ask first keeps the connected wallet as signer. The optional MCP mandate verifier runs separately from the public site, stores registrations in memory, and has no transaction executor.

## How people and agents interact

1. A seller chooses a supported NFT, sets a positive minimum bid and a maximum at least as high as the minimum, and lists it. The program moves the NFT into escrow. There is no additional SOL floor in the current program.
2. Two different buyers join and each deposits the full maximum price. They take turns raising their numeric bids.
3. A buyer may concede on their turn. Otherwise, after the timer ends, anyone may settle the room.
4. In **Ask first**, the deterministic policy can prepare a bounded raise or concede proposal. The user approves once in the UI; a raise still requires a transaction signature from the connected Phantom wallet. Rejecting or letting the approval expire prevents that action.
5. The owner can sign a room- and cluster-scoped mandate with the connected wallet. The UI copies the mandate and signature for registration with the MCP server, which verifies the signature and scope. The registry is in-memory. Mandate verification and proposal tools work, but the MCP server has no transaction executor.
6. **Autopilot** currently recommends an action and exposes a mandate/revoke flow; it does not submit transactions autonomously. Ask-first browser approval and mandates do not grant an on-chain delegate. Do not describe this MVP as unattended bidding.
7. The separate keeper can find expired rooms and finalize two-bidder auctions or cancel expired one-bidder listings. It defaults to simulation; `--send` enables those specific settlement actions from a configured keeper keypair. It cannot raise, join, concede, or create listings.

## Safety model and current limits

- Only classic SPL Token mints with zero decimals, supply one, no mint authority, and no freeze authority are accepted by the program.
- Each bidder opens at or above the positive minimum bid, then escrows the room's full maximum SOL price. The maximum may equal the minimum. Raises change the stored bid; they do not transfer additional SOL. Settlement checks that the winning bid is at least the stored minimum.
- The auction has exactly two bidder slots and a fixed turn order. Settlement is a separate transaction after expiry.
- Agent limits and mandates are off-chain. They are not enforced by an on-chain delegate; the Ask-first browser queue is local and one-use.
- The mandate registry is process-local and clears on restart. Agent transaction execution is disabled.
- The app displays metadata as text and artwork only. Metadata names, descriptions, and URIs are untrusted and never enter an agent prompt.
- The program supports only classic SPL NFTs with decimals 0, supply 1, and no mint or freeze authority. Token-2022, Metaplex Core, and programmable NFTs are unsupported.
- The deployed/demo target is Devnet; Localnet is supported for tests and rehearsals. The maintainer reports the deployed bytes match the v0 artifact; this offline preparation did not independently repeat that comparison. Mainnet is unsupported.
- Settlement sends the NFT to the winning bidder wallet. There is no agent-to-owner NFT forwarding feature. External agent signing is disabled in the browser MVP, so an agent wallet distinct from the connected wallet cannot submit browser bids.
- Persistent agent authorization and an on-chain delegate are out of scope for this MVP.
- No in-app voice control is implemented. The program has not received an independent external security audit.
- Settled room accounts are closed; the app does not keep a durable settlement history.
- The Localnet full-agent-duel test has not completed successfully in the current toolchain. Its last observed failure was `invalid file header` while the Agave 3.1.10 validator tried to load the v3 artifact, before the test body ran.

See [docs/SAFETY.md](docs/SAFETY.md) for the threat model and mitigations.

## Program and transaction references

- Program ID: [`8vZNXTex9JmPAADsTXVwwfTfVXUjbLBaTtassLD8dqvN`](https://explorer.solana.com/address/8vZNXTex9JmPAADsTXVwwfTfVXUjbLBaTtassLD8dqvN?cluster=devnet)
- Maintainer-reported upgrade slot: [`527123256`](https://explorer.solana.com/block/527123256?cluster=devnet).

The maintainer reports that a Devnet program dump compared byte-for-byte with the v0 artifact. Repeat the check from the repository root after building the Devnet-format program:

```sh
npm run build:devnet
solana program dump 8vZNXTex9JmPAADsTXVwwfTfVXUjbLBaTtassLD8dqvN /tmp/awan-devnet.so --url devnet
cmp /tmp/awan-devnet.so target/deploy/awan.so
```

This check was not repeated in this offline task. A complete current seller-to-winner Devnet rehearsal still needs manual confirmation: `<<CONFIRM>>`.

## Setup

Requirements: Node.js 22, npm, Rust/Cargo, Solana CLI, Anchor CLI, and an Agave validator version compatible with the workspace SBF build. The repository pins Node 22 with `.nvmrc` and `engines`.

```sh
npm ci
npm --prefix app ci
npm run build
npm run preview
```

The build architecture is explicit because local validators and Devnet may require different sBPF versions:

```sh
npm run build:local   # anchor build --arch v3; requires ELF Flags 0x3
npm run build:devnet  # anchor build --arch v0; requires ELF Flags 0x0
npm run build         # build:devnet plus the frontend production build
```

Each program build prints `target/deploy/awan.so` and its ELF Flags, then fails if the flags do not match the selected target. `npm run test:local` first runs `build:local`, independently checks for Flags `0x3`, and tells Anchor to skip rebuilding so it tests that checked artifact.

The deployment command is `npm run deploy:devnet -- --yes`. It refuses artifacts without Flags `0x0`, prints the program ID, current upgrade authority, and last-deployed slot, saves a Devnet program dump under `target/deploy/`, and only then deploys. Do not run it unless you intend to send a Devnet deployment transaction.

For the frontend, use Devnet by default or set `VITE_SOLANA_RPC_ENDPOINT` before starting Vite:

```sh
npm --prefix app run dev
VITE_SOLANA_RPC_ENDPOINT=http://127.0.0.1:8899 npm --prefix app run dev
```

Copy `app/.env.example` to `app/.env.local` to configure the optional RPC endpoint and program ID. The app defaults to Devnet and the committed IDL/program address in `app/src/idl/`. Development mode shows a concise warning when defaults are used; production shows a muted RPC-unavailable line only when its endpoint cannot be reached. The DEMO MODE banner appears only when `VITE_AWAN_DEMO_MODE=true` is explicitly set in the build environment.

The public Vercel build is a static frontend only. It does not bundle the keeper script or MCP service. Ask first uses a one-use browser approval followed by a transaction signed by the connected wallet; no server signs the auction transaction. Configure Vercel with the repository root as the Root Directory, Node 22, install command `npm ci && npm --prefix app ci`, build command `npm --prefix app run build`, and output directory `app/dist`.

### Local tests

`npm run verify` builds the Devnet-format Anchor program and app, runs Rust/TypeScript static checks and all unit suites, then the Localnet integration suite. Start `solana-test-validator` in a separate terminal and create the ignored disposable wallet `.keys/test-wallet.json` first. The test script rebuilds the Localnet-format artifact, requires Flags `0x3`, and refuses to run if its validator is unavailable; it never uses the `Anchor.toml` Devnet default.

```sh
mkdir -p .keys
solana-keygen new --no-bip39-passphrase -o .keys/test-wallet.json
solana airdrop 100 "$(solana address -k .keys/test-wallet.json)" --url localhost
npm run verify
```

The current environment's Agave 3.1.10 validator previously rejected the produced SBF with `invalid file header`. Use a compatible Agave release if the local integration deploy fails. Do not switch the test cluster to Devnet.

## Demo commands

All demo and keeper commands accept only Devnet or Localnet. CLI Devnet mode accepts the official `api.devnet.solana.com` endpoint; Localnet must use loopback. Commands default to simulation and send nothing. Add `--send` to submit the simulated transaction. Use `AWAN_CLUSTER=localnet` for a local validator; Devnet is the default. Demo keypairs and the room registry stay under ignored `.keys/` paths.

Mint classic SPL one-of-one NFTs (no Metaplex metadata):

```sh
npm run mint:nft -- <count> <owner-wallet-address>
npm run mint:nft -- <count> <owner-wallet-address> --send
```

Create rooms from eligible, unlisted NFTs held by the seller wallet configured by `AWAN_DEMO_KEYPAIR` or `.keys/demo-wallet.json`:

```sh
npm run demo:seed
npm run demo:seed -- --send
```

Run the fixed-strategy opponent using the ignored `.keys/opponent-wallet.json` or `AWAN_OPPONENT_KEYPAIR`:

```sh
npm run demo:opponent -- <auction-room-address>
npm run demo:opponent -- <auction-room-address> --send
```

The opponent joins at the minimum, raises by 0.1 SOL, and concedes when the next raise would exceed its fixed price (default 1 SOL). It must be a funded wallet distinct from the seller.

Reset eligible expired demo rooms recorded in `.keys/demo-state.json`:

```sh
npm run demo:reset
npm run demo:reset -- --send
```

Reset finalizes ended two-bidder rooms and cancels expired one-bidder listings. It leaves active rooms untouched. See [docs/DEMO.md](docs/DEMO.md) for the presenter flow and [docs/QA.md](docs/QA.md) for the test matrix.

## Verify it yourself

The Devnet proof runner mints a fresh compliant NFT, creates a 0.1 SOL reserve / 1 SOL maximum auction, joins two funded bidders, has the bidder whose turn it is concede, and checks the resulting NFT transfer, rent refunds, transaction fees, wallet balance deltas, and closed room. Both bidders' associated token accounts are created by the minter before the balance snapshot so the conceder pays only transaction fees during the measured flow. It defaults to dry-run and sends nothing; `--send` simulates, sends, and confirms each transaction in order. RPC simulations cannot see earlier unsent transactions, so dry-run prints the plan and funding check but does not simulate state-dependent steps.

Keep all four JSON keypairs in ignored `.keys/` files. Set `AWAN_RPC` in the shell to the Devnet endpoint you intend to use. Nonstandard RPC hosts require an exact Helius host in `AWAN_ALLOW_RPC_HOST`; neither variable belongs in a committed file.

```sh
npm run proof:devnet
npm run proof:devnet:fund
npm run proof:devnet -- --send
npm run proof:devnet:test
```

The proof command expects `.keys/proof-seller.json`, `.keys/proof-a.json`, `.keys/proof-b.json`, and `.keys/proof-minter.json`. The funding helper prints exact `solana transfer` commands using your current Solana CLI wallet as payer; it sends nothing. A successful or failed assertion report is written to [docs/PROOF.md](docs/PROOF.md), with Devnet explorer links and the program's last-deployed slot. Do not commit private RPC endpoint values or keypair data.

## Verification commands

- `npm run lint` — Clippy, TypeScript checks, and whitespace validation. The existing `settle_payout` helper has a documented Clippy argument-count exception.
- `npm run test:unit` — SDK, policy, mandate, keeper, demo, and security unit tests.
- `npm run test:local` — Anchor integration tests on a running Localnet validator.
- `npm run verify` — build, lint, all unit tests, then Localnet integration tests.

## Roadmap

1. Rehearse the complete seller-to-winner flow on Devnet and record a transaction-backed result.
2. Design and audit an on-chain mandate/delegate so scoped agent authority is enforceable by the program.
3. Add durable, concurrency-safe mandate nonce and revocation state, authentication, and an audited agent signing service.
4. Add Token-2022 and Metaplex Core support with explicit transfer and metadata handling.
5. Complete a mainnet checklist: independent program and agent-service audits, key custody and recovery, persistent authorization, RPC/indexer reliability, monitoring and incident response, economic review, and staged deployment/upgrade rehearsal.

## Project provenance

The core auction protocol predates the hackathon. The agent layer, current concede flow, positive minimum-bid protection, and related audit fixes were built for the event. Disclose that chronology and confirm the event rules allow pre-existing protocol work.
