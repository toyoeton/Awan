# Awan pre-demo audit

**Scope:** critical/high findings only. Reviewed current source and scripts on 27 Nov 2026. No program source was changed and no Devnet transaction was sent. The current Devnet state could not be read because this environment cannot resolve `api.devnet.solana.com`.

## Findings

### H-01 — Zero reserve permits a free NFT auction

- **Severity:** High
- **Location:** `programs/awan/src/instructions/create_duel.rs:63`; `join_duel.rs:20–23`; `concede.rs:237–243`
- **What happens / who is affected:** `create_duel` only requires `max_price > min_price`; it accepts `min_price = 0`. Both colluding bidders can join with `opening_bid = 0`. Bidder A has the first turn and can immediately concede. Bidder B receives the NFT while the seller receives a zero winning bid. The vault refunds deposits, but none of that is paid to the seller.
- **Proof / repro:** Create a valid immutable one-of-one NFT listing with `min_price=0`, `max_price=1_000_000_000`; have two distinct bidders join at `opening_bid=0`; bidder A calls `concede`. The code's checks all pass, `bid_b` is zero, and `settle_payout` transfers zero to the seller. A test was added to `tests/awan.ts` expecting zero-reserve listing rejection; it is type-checked but could not be run without Localnet.
- **Smallest fix:** Require `min_price > 0` in `create_duel`, then run the new rejection test and the full Localnet suite. **Do not apply until reviewed.**
- **Status:** Program change is intentionally pending your review.

### H-02 — The normal build command targets sBPF v3, not the Devnet-compatible v0 artifact

- **Severity:** High
- **Location:** `package.json:10`; Anchor CLI default reported by `anchor build --help`
- **What happens / who is affected:** `npm run build` invokes bare `anchor build`. Installed Anchor 1.2.0 defaults to `--arch v3`; the earlier deployment attempt in this project already failed because the Devnet loader did not enable the executable's required sBPF version. A successful default build therefore does not prove the artifact is deployable to the target cluster.
- **Proof:** `anchor build --help` reports default architecture `v3`. `backup-awan-devnet.so` has ELF Flags `0x3`; `anchor build --arch v0` succeeded and produced Flags `0x0`. `target/deploy/awan.so` and `awan-devnet-v0.so` have the same SHA-256 in this checkout. The full v0 build was run during this audit.
- **Smallest fix:** Make the named Devnet build use `anchor build --arch v0`; have any deployment command print and reject nonzero ELF Flags before it can deploy.
- **Status:** Fixed outside `programs/`: `npm run build` now uses `--arch v0`; `npm run deploy:devnet` prints Flags and checks v0 before any explicit `--send`. The deploy command was not run with `--send`.

### H-03 — Custom RPC cluster checks trust hostname text

- **Severity:** High
- **Location:** `clients/js/src/demo.ts:23–30`; `scripts/keeper.ts:74–79`
- **What happens / who is affected:** Demo and keeper send modes infer Devnet from a hostname containing the word `devnet`; they do not verify the RPC's genesis hash. For example, `https://devnet.example` passes the demo guard. If a user-controlled endpoint with that name routes to another cluster, `--send` can write to the wrong cluster while the tool prints `devnet`.
- **Proof / repro:** `assertDemoEndpoint("devnet", "https://devnet.example")` passes by inspection of the hostname predicate. The keeper uses a similar substring check.
- **Smallest fix:** Accept only the canonical Devnet RPC hostname or loopback Localnet; if custom RPC support is required, verify its genesis hash. Add tests for a misleading Devnet hostname and non-HTTP URL.
- **Status:** Mitigated outside `programs/`: demo and keeper CLI now require the exact official Devnet host or loopback Localnet; tests reject misleading hostnames and non-HTTP endpoints. RPC identity could not be checked against live Devnet due DNS failure.

### H-04 — Room-scoped approvals can survive a re-list at the same PDA

- **Severity:** High
- **Location:** `clients/js/src/mandate-format.ts:41–52`; `clients/js/src/mandate.ts:81–108`; `app/src/App.tsx:515–529`
- **What happens / who is affected:** The room PDA is derived from mint and seller, so re-listing the same NFT reuses the address. A mandate signs that address but no room creation/end-time identity. An unexpired old mandate therefore authorizes the new room. The Ask-first request also stores only the room address; `approveRaise` consumes the saved amount and builds a transaction against the current room at that PDA without checking the room instance. A user may approve an old room's still-visible card after relisting and submit that amount into the new auction if the program's turn/bid checks allow it.
- **Proof / repro:** Sign and register a mandate (or create an Ask-first pending approval), close the room, re-list the same mint from the same seller before expiry, then authorize/propose or approve while the new room is at the same PDA. The mandate message/context and UI approval checks compare the reused PDA, not a creation timestamp. The MCP runtime currently has no transaction executor, so mandate use there cannot send a bid in this build; the browser Ask-first path does submit with the connected wallet after approval.
- **Smallest fix:** Bind mandates and approvals to a room instance value such as `created_at` (and verify it against the freshly read room immediately before building/signing); reject stale requests. Add re-list/replay tests.
- **Status:** Fixed outside `programs/`: mandates now sign and verify `roomCreatedAt`, and Ask-first raises/concedes re-check the live room timestamp. The second-resolution timestamp and restartable in-memory nonce registry remain limitations.

