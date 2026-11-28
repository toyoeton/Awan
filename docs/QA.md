# QA record

This records evidence available for the current release preparation on 2026-11-28. No Devnet RPC calls or transactions were made. A build, unit test, and browser preview check are different kinds of evidence; none substitutes for the Localnet program integration suite.

## Current release-prep checks

| Check | Where and command | Result |
| --- | --- | --- |
| Production build | Workspace, Node 24.10.0: `npm run build` (`anchor build --arch v0`, then Vite production build) | **PASS**. ELF Flags `0x0`. Anchor emitted existing LTO/syscall warnings; Vite emitted the existing ~1.03 MB chunk warning. |
| Production preview | Workspace: `npm run preview`; fetched `/` and `/favicon.ico` from loopback with curl | **PASS** for server start, HTML title/description, linked JS/CSS, and favicon delivery. No headless browser is installed, so browser console errors were **not checked**. |
| Local Node target | Workspace runtime | **NOT VERIFIED**. The repository pins Node 22; the available runtime is Node 24.10.0. |
| Clean-clone root install | `/tmp/awan-vercel-check`: `npm ci` | **PASS with warning**. It completed on Node 24 and warned that the configured engine is Node 22. |
| Clean-clone app install | `/tmp/awan-vercel-check`: `npm --prefix app ci` | **FAIL / BLOCKED** by DNS `EAI_AGAIN` resolving `registry.npmjs.org`. The Vercel install command did not complete. |
| Clean-clone contents | Local clone of committed `fix/min-bid` | **PASS**: no `target/`, `.keys/`, or `.env.local`; `app/src/idl/awan.json` and its TypeScript type are committed. |
| Clean-clone source build | Local clone with the already-installed workspace `node_modules` linked in | **PASS** for `npm --prefix app run build` with no `target/` in the clone. This verifies committed imports, but is not a clean dependency install. |
| `npm run lint` | Historical repository QA run, local static checks | **PASS as previously recorded**, not rerun during this release-prep session. |
| Unit tests | Historical repository QA run, local process with mocks/pure functions; commands below | **PASS as previously recorded**, not rerun during this release-prep session. |
| Localnet integration | `npm run test:local` | **NOT PASSING / NOT COMPLETE**. The full-agent-duel focused run stopped before its test body: Agave 3.1.10 reported `Failed to parse ELF file: invalid file header` loading the v3 artifact. Other current Anchor cases were not run in this release-prep session. |

## Unit test suites recorded as passing

These tests run locally and use mock RPC or pure functions; they do not contact Devnet or prove the Anchor program works on-chain.

| Command | Test source | Coverage recorded |
| --- | --- | --- |
| `npm run sdk:test` | `clients/js/tests/agent-sdk.test.ts` | Six unsigned builders, caps, invalid inputs, insufficient-funds error mapping. |
| `npm run policy:test` | `clients/js/tests/policy.test.ts` | 1,500 deterministic states, turn gating, limits, concede decisions, expiry, patience, terminal rooms. |
| `npm run mandate:test` | `clients/js/tests/mandate.test.ts` | Signature and scope checks, malformed/tampered payloads, caps, expiry, replay, revocation, one-use approval. |
| `npm run keeper:test` | `clients/js/tests/keeper.test.ts` | Expiry actions, skips, simulation errors, rent/spend caps, wrong cluster, duplicate prevention. |
| `npm run demo:test` | `clients/js/tests/demo.test.ts` | Mint constraints/builders, cluster guard, opponent strategy, reset selection, simulate-before-send. |
| `npm run security:test` | `clients/js/tests/security.test.ts` | Untrusted NFT metadata, URI restrictions, bounded read retries. |

## Anchor integration cases

All cases below are defined in `tests/awan.ts` and require Localnet plus a compatible Agave/validator version. Current source was type-checked in the historical lint run, but no passing current Localnet suite is claimed. The full-agent-duel entry is the observed loader failure described above.

