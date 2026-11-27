# QA matrix

This is a record of checks actually run for the current working tree. Unit tests use local mocks or pure policy functions. The Anchor integration suite was not run in this QA pass because no Localnet validator was available. No Devnet transactions were sent during this QA work.

## Test matrix and current results

| Area | Command / test | Coverage | Result |
| --- | --- | --- | --- |
| Build | `npm run build` | Anchor/SBF v0 build and React/Vite production build | **PASS**. In this audit, `anchor build --arch v0` and the app production build passed. Vite warns the minified app bundle is over 500 kB (about 1.03 MB). |
| Static checks | `npm run lint` | Clippy, TypeScript QA/app type checks, `git diff --check` | **PASS**. Clippy suppresses only the existing `clippy::too_many_arguments` lint on shared `settle_payout`; the helper takes 11 explicit account/state arguments. |
| SDK builders | `npm run sdk:test` | Six unsigned builders, proposal caps, bad inputs, low-balance signer failure | **PASS**. |
| Policy | `npm run policy:test` | 1,500 generated states, off-turn gating, max/per-raise limits, walk-away concede, expiry, patience, terminal rooms, and the full Localnet duel's initial recommendation | **PASS**. The representative duel recommends a 3.5 SOL raise with reason: “It is the agent's turn; the raise is within the strategy, listing, and mandate limits.” |
| Mandate and approval | `npm run mandate:test` | Signature, malformed amounts/nonces, expiry, caps, wrong room instance/scope, tampering, replay, revocation, repeated approve/consume | **PASS**. Ask-first checks room creation time, current bid, maximum and turn before transaction submission. |
| Keeper | `npm run keeper:test` | Expired finalize/cancel, active/settled skip, simulation failure, spend/rent caps, wrong cluster, ambiguous confirmation timeout and duplicate prevention | **PASS**. |
| Demo operations | `npm run demo:test` | Mint constraints/instructions, strict cluster endpoint guard, fixed opponent, reset selection, simulation-before-send | **PASS** after adding rejection for misleading Devnet hostnames and non-HTTP endpoints. |
| Metadata and RPC abuse | `npm run security:test` | Prompt-injection strings kept as inert display text, URI protocol/private-host rejection, bounded exponential retry | **PASS**. |
| Minimum bid validation and payout | `tests/awan.ts`: zero minimum, minimum above maximum, immediate concede, no-raise finalize | Reject invalid listing ranges and prove both settlement paths pay exactly the positive reserve with conserved lamports | Added after the last localnet run; must be run with compatible Agave. |
| Full agent duel | `tests/awan.ts`: `Localnet full agent duel follows policy, one-use approval, raise, concede, and settlement` | Fresh NFT, listing, both joins, deterministic Ask-first raise, one-use room-bound approval, wallet signature, counter-bid, policy concede, NFT transfer, payout and lamport conservation | **Not completed**. The focused run built Flags `0x3`, then Localnet v3 program deployment failed under validator 3.1.10 with `invalid file header` before the test started. `npm run lint` type-checks the test source; use a compatible Agave validator to run it. |
| Other Anchor integration tests | `tests/awan.ts` | Program instruction and settlement cases | **NOT RUN in this QA pass**. `npm run verify` stopped at the Localnet guard before invoking Anchor tests. |
| End-to-end gate | `npm run verify` | Runs `npm run build`, `npm run lint`, `npm run test:unit`, then `npm run test:local` | **PARTIAL, not fully passing**. Build, lint, and all six unit commands passed. `test-local.sh` refused to continue because `127.0.0.1:8899` was not running. |

## Abuse-case mapping

| Abuse case | Test or behavior |
| --- | --- |
| Prompt-injection text in NFT name/URI | `security.test.ts`: metadata name remains plain display text; prompt-like descriptions are dropped; executable/local/private URI forms are rejected. Metadata is not part of policy inputs. |
| Malformed mandate | `mandate.test.ts`: invalid lamport amount, invalid nonce, and invalid signature encoding are rejected. |
| Double approval click | `mandate.test.ts`: second `resolve` and second `consume` fail for the same one-use approval. |
| Agent signer out of funds | `agent-sdk.test.ts`: mocked fee/rent funding error is surfaced as a structured RPC failure; no real low-balance transaction was attempted. |
| RPC failure and retry | `security.test.ts`: retry attempts and exponential delay are bounded; SDK applies retries only to read-only RPC calls. Keeper watch backs off after run-level RPC errors. |
| Duplicate transaction | `keeper.test.ts`: after a mocked send succeeds on chain but confirmation times out, a subsequent scan observes the closed room and does not resubmit. |

## Running the complete gate

Start `solana-test-validator` in a separate terminal with the Agave version compatible with the workspace SBF output. Create and fund the ignored `.keys/test-wallet.json` using the Localnet-only instructions in the README, then run:

```sh
npm run verify
```

The full agent-duel integration test uses a 300-second room so NFT/account setup cannot consume its entire bidding window. Its diagnostic log prints the room status, turn match, mandate scope/expiry, caps, action, and reasons. A 60-second room could expire during setup; `decide()` then returns `none` because the room is no longer in the active bidding state. TypeScript compilation and pure policy tests are not evidence that Anchor transactions passed. This environment has Solana/Agave 3.1.10, not the requested Agave 4.1.2, and that validator rejected the v3 artifact before the integration test began. Do not change `Anchor.toml` to Devnet to work around this compatibility problem.

## Runtime status reflected by these checks

- Ask-first is implemented in the browser: a one-use local approval is followed by a transaction signed by the connected wallet.
- Wallet mandate signing is implemented in the UI; the signed payload is copied for MCP registration. MCP verification works in the process-local registry and does not itself authorize an on-chain delegate.
- The MCP runtime has no transaction executor. Autopilot is recommendation-only; automatic agent bidding is disabled.
- Mandates and Ask-first approvals include the room `created_at` value so authorization does not normally carry across a re-list at the same PDA. The timestamp is in seconds, and the mandate registry remains in-memory: a still-valid mandate can be re-registered after an MCP restart.
- The standalone keeper has an explicit send mode for expired two-bidder finalize and one-bidder cancellation. Its dry-run, simulation, caps, and mocked-RPC behavior are covered by unit tests; a live keeper send was not performed in this QA.
- The NFT is delivered to the winning bidder wallet. No agent-wallet-to-owner forwarding feature exists. The browser disables external agent signing if its wallet differs from the connected wallet.
- The program accepts only classic SPL mint NFTs with decimals 0, supply 1, and no mint or freeze authority. Devnet is the deployment/demo target and Localnet is for tests; mainnet is unsupported. The current source build has not been verified against the historical Devnet deployment reference.
- Repository history shows the basic auction protocol in October 2026, earlier than the current November agent layer and turn-based concede settlement changes. An earlier concede implementation also appears in October. The applicable hackathon rules could not be checked because the event name/rule URL was not provided; confirm eligibility before submitting.
- The post-build marker scan found no common private-key/API-token patterns in `app/dist`. `.keys/`, `test-ledger/`, `target/`, and `.env*` are ignored; local keypair files remain only in ignored directories and were not opened. The tracked git history scan found no common credential markers or secret-like file paths.

`cargo fmt --all -- --check` was also inspected and reports formatting differences in existing Rust files. It is not part of `npm run lint`; no whole-program reformat was applied. The one Clippy exception is explicit in `scripts/lint.sh` and should be revisited if the payout helper is refactored.