### H-05 — Devnet deployment and current source equivalence are unverified

- **Severity:** High release blocker
- **Location:** Devnet program `8vZNXTex9JmPAADsTXVwwfTfVXUjbLBaTtassLD8dqvN`; `README.md` deployment reference
- **What happens / who is affected:** A demo cannot safely claim the current build is live on Devnet until the program account and deployed bytes are checked. The repo's recorded transaction is historical and does not prove that current source is deployed.
- **Proof:** `solana program show --url devnet 8vZNXTex9JmPAADsTXVwwfTfVXUjbLBaTtassLD8dqvN` and a read-only `getAccountInfo` request both failed because this environment could not resolve `api.devnet.solana.com`. This is an RPC access failure, not proof that the account is absent.
- **Smallest fix:** From a network that reaches Devnet, read the program account, dump its program bytes, compare them with the verified `--arch v0` artifact, and confirm the upgrade authority. Do not claim deployment until those checks pass. No transaction was sent here.

## Checks and evidence

- Program ID agrees in `declare_id!`, `Anchor.toml`, `target/idl/awan.json`, and the generated JS program/PDA sources: `8vZNXTex9JmPAADsTXVwwfTfVXUjbLBaTtassLD8dqvN`.
- `NO_DNA=1 anchor build --arch v0`: **PASS**, Flags `0x0`; toolchain emitted non-fatal LTO/syscall warnings.
- `npm run lint`: **PASS**; this type-checks the new zero-reserve test but does not execute Anchor tests.
- `npm run test:unit`: **PASS** (SDK, policy, mandates/approvals, keeper, demo operations, metadata/RPC security).
- `npm --prefix app run build`: **PASS**, with the existing ~1.03 MB minified chunk warning.
- `npm run test:local`: **NOT RUN**; the guard refused because `127.0.0.1:8899` was unavailable. Installed validator is Agave 3.1.10; Agave 4.1.2 is not installed. No Anchor integration tests passed in this audit.
- Devnet program lookup: **UNAVAILABLE** due DNS failure. No Devnet transaction was sent.
- On-chain checks reviewed statically: positive `min_price` would be enforced by `join_duel`; `finalize` and `concede` choose the same winner across the normal turn sequence; both reject/accept at the shared `ends_at` boundary (`concede` requires `<`, `finalize` requires `>=`). Deposits are fixed at `max_price`, and the shared payout returns the winning bidder's remainder and the other bidder's full deposit. Existing tests cover donation sweeps for concede/finalize/cancel, but were not run on-chain here.

## Items requiring disclosure or follow-up

- The demo NFTs minted by `mint:nft` are classic SPL one-of-one tokens with zero decimals and revoked mint authority; the program also requires no freeze authority. They have no Metaplex metadata. The minimum auction duration is 60 seconds, so a 2-minute demo is allowed.
- `demo:seed` checks both local recorded mints and the derived room address before creating a listing. `demo:reset` now refreshes active room addresses after a send and prunes closed rooms from local state; the pruning helper has a passing unit test. The actual Localnet transactions were not run here.
- Settlement sends the NFT directly to the winning bidder's wallet. There is no agent-wallet-to-owner forwarding flow. External agent signing is disabled in the browser; Autopilot is recommendation-only. Mandate signing/verification is off-chain and in-memory. The keeper is separate and can send only finalize/cancel-expired when explicitly invoked with `--send`.
- `.gitignore` ignores `.keys/`, `test-ledger/`, `target/`, and now `.env*`. Local ignored key material exists in `.keys/`, `test-ledger/`, and `target/deploy/`; none was opened or printed. No tracked secret paths were found in git history. The generated app bundle still needs a credential scan before recording/sharing.
- Existing commit history contains auction/program work before the recent agent and concede work. The hackathon name and official eligibility rules were not supplied, so eligibility of pre-existing protocol work cannot be confirmed. Disclose the earlier protocol and identify the agent layer/concede work as the hackathon additions; check the organizer's rules before submission.
- `docs/DEMO.md` lists five likely live-demo failures and fallbacks. Recorded screens must carry a persistent `REPLAY` label and must not be described as live transactions.

## Recommended order before recording

1. Fix and test the zero-reserve rule; have the program change reviewed before editing `programs/`.
2. Switch the default Devnet build to sBPF v0 and add a deploy-time Flags check.
3. Bind mandates and Ask-first approvals to a unique room instance; add stale-approval/re-list tests.
4. Verify RPC cluster identity by genesis hash and test wrong-cluster rejection.
5. Run the full suite using the required Agave 4.1.2 Localnet, then verify deployed Devnet bytes from a networked machine. Record the demo only after both checks.
