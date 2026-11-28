# Awan pre-demo audit

**Scope:** critical/high findings and release blockers. Initial review was on 27 Nov 2026; this status was rechecked on 28 Nov. The min-bid fix is applied on `fix/min-bid`. The production build and offline preflight pass. Unit suites passed in the prior QA run but were not rerun during this status check. The Localnet integration suite is still incomplete, and the maintainer-reported Devnet byte comparison was not independently repeated. No Devnet transaction was sent. The latest Helius Devnet RPC attempt failed DNS resolution (`EAI_AGAIN`).

## Findings

### H-01 — Zero reserve permits a free NFT auction — fixed in `fix/min-bid`

- **Severity:** High
- **Location:** `programs/awan/src/instructions/create_duel.rs:63–64`; `join_duel.rs`; shared payout in `concede.rs`
- **What happened / who was affected:** Before this fix, `create_duel` allowed `min_price = 0`, so two bidders could join at zero and the first-turn bidder could concede. The seller would receive a zero winning bid while the other bidder received the NFT.
- **Proof / repro:** The pre-fix `create_duel` checked only `max_price > min_price`; `join_duel` accepts an opening bid equal to zero when the stored minimum is zero; shared payout transferred the selected standing bid to the seller. New tests now assert the specific zero-minimum error, reject an inverted range, and check exact-minimum payouts and lamport conservation. Localnet execution is still unavailable.
- **Fix:** `create_duel` now requires `min_price > 0` and `min_price <= max_price` with specific errors; shared settlement also rejects any winning bid below the stored reserve. The regression suite now checks zero and inverted ranges, immediate concede, and no-raise finalize. Localnet execution remains required.
- **Status:** Fixed in this branch. `MinBidMustBePositive`, `MinBidAboveMax`, and a shared `WinningBidBelowMin` guard are generated into the IDL/client. Build and unit checks pass; integration cases still need a compatible Localnet run.

### H-02 — Build architecture must match the target cluster

- **Severity:** High
- **Location:** `package.json`; `scripts/check-elf-flags.sh`; `scripts/test-local.sh`; `scripts/deploy-devnet.sh`
- **What happens / who is affected:** A local validator may require sBPF v3 while Devnet requires v0. Testing or deploying an artifact built for the other target can fail at load time. The earlier Devnet deployment attempt reported an unsupported required sBPF version.
- **Proof:** `npm run build:local` now runs `anchor build --arch v3` and verifies Flags `0x3`; `npm run build:devnet` runs `anchor build --arch v0` and verifies Flags `0x0`. Both commands were run successfully in this checkout. `test-local.sh` rebuilds local format, checks `0x3`, then skips Anchor's implicit rebuild. The deploy script checks `0x0`, prints the Devnet program ID, upgrade authority, and last-deployed slot, dumps the current program before deployment, and requires `--yes`.
- **Smallest fix:** Make each build and write path select and verify the target architecture explicitly.
- **Status:** Implemented outside `programs/`. The deployment script was not run; no Devnet transaction was sent.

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
- **Maintainer update (2026-11-28):** the maintainer reports an upgrade at slot `527123256` and a byte-for-byte comparison between the deployed dump and the v0 build. This offline release-prep task did not repeat the Devnet read or comparison; see the README verification snippet.

## Checks and evidence

