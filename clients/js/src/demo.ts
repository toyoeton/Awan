import { DuelView } from "./agent-sdk";

export type DemoMintFacts = {
  decimals: number;
  supply: bigint;
  mintAuthority: string | null;
  freezeAuthority: string | null;
};

export type DemoOpponentAction =
  | { action: "join"; amount: bigint }
  | { action: "raise"; amount: bigint }
  | { action: "concede" }
  | { action: "wait"; reason: string }
  | { action: "stop"; reason: string };

export function assertDemoCluster(cluster: string): asserts cluster is "devnet" | "localnet" {
  if (cluster !== "devnet" && cluster !== "localnet") {
    throw new Error("Demo tools only support devnet or localnet.");
  }
}

export function assertDemoEndpoint(cluster: "devnet" | "localnet", endpoint: string): void {
  let url: URL;
  try { url = new URL(endpoint); }
  catch { throw new Error("AWAN_RPC_URL must be a valid HTTP or HTTPS RPC URL."); }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("AWAN_RPC_URL must use HTTP or HTTPS.");
  }
  const isLocal = host === "localhost" || host === "127.0.0.1" || host === "::1";
  const isOfficialDevnet = host === "api.devnet.solana.com";
  if ((cluster === "localnet" && !isLocal) || (cluster === "devnet" && !isOfficialDevnet)) {
    throw new Error(`RPC endpoint does not match the configured ${cluster} cluster.`);
  }
}

export function isDemoMintEligible(mint: DemoMintFacts): boolean {
  return mint.decimals === 0 && mint.supply === 1n && mint.mintAuthority === null && mint.freezeAuthority === null;
}

export function chooseOpponentAction(input: {
  room: DuelView;
  opponent: string;
  increment: bigint;
  concedeAt: bigint;
}): DemoOpponentAction {
  const { room, opponent, increment, concedeAt } = input;
  if (increment <= 0n || concedeAt <= 0n) throw new Error("Opponent increment and concede price must be positive lamport amounts.");
  if (room.status === "settled" || room.status === "ended" || room.status === "expired") {
    return { action: "stop", reason: `Auction status is ${room.status}.` };
  }
  if (room.rawStatus === "awaitingBidders") {
    if (room.seller === opponent) return { action: "stop", reason: "The seller cannot join their own auction." };
    if (room.bidderA === opponent || room.bidderB === opponent) return { action: "wait", reason: "Waiting for the second bidder." };
    if (room.bidderB) return { action: "stop", reason: "Both bidder slots are already occupied." };
    return { action: "join", amount: room.minPrice };
  }
  if (room.status !== "bidding") return { action: "stop", reason: "Auction is not accepting bids." };
  if (room.bidderA !== opponent && room.bidderB !== opponent) return { action: "stop", reason: "Opponent wallet is not a bidder in this room." };
  if (room.turn !== opponent) return { action: "wait", reason: "Waiting for the opponent's turn." };

  const amount = room.currentBid + increment;
  if (room.currentBid >= concedeAt || amount > concedeAt || amount > room.maxPrice) return { action: "concede" };
  return { action: "raise", amount };
}

export function resetAction(room: DuelView): "finalize" | "cancel_expired" | "skip" {
  if (room.rawStatus === "settled" || room.status === "settled") return "skip";
  if (room.rawStatus === "awaitingBidders" && room.status === "expired") return "cancel_expired";
  if (room.rawStatus === "open" && room.status === "ended") return "finalize";
  return "skip";
}

export function retainActiveDemoRooms<T extends { duel: string }>(rooms: T[], activeAddresses: Iterable<string>): T[] {
  const active = new Set(activeAddresses);
  return rooms.filter(({ duel }) => active.has(duel));
}
