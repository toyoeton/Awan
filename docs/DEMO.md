# Awan demo script

The supplied build brief available in this repository context ends at Appendix A; it did not include Appendix B. This presenter script adapts the existing `DEMO_DAY.md` run of show and the current MVP behavior. Keep every screen and spoken claim consistent with the deployment actually being demonstrated.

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
