# Awan safety notes

## Scope and trust boundaries

Awan moves a classic SPL NFT and SOL through an Anchor program. The program validates immutable one-of-one mint facts, stores the auction state, constrains whose turn it is, and performs settlement. The frontend, SDK, policy, MCP process, RPC provider, wallet, and NFT metadata are outside the program's trust boundary.

Agent authorization is currently an off-chain control. Ask-first approval is held in one browser process, is bound to the room address and `created_at`, and is consumed once; the connected wallet still signs the Solana transaction. The UI can ask the owner wallet to sign a room-instance- and cluster-bound mandate, then copy the signed mandate for registration with the MCP server. The MCP process verifies it using an in-memory registry, but its runtime does not configure a transaction executor. A separate keeper can sign only settlement and expired-listing cancellation when explicitly run with `--send`; it is not an agent bidder. Autopilot is therefore a recommendation mode and cannot independently raise or concede. The in-memory registry is not production authorization storage; after a process restart, a still-valid signed mandate can be registered again.

## Threats and mitigations

| Threat | Mitigation in this build | Remaining limit |
| --- | --- | --- |
| Prompt injection in NFT name, description, or URI | Metadata is never included in policy or mandate input. Only bounded name/symbol/image display fields are selected. React renders strings as text, not HTML. Metadata URLs accept HTTPS/IPFS/Arweave forms, reject script/file/plain HTTP and common local/private literal hosts, disable redirects, use an 8-second timeout, and cap JSON text at 1 MB. | Hostname checks do not prevent DNS rebinding to a private address. Remote HTTPS hosts can still be unreliable or misleading. Artwork is external content. This project has no model prompt path today; if a narrator is added, keep metadata out of its input. |
| Malformed, stale, or forged mandate | Canonical message construction validates public keys, integer lamport strings, u64 amounts, expiry format, nonce format, cluster, program, duel address, and room creation time. Verification checks the owner Ed25519 signature, current room instance, agent, expiry, caps, and revocation. Ask-first checks the current room creation time and bid turn again before submitting. | The room clock is second-resolution. The registry is memory-only, has no authenticated production API, and is not atomic across processes. A still-valid signed mandate can be re-registered after a server restart. |
| Replayed mandate nonce | The registry claims a `(cluster, program, owner, nonce)` once and checks the claim on authorization. Unit tests cover replay rejection. | Claims disappear when the server restarts; use durable, atomic storage before production. |
| Double approval click or approval replay | Ask-first request state changes from pending to approved to consumed. A second resolve/consume fails before another instruction can be built. The wallet still signs the Solana transaction. | UI state is local to one browser tab and is not a server credential. |
| Agent signer has insufficient SOL | SDK execution returns a structured RPC error. The keeper estimates fee plus possible destination-account rent and enforces configured balance/spend caps. Simulation failures do not send. | No agent-bid executor is enabled in the MCP runtime. Keeper signing is limited to finalize/cancel-expired operations. A future bidder signer needs funding checks, per-room caps, monitoring, and explicit owner revocation before it can send. |
| Transient RPC read failure | SDK room and room-list reads retry up to three times with bounded exponential delays. Keeper watch mode uses exponential run-level backoff. | A persistently unavailable RPC still fails closed. Writes are not automatically retried. |
| Duplicate settlement after timeout | Keeper re-reads room and cluster time before sending and simulates again. If confirmation times out after a successful close, the next scan no longer finds the room; repeated operations on a closed room fail. Mocked-RPC tests cover this case. | A caller may have to inspect a signature after an ambiguous timeout. Do not blindly resubmit a new transaction. |
| Wrong cluster or endpoint | Demo and keeper commands reject clusters outside Devnet/Localnet. CLI Devnet requires the official `api.devnet.solana.com` hostname; Localnet requires loopback. The Devnet deploy script explicitly selects Devnet and prints artifact ELF Flags before deploying. | Custom Devnet RPC providers are not accepted by the CLI guard. Check the printed cluster and artifact flags before any explicit `--send`. The browser endpoint should also remain on Devnet or Localnet. |
| NFT supply or authority changes | `create_duel` requires classic SPL Token, decimals 0, supply 1, mint authority `None`, and freeze authority `None`. Listing escrow and payout are atomic program instructions. | Token-2022 and Metaplex Core are unsupported. Metadata authenticity is not part of NFT ownership or auction settlement. |
| Zero or inverted auction reserve | `create_duel` requires a positive minimum and a maximum at least as high as the minimum. `join_duel` requires each opening bid to meet the minimum, and shared settlement rejects a winning bid below it. | There is no additional minimum SOL floor; the seller chooses the reserve. The new integration tests need to be run on Localnet. |
| Auction account or caller substitution | Anchor account constraints validate room/vault PDAs, stored seller/mint/bidders, signer turn, and token-account ownership. SDK builders derive room and vault addresses from stored inputs. | Review account constraints again whenever a new instruction is added. |
| User misunderstands escrow or deposit | UI and docs state that each bidder locks the full `max_price`, not only their current bid. Settlement is a separate transaction after the timer. | A winning settlement may create a recipient ATA and charge the caller rent; the current UI flow should make transaction review explicit. |
| NFT is expected to forward from an agent wallet to its owner | Settlement transfers the NFT directly to the winning bidder's token account. | There is no forwarding feature. External agent signing is disabled in the browser, so a configured agent wallet different from the connected wallet cannot place the browser bid. |

## Transaction rules

- Build and simulate before an explicit send where the tool supports simulation.
- Do not sign or send Devnet transactions until the current program upgrade is confirmed.
- Never put private keys or seed phrases in source, documentation, tracked `.env` files, or command output. Use an ignored `.keys/` file or a secret manager.
- `npm run test:local` is the only Anchor integration entrypoint. It refuses to run without Localnet and overrides the Devnet default in `Anchor.toml`.
- Only Devnet and Localnet are supported by the current app/agent tooling; mainnet is unsupported. The current source build is not verified against the historical Devnet deployment reference.
- Do not use the demo commands with mainnet RPC. Mainnet is not supported by the program, UI agent, keeper, or demo tools.

## Before mainnet

Require an independent program audit, a reviewed on-chain delegate design, persistent and concurrency-safe mandate state, API authentication and authorization, agent key custody and revocation procedures, RPC failover, monitoring and incident response, wallet UX review, and a complete deployment/upgrade rehearsal. Do not expose a server-side signer until those controls exist and have been reviewed.

## Project provenance

Repository history shows the base auction protocol predates the current agent work. The agent layer and current turn-based concede settlement were added later, while an earlier concede implementation also exists in history. Check the specific hackathon's rules before submission; its name and official eligibility rules were not provided for this audit.
