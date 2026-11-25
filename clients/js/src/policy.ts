import { Transaction } from "@solana/web3.js";
import { AwanClient, AgentMandate, AwanSdkError, DuelView } from "./agent-sdk";

export type PolicyAction = "raise" | "hold" | "concede" | "none";
export type PolicyDecision = { action: PolicyAction; amount?: bigint; reasons: string[] };
export type PolicyStrategy = {
  /** Strategy-side spending cap. The effective cap is the lowest of this, the mandate, and the listing. */
  maxBid: bigint;
  /** If omitted, maxBid is also used as the valuation for walkAway. */
  valuation?: bigint;
  minIncrement: bigint;
  aggression: number;
  patience: number;
  walkAway: number;
};
export type PolicyState = {
  room: DuelView;
  cluster: "devnet" | "localnet";
  nowSeconds: number;
  /** Seconds since this process first observed the current turn. */
  secondsOnTurn: number;
};

const RATIO_SCALE = 1_000_000n;
function minBigInt(...values: bigint[]): bigint { return values.reduce((smallest, value) => value < smallest ? value : smallest); }
function maxBigInt(...values: bigint[]): bigint { return values.reduce((largest, value) => value > largest ? value : largest); }

function validate(state: PolicyState, mandate: AgentMandate, strategy: PolicyStrategy) {
  if (!Number.isFinite(strategy.aggression) || strategy.aggression < 0 || strategy.aggression > 1) {
    throw new AwanSdkError("INVALID_INPUT", "Aggression must be between 0 and 1.");
  }
  if (!Number.isFinite(strategy.walkAway) || strategy.walkAway < 0 || strategy.walkAway > 1) {
    throw new AwanSdkError("INVALID_INPUT", "walkAway must be between 0 and 1.");
  }
  if (!Number.isFinite(strategy.patience) || strategy.patience < 0 || !Number.isFinite(state.secondsOnTurn) || state.secondsOnTurn < 0) {
    throw new AwanSdkError("INVALID_INPUT", "Patience and secondsOnTurn must be nonnegative finite numbers.");
  }
  if (strategy.maxBid <= 0n || strategy.minIncrement <= 0n || mandate.maxBid <= 0n ||
      (strategy.valuation !== undefined && strategy.valuation <= 0n)) {
    throw new AwanSdkError("INVALID_INPUT", "Bid caps, valuation, and minimum increment must be positive.");
  }
  if (mandate.perRaiseLimit < 0n) throw new AwanSdkError("INVALID_INPUT", "Mandate perRaiseLimit cannot be negative.");
}

/** Pure policy: it never builds, signs, or sends a transaction. */
export function decide(state: PolicyState, mandate: AgentMandate, strategy: PolicyStrategy): PolicyDecision {
  validate(state, mandate, strategy);
  const { room } = state;
  if (mandate.revoked || mandate.expiresAt <= state.nowSeconds) {
    return { action: "none", reasons: ["The mandate is revoked or expired."] };
  }
  if (mandate.cluster !== state.cluster || mandate.duel !== room.address) {
    return { action: "none", reasons: ["The mandate does not match this cluster and auction room."] };
  }
  if (room.status !== "bidding") {
    return { action: "none", reasons: ["The auction is not in an active bidding state."] };
  }
  if (room.turn !== mandate.agent) {
    return { action: "none", reasons: ["It is not the agent's turn."] };
  }

  const valuation = strategy.valuation ?? strategy.maxBid;
  const walkAwayRatio = BigInt(Math.round(strategy.walkAway * Number(RATIO_SCALE)));
  if (room.currentBid * RATIO_SCALE > valuation * walkAwayRatio) {
    return { action: "concede", reasons: ["The current price is above the strategy's walk-away valuation threshold."] };
  }

  const effectiveCap = minBigInt(strategy.maxBid, mandate.maxBid, room.maxPrice);
  const minimumRaise = maxBigInt(room.currentBid + strategy.minIncrement, room.minPrice);
  const maximumByRaiseLimit = room.currentBid + mandate.perRaiseLimit;
  const maximumAllowed = minBigInt(effectiveCap, maximumByRaiseLimit);
  if (minimumRaise > maximumAllowed) {
    return { action: "concede", reasons: ["The next legal raise would exceed the active bid or per-raise mandate cap."] };
  }
  if (state.secondsOnTurn < strategy.patience) {
    return { action: "hold", reasons: [`Wait until the ${strategy.patience}s patience interval has elapsed.`] };
  }

  const aggressionPpm = BigInt(Math.round(strategy.aggression * Number(RATIO_SCALE)));
  const headroom = maximumAllowed - minimumRaise;
  const amount = minimumRaise + (headroom * aggressionPpm) / RATIO_SCALE;
  return { action: "raise", amount, reasons: [
    `It is the agent's turn; the raise is within the strategy, listing, and mandate limits.`,
  ] };
}

