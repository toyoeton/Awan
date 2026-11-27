# Awan demo script

The supplied build brief available in this repository context ends at Appendix A; it did not include Appendix B. This presenter script adapts the existing `DEMO_DAY.md` run of show and the current MVP behavior. Keep every screen and spoken claim consistent with the deployment actually being demonstrated.

## Two-minute live script

Use a pre-tested Localnet session until the current Devnet deployment is verified. Prepare one active room for the Ask-first raise and concede, plus one already-expired room for the keeper. If using a recording, keep a persistent **REPLAY** label on screen.

| Time | Presenter action and words |
| --- | --- |
| 0:00–0:12 | “Awan is a two-person NFT auction on Solana. The seller escrows one supported NFT, two bidders compete, and settlement pays the seller and transfers the NFT to the winner.” |
| 0:12–0:27 | Show the active room: NFT, reserve, maximum, bidders, current bid, and turn. “Each bidder locks the full maximum-price deposit. The program holds the NFT in escrow.” State the cluster shown on screen. |
| 0:27–0:47 | Show Ask first proposing a bounded raise. Approve the exact amount, review the Phantom transaction prompt, and sign. Show the transaction result and refreshed bid. “The agent proposed; I approved; my wallet signed.” |
| 0:47–1:00 | Connect or use the prepared opponent wallet to raise. Show the turn changing. Explain that the agent acts only when its wallet has the turn. |
| 1:00–1:18 | Show the policy recommend concede after the rival's bid exceeds the agent's cap. Approve concede in Ask first and sign in Phantom. |
| 1:18–1:32 | Show the closed room and verify the winner token account, seller payment, and returned deposits. “Concede ends the duel and settles escrow atomically.” |
| 1:32–1:47 | On the separate expired room, show the keeper simulation, then its explicitly requested settlement on the same labeled Localnet. Show the resulting signature and closed room. |
| 1:47–1:56 | Sign a scoped mandate with Phantom and show the MCP registry verifying its wallet signature, room, cluster, and limits. “This is off-chain verification; the MCP server does not execute bids.” |
| 1:56–2:00 | “Autopilot execution is not live: mandate and verification now, execution next.” |

Do not call the Localnet flow Devnet. Do not show Autopilot submitting a transaction. If the prepared rooms, wallet prompt, or settlement cannot be demonstrated, switch to the clearly labeled replay and describe it as recorded.

## Before presenting

- Confirm which cluster the app and wallet show. The current program upgrade has not been verified as deployed to Devnet, so use Localnet or a clearly labeled recording until that check is complete.
- Prepare a seller wallet, two different bidder wallets, an eligible classic SPL NFT (zero decimals, supply one, no mint or freeze authority), and enough SOL for deposits and transaction fees.
- Confirm the NFT is in the seller wallet, the auction room is visible, and both bidders understand each one locks the full maximum price.
- Do not show secret keys or recovery phrases. If a wallet, RPC, or transaction fails, stop and explain the state; do not claim success without checking the resulting accounts.

## Presenter run of show

### 1. Introduce Awan

“Awan is a two-bidder NFT auction on Solana. Two buyers compete for one NFT, and on-chain settlement sends the NFT to the winner and the winning payment to the seller.”

### 2. Show the auction room

Open the room in the app. Point out the NFT, minimum and maximum prices, auction timer, bidder slots, current bid, and whose turn it is. Explain that the room is a program-derived on-chain account and that the program controls the escrowed NFT.

### 3. Show the seller and escrow flow

Create or open a prepared listing and show the NFT moving from the seller’s token account into program-controlled escrow. State that the MVP accepts classic SPL one-of-one NFTs with immutable supply and authorities; Token-2022 and Metaplex Core are not supported.

### 4. Fill both bidder slots

Connect bidder one and then bidder two. Show each bidder joining with the required maximum-price deposit. Explain that bids update the room state while the deposit remains locked, and that the bidder wallets must be different from each other and the seller.

### 5. Demonstrate agent controls

Open the agent panel and show the selected mode, preset, maximum bid, and current decision. In Ask first mode, show the proposed amount and require the bidder’s one-use approval before reviewing and signing in the wallet. Explain that the policy is deterministic and that NFT metadata is not an agent instruction. Autopilot currently makes recommendations; it does not autonomously submit transactions.

### 6. Finish the duel

Show the second bidder’s response and turn change. If using the concede path, explain that only the bidder whose turn it is can concede while the duel is active; the other bidder receives the NFT and the standing bid is paid to the seller. Otherwise, wait for expiry and submit the separate settlement transaction.

### 7. Verify the outcome

Show the final room state and transaction signature. Verify the NFT token account owner, seller payment, winner’s unused deposit refund, and losing bidder’s returned deposit. Close with the current limitations and roadmap: verify the Devnet deployment, complete a full rehearsed flow, add audited on-chain agent authorization, then evaluate additional NFT standards and mainnet readiness.

## If the live path is unavailable

Use a recording or Localnet demonstration and identify it clearly. Do not switch to a different cluster without telling the audience, and do not present a historical deployment signature as proof that the current source is deployed. The existing demo notes include a historical Devnet deployment reference, but it does not establish that later program changes are live.

Keep a persistent **REPLAY** label on every recorded screen or clip. Narrate it as a recording and do not present recorded wallet prompts, signatures, or balances as live events.

## Likely demo failures and fallbacks

| Failure | Fallback |
| --- | --- |
| Devnet RPC is unreachable or rate-limited | Switch to a pre-tested Localnet session and say it is Localnet, or use a clip with a persistent **REPLAY** label. |
| Phantom is disconnected or rejects a signature | Reconnect and retry once; if it still fails, use the labeled replay and explain that no transaction was submitted. |
| Current program build is missing or differs from the deployed program | Stop the live flow. Use Localnet with the verified v0 build or a labeled replay; do not claim the Devnet deployment is current. |
| NFT has the wrong mint rules or is not in the seller wallet | Use the preflight-checked demo mint and seller wallet. If that is unavailable, show the prepared room in a labeled replay. |
| A bidder lacks the max-price deposit, or the turn/timer has moved on | Use pre-funded bidder wallets and a fresh prepared room. If the room is no longer eligible, stop and use a labeled replay rather than improvising a transaction. |

## Demo commands

Demo commands default to simulation. Use `--send` only after checking the printed cluster, wallet, room, and transaction details and confirming that the currently deployed program is the intended build. This project’s current release preparation has not authorized Devnet sends.

```sh
# Localnet examples; start a compatible local validator first.
AWAN_CLUSTER=localnet npm run mint:nft -- 1 <owner-wallet-address>
AWAN_CLUSTER=localnet npm run demo:seed
AWAN_CLUSTER=localnet npm run demo:opponent -- <auction-room-address>
AWAN_CLUSTER=localnet npm run demo:reset
```

Add `--send` to an individual command only when you intend to write to that selected Localnet. For complete setup and safety notes, see the root README and [SAFETY.md](SAFETY.md).
