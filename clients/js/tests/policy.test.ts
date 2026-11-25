import assert from "node:assert/strict";
import { Keypair } from "@solana/web3.js";
import { CONCEDE_DISCRIMINATOR } from "../src/generated/instructions/concede";
import { AwanClient, AgentMandate, DuelView } from "../src/agent-sdk";
import { decide, PolicyState, PolicyStrategy, transactionForDecision } from "../src/policy";

const pk = () => Keypair.generate().publicKey.toBase58();
const seller = pk(); const mint = pk(); const duel = pk();
const agent = pk(); const opponent = pk();
const roomBase: DuelView = {
  address: duel, seller, nftMint: mint, minPrice: 1n, maxPrice: 10_000n,
  bidderA: agent, bidderB: opponent, bidA: 100n, bidB: 90n, turn: agent,
  currentBid: 100n, nextBidMinimum: 101n, durationSeconds: 300n, createdAt: 1n,
  endsAt: 2_000_000_000n, status: "bidding", rawStatus: "open",
};
const baseMandate: AgentMandate = { id: "test", agent, duel, cluster: "devnet", maxBid: 10_000n,
  perRaiseLimit: 10_000n, expiresAt: 2_000_000_000, revoked: false };
const baseStrategy: PolicyStrategy = { maxBid: 10_000n, valuation: 10_000n, minIncrement: 5n,
  aggression: 0, patience: 0, walkAway: 1 };

function state(room = roomBase, changes: Partial<PolicyState> = {}): PolicyState {
  return { room, cluster: "devnet", nowSeconds: 1_000_000, secondsOnTurn: 20, ...changes };
}

function propertyChecks() {
  let seed = 0x71a9;
  const random = (max: number) => {
    seed = (seed * 48271) % 0x7fffffff;
    return seed % max;
  };
  for (let i = 0; i < 1500; i += 1) {
    const currentBid = BigInt(random(20_000) + 1);
    const roomMax = currentBid + BigInt(random(2_000) + 1);
    const isTurn = random(2) === 0;
    const now = 1_000_000;
    const mandateMax = BigInt(random(25_000) + 1);
    const perRaiseLimit = BigInt(random(5_000));
    const strategyMax = BigInt(random(25_000) + 1);
    const room: DuelView = { ...roomBase, bidderA: agent, bidderB: opponent,
      bidA: currentBid, bidB: currentBid > 1n ? currentBid - 1n : 0n,
      currentBid, maxPrice: roomMax, turn: isTurn ? agent : opponent,
      status: "bidding", rawStatus: "open" };
    const mandate: AgentMandate = { ...baseMandate, maxBid: mandateMax, perRaiseLimit,
      expiresAt: now + 100 };
    const strategy: PolicyStrategy = { ...baseStrategy, maxBid: strategyMax,
      valuation: BigInt(random(25_000) + 1), minIncrement: BigInt(random(500) + 1),
      aggression: random(1001) / 1000, walkAway: random(1001) / 1000,
      patience: random(20) };
    const decision = decide(state(room, { nowSeconds: now, secondsOnTurn: random(25) }), mandate, strategy);

    if (!isTurn) assert.equal(decision.action, "none", "policy must not act off-turn");
    if (decision.action === "raise") {
      assert.ok(isTurn);
      assert.ok(decision.amount! > currentBid);
      assert.ok(decision.amount! <= mandate.maxBid);
      assert.ok(decision.amount! <= strategy.maxBid);
      assert.ok(decision.amount! <= room.maxPrice);
      assert.ok(decision.amount! - currentBid <= mandate.perRaiseLimit);
    }
    if (decision.action === "concede") {
      assert.ok(isTurn);
      const ratioScaled = BigInt(Math.round(strategy.walkAway * 1_000_000));
      const walkAwayPassed = currentBid * 1_000_000n > strategy.valuation! * ratioScaled;
      const minRaise = currentBid + strategy.minIncrement > room.minPrice ? currentBid + strategy.minIncrement : room.minPrice;
      const cap = [mandate.maxBid, strategy.maxBid, room.maxPrice, currentBid + mandate.perRaiseLimit].reduce((a, b) => a < b ? a : b);
      assert.ok(walkAwayPassed || minRaise > cap, "concede requires walk-away or a binding cap");
    }
  }
}

function namedCases() {
  const walkAwayState = state({ ...roomBase, currentBid: 81n, bidA: 81n, bidB: 80n });
  const walkAway = decide(walkAwayState, { ...baseMandate, maxBid: 9_000n },
    { ...baseStrategy, maxBid: 9_000n, valuation: 100n, walkAway: 0.8 });
  assert.equal(walkAway.action, "concede");

  const cappedMandate = { ...baseMandate, maxBid: 100n };
  const capDecision = decide(state(), cappedMandate, { ...baseStrategy, maxBid: 500n, valuation: 500n });
  assert.equal(capDecision.action, "concede");
  const concedeTx = transactionForDecision(new AwanClient({} as never), roomBase, cappedMandate, capDecision);
  assert.ok(concedeTx);
  assert.deepEqual(Buffer.from(concedeTx.instructions[0].data.subarray(0, 8)), Buffer.from(CONCEDE_DISCRIMINATOR));

  assert.equal(decide(state(roomBase, { secondsOnTurn: 0 }), baseMandate,
    { ...baseStrategy, patience: 5 }).action, "hold");
  assert.equal(decide(state(roomBase, { nowSeconds: baseMandate.expiresAt }), baseMandate, baseStrategy).action, "none");
  assert.equal(decide(state({ ...roomBase, status: "ended" }), baseMandate, baseStrategy).action, "none");
  assert.throws(() => decide(state(), baseMandate, { ...baseStrategy, aggression: 1.1 }));
}

propertyChecks();
namedCases();
console.log("Policy checks passed: 1,500 generated states plus walk-away, mandate-cap concede mapping, patience, expiry, terminal, and invalid-strategy cases.");