| Test name | Current evidence |
| --- | --- |
| `Rejects the seller from joining their own auction` | Not run in the current Localnet environment. |
| `Rejects NFT mints with nonzero decimals` | Not run in the current Localnet environment. |
| `Rejects a zero minimum reserve` | Not run in the current Localnet environment. |
| `Rejects a minimum reserve above the maximum` | Not run in the current Localnet environment. |
| `Rejects NFT mints whose supply is not one` | Not run in the current Localnet environment. |
| `Rejects NFT mints with an active mint authority` | Not run in the current Localnet environment. |
| `Rejects NFT mints with an active freeze authority` | Not run in the current Localnet environment. |
| `Create Duel` | Not run in the current Localnet environment. |
| `Both Bidders Join` | Not run in the current Localnet environment. |
| `Bidders Raise` | Not run in the current Localnet environment. |
| `Rejects concede by the off-turn bidder, seller, and outsider` | Not run in the current Localnet environment. |
| `Rejects a substituted refund destination signer` | Not run in the current Localnet environment. |
| `Rejects a substituted NFT destination; the refund destination is the signer` | Not run in the current Localnet environment. |
| `Rejects the same wallet from joining both bidder slots` | Not run in the current Localnet environment. |
| `Rejects concede when only one bidder has joined` | Not run in the current Localnet environment. |
| `Concede settles atomically, refunds both deposits correctly, and closes escrow` | Not run in the current Localnet environment. |
| `Concede immediately after both join pays exactly min_price and conserves lamports` | Not run in the current Localnet environment. |
| `Finalize with no raises pays exactly min_price and conserves lamports` | Not run in the current Localnet environment. |
| `Concede sweeps a donated vault lamport to the seller` | Not run in the current Localnet environment. |
| `Concede creates the missing winner NFT account and charges its rent to the conceder` | Not run in the current Localnet environment. |
| `Concede handles a winner whose standing bid equals max_price` | Not run in the current Localnet environment. |
| `Localnet full agent duel follows policy, one-use approval, raise, concede, and settlement` | **Failed before test body**: validator 3.1.10 could not load the v3 program (`invalid file header`). This is a harness/toolchain failure, not a passing test and not evidence of an assertion failure. |
| `Rejects a second concede after the room has closed` | Not run in the current Localnet environment. |
| `Settles after the bidding deadline` | Not run in the current Localnet environment. |
| `Finalize sweeps a donated vault lamport to the seller` | Not run in the current Localnet environment. |
| `Join Duel - refused once the duel is full` | Not run in the current Localnet environment. |
| `Cancels an expired one-bidder listing and returns the NFT and deposit` | Not run in the current Localnet environment. |
| `Cancel listing sweeps a donated vault lamport to the seller` | Not run in the current Localnet environment. |
| `Localnet keeper finalizes an expired duel and cancels an expired one-bidder listing` | Not run in the current Localnet environment. |

An older Localnet run recorded 14 passing cases under Agave 4.1.2, before the current integration additions. That historical result does not cover all cases listed above. Use a validator compatible with the current `build:local` ELF Flags `0x3`, then run `npm run test:local` to establish current results.

## Browser bundle and authority boundaries

- Ask first creates a local one-use approval; clicking Approve invokes the connected wallet's transaction signing path. The public site does not contain an MCP server, keeper command, or server-side mandate registry.
- The UI contains mandate message creation/revocation and policy recommendations. It does not load an agent keypair or sign with an agent wallet. Autopilot has no automatic transaction submission path; all bid transactions require a user click and connected-wallet signature.
- Bundle text scans found no `api-key` value, base58 secret-key string, or 64-byte keypair JSON. Generic `secret` and `private` strings are present in bundled React/Solana cryptography dependencies (for example Web3 Ed25519 helpers); they are code, not embedded key material. `MCP` and `Autopilot` strings are UI copy, not bundled server/execution services.
- This project has not received an independent external security audit. Devnet deployment facts in the README are maintainer-reported and were not independently queried in this offline run.