/** Maps a policy raise/concede to the corresponding unsigned SDK transaction. */
export function transactionForDecision(client: AwanClient, room: DuelView, mandate: AgentMandate, decision: PolicyDecision): Transaction | null {
  if (decision.action === "raise") {
    if (room.turn !== mandate.agent || decision.amount === undefined || decision.amount <= room.currentBid ||
        decision.amount > mandate.maxBid || decision.amount > room.maxPrice ||
        decision.amount - room.currentBid > mandate.perRaiseLimit) {
      throw new AwanSdkError("INVALID_INPUT", "Policy raise is off-turn or exceeds the active mandate.");
    }
    return client.buildRaise({ bidder: mandate.agent, duel: room.address, newBid: decision.amount });
  }
  if (decision.action === "concede") {
    if (room.turn !== mandate.agent || room.status !== "bidding") {
      throw new AwanSdkError("INVALID_INPUT", "Policy concede is off-turn or the auction is not active.");
    }
    return client.buildConcede({ conceder: mandate.agent, room });
  }
  return null;
}

export type DryRunOptions = {
  client: AwanClient;
  duelAddress: string;
  cluster: "devnet" | "localnet";
  mandate: AgentMandate;
  strategy: PolicyStrategy;
  pollMs: number;
  iterations: number;
  log: (entry: Record<string, unknown>) => void;
};

/** Poll and log only. A built unsigned transaction is described but never signed or sent. */
export async function runDryRun(options: DryRunOptions): Promise<void> {
  if (!Number.isInteger(options.iterations) || options.iterations < 1 ||
      !Number.isFinite(options.pollMs) || options.pollMs < 0) {
    throw new AwanSdkError("INVALID_INPUT", "Dry-run iterations must be positive and pollMs must be nonnegative.");
  }
  let observedTurn: string | null = null;
  let turnStartedAt = Math.floor(Date.now() / 1000);
  for (let index = 0; index < options.iterations; index += 1) {
    const room = await options.client.getDuel(options.duelAddress);
    const nowSeconds = Math.floor(Date.now() / 1000);
    if (room.turn !== observedTurn) {
      observedTurn = room.turn;
      turnStartedAt = nowSeconds;
    }
    const decision = decide({ room, cluster: options.cluster, nowSeconds, secondsOnTurn: nowSeconds - turnStartedAt }, options.mandate, options.strategy);
    const unsigned = transactionForDecision(options.client, room, options.mandate, decision);
    options.log({ mode: "dry-run", index: index + 1, duel: room.address, status: room.status,
      turn: room.turn, currentBidLamports: room.currentBid.toString(), mandateMaxBidLamports: options.mandate.maxBid.toString(),
      action: decision.action, amountLamports: decision.amount?.toString() ?? null, reasons: decision.reasons,
      unsignedInstructionCount: unsigned?.instructions.length ?? 0, transactionSent: false });
    if (index + 1 < options.iterations && options.pollMs > 0) await new Promise((resolve) => setTimeout(resolve, options.pollMs));
  }
}
