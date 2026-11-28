# Submission copy

## One-liner

Awan is a two-bidder Solana NFT auction with escrow, turn-based bidding, on-chain settlement, and wallet-approved agent recommendations.

## 140-word description

Awan is a two-bidder NFT auction on Solana. Sellers escrow classic SPL one-of-one NFTs and set price bounds. Two distinct buyers deposit the maximum price and take turns bidding. After expiry, anyone can settle: the winner gets the NFT, the seller gets the winning bid, and unused or losing deposits return. Ask first adds deterministic recommendations while keeping signing authority with the bidder. The user reviews and approves an action, then signs with the connected wallet. Mandates can be signed and verified off-chain; the MCP service does not execute bids, and its registry is in memory. This prototype targets Devnet. Autopilot execution is not live. Token-2022, Metaplex Core, durable history, on-chain agent authorization, and mainnet readiness remain future work. The core protocol predates the hackathon; the agent layer, concede flow, min-bid protection, and audit fixes were built for the event.

Word count: 140, counting whitespace-separated terms.

## 60-word description

Awan runs two-bidder Solana NFT auctions with escrow and timed, turn-based bids. Sellers set price limits, and each buyer deposits the maximum amount before bidding. Settlement transfers the NFT and distributes SOL. Ask first recommends actions; the connected bidder approves and signs. Mandates are verified off-chain. Autopilot execution is not live; only classic SPL one-of-one NFTs are supported on Devnet.

Word count: 60, counting whitespace-separated terms.

## 280-character version

Awan is a two-bidder Solana NFT auction with escrow, timed bidding, and on-chain settlement. Ask first recommends bounded bids; the connected wallet approves and signs. Autopilot execution is not live.

Character count: 194, including spaces and punctuation.

## Tech stack

- Solana, Anchor, Rust, and the Awan on-chain program.
- React, TypeScript, Vite, Anchor JS, and Solana Wallet Standard.
- Deterministic bidding policy and off-chain mandate signing/verification.
- Codama-generated TypeScript client and a separate stdio MCP service.
- Node.js scripts for Localnet tests, demo preparation, and the optional settlement keeper.

## Judge questions and answers

1. **What problem does Awan address?** Fixed-price listings cannot discover competing willingness to pay. Awan gives two buyers a shared timed auction whose escrow and settlement are enforced by a Solana program.
2. **How does a room work?** A seller escrows an eligible NFT and sets positive minimum and maximum prices. Two distinct bidders each lock the maximum; they take turns raising until time expires or a bidder concedes.
3. **Who controls the NFT and SOL?** The program holds the NFT and deposits in escrow. A valid settle or concede instruction transfers the NFT and pays/refunds SOL atomically according to the stored room state.
4. **What does the agent do?** Ask first computes deterministic bounded recommendations. The user approves an action and the connected wallet signs the transaction. Mandates are signed and verified off-chain; no agent transaction executor is enabled.
5. **Is Autopilot live?** No. Mandate signing and verification exist; autonomous execution is next. The separate keeper is for expired settlement/cancellation only and requires explicit send mode.
6. **What are the limits?** Devnet prototype; exactly two bidders; classic SPL one-of-one NFTs with no mint or freeze authority; no Token-2022 or Metaplex Core, persistent room history, on-chain agent authorization, or independent external audit. The full local agent-duel integration test still needs a compatible Agave run.

## Links checklist

- [ ] Source repository URL.
- [ ] Public demo URL, if published.
- [ ] Program explorer link: https://explorer.solana.com/address/8vZNXTex9JmPAADsTXVwwfTfVXUjbLBaTtassLD8dqvN?cluster=devnet
- [ ] Demo video link after a complete manual rehearsal: `<<CONFIRM>>`.
- [ ] Confirm the event accepts a protocol that predates the hackathon.