- Program ID agrees in `declare_id!`, `Anchor.toml`, the committed frontend IDL/type under `app/src/idl/`, and generated JS program/PDA sources: `8vZNXTex9JmPAADsTXVwwfTfVXUjbLBaTtassLD8dqvN`. The ignored `target/idl/awan.json` is no longer tracked; the frontend does not import from `target/`.
- `npm run build:local`: **PASS**, Anchor `--arch v3`, Flags `0x3`.
- `npm run build:devnet`: **PASS**, Anchor `--arch v0`, Flags `0x0`; toolchain emitted non-fatal LTO/syscall warnings.
- `npm run build` (28 Nov): **PASS** for the Devnet-format Anchor artifact and frontend; Flags `0x0`. Anchor emitted existing LTO/syscall warnings, and Vite reports the existing ~1.03 MB minified chunk warning.
- `npm run lint` and `npm run test:unit`: **PASS in the prior QA run**, not rerun during this status check. They cover SDK builders, policy, mandate/approval, keeper, demo operations, and metadata/RPC security.
- `npm run test:local`: **NOT PASSING / NOT COMPLETE**. The focused full-agent-duel test stopped before its body when Agave 3.1.10 rejected the v3 artifact with `invalid file header`. Other current Anchor cases have no passing result in this run; Agave 4.1.2 was not available.
- Vercel clean clone: root `npm ci` passed with a Node 24 vs Node 22 engine warning; app `npm ci` failed on npm registry DNS (`EAI_AGAIN`). The app source build passed in a clone with existing workspace dependency directories linked, without `target/`, `.keys/`, or `.env.local`; this does not establish a clean install.
- Production preview: page, JS, CSS, and favicon returned HTTP 200. No headless browser was available, so console errors and responsive layouts were not visually verified.
- `npm run preflight` (28 Nov): **PASS**; clean Git status, Devnet-format Flags `0x0`, configured program ID and cluster, and credential scan.
- `scripts/deploy-devnet.sh`: **NOT RUN** as required. It now requires `--yes`; no Devnet transaction was sent.
- Devnet program lookup: **UNAVAILABLE** due RPC DNS failure. The maintainer reports upgrade slot `527123256` and a matching v0 artifact comparison, but this was not independently verified here. No Devnet transaction was sent.
- On-chain checks reviewed statically: `create_duel` now enforces `0 < min_price <= max_price`; `join_duel` requires each opening bid to meet the minimum; `raise` must beat the other standing bid and cannot exceed max; shared payout checks the winning bid is at least min. `finalize` and `concede` use that same helper. Existing and new payout/conservation integration tests were not run on-chain here.

## Items requiring disclosure or follow-up

- The demo NFTs minted by `mint:nft` are classic SPL one-of-one tokens with zero decimals and revoked mint authority; the program also requires no freeze authority. They have no Metaplex metadata. The minimum auction duration is 60 seconds, so a 2-minute demo is allowed.
- `demo:seed` checks both local recorded mints and the derived room address before creating a listing. `demo:reset` now refreshes active room addresses after a send and prunes closed rooms from local state; the pruning helper has a passing unit test. The actual Localnet transactions were not run here.
- Settlement sends the NFT directly to the winning bidder's wallet. There is no agent-wallet-to-owner forwarding flow. External agent signing is disabled in the browser; Autopilot is recommendation-only. Mandate signing/verification is off-chain and in-memory. The keeper is separate and can send only finalize/cancel-expired when explicitly invoked with `--send`.
- `.gitignore` ignores `.keys/`, `test-ledger/`, `target/`, and `.env*`. The supplied RPC credential was removed from the ignored `app/.env.local`; its RPC setting is blank. The app production bundle scan and preflight found no API credential URL, base58 key candidate, or keypair JSON. Generic `secret`/`private` text comes from React/Solana cryptography dependencies. Local keypair artifacts remain in ignored directories and were not opened; they are not in the clone or deployed bundle.
- Existing commit history contains auction/program work before the recent agent and concede work. The hackathon name and official eligibility rules were not supplied, so eligibility of pre-existing protocol work cannot be confirmed. Disclose the earlier protocol and identify the agent layer/concede work as the hackathon additions; check the organizer's rules before submission.
- `docs/DEMO.md` lists five likely live-demo failures and fallbacks. Recorded screens must carry a persistent `REPLAY` label and must not be described as live transactions.

## Recommended order before recording

1. Run the min-bid and full program integration suite on Localnet with the compatible Agave version.
2. From a networked machine, verify the deployed Devnet program account and compare its bytes to the newly built artifact; confirm the upgrade authority.
3. Only after those checks pass, decide whether an approved Devnet upgrade is needed and rehearse the seller-to-winner flow.
4. Review the remaining documented limitations and record the video with a clear live/replay label.
