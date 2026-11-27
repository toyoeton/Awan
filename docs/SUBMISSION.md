# Submission text

## Project chronology disclosure

The core Awan auction protocol predates this hackathon. Work built for this event includes the agent layer, the concede instruction and user flow, minimum-bid protections, and audit fixes. We are disclosing that chronology accurately; the current Devnet deployment has not been verified against this source build.

## Project description (150 words)

Awan is a two-bidder NFT auction on Solana. A seller escrows a supported one-of-one classic SPL NFT and sets a reserve and maximum. Two buyers each deposit the maximum, then take turns raising their bids. A bidder may concede; otherwise, anyone may settle after expiry. The program sends the NFT to the winner, pays the seller, and refunds both bidders according to their final bids. Ask first uses deterministic rules to recommend a bounded raise or concede. The bidder approves each action and signs with Phantom. Owners can sign auction-scoped mandates, which the MCP service verifies off-chain but cannot execute. A separate keeper simulates and settles expired auctions. Autopilot execution is not live: mandate and verification now, execution next. Awan's core protocol predates the hackathon; the agent layer, concede, minimum-bid protection, and audit fixes were built for the event. Current Devnet equivalence remains unverified. The MVP supports exactly two bidders.
