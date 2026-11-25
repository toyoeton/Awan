import { clusterApiUrl, Connection } from "@solana/web3.js";
import { AwanClient, AwanSdkError, AgentMandate, proposeBid } from "../clients/js/src/agent-sdk";

async function main() {
  const connection = new Connection(process.env.AWAN_RPC_URL ?? clusterApiUrl("devnet"), "confirmed");
  const client = new AwanClient(connection);
  const rooms = await client.listDuels();
  console.log(`Read-only Devnet room list: ${rooms.length} room(s).`);
  for (const room of rooms) {
    console.log(JSON.stringify({ address: room.address, mint: room.nftMint, status: room.status,
      turn: room.turn, currentBidLamports: room.currentBid.toString(), expiry: room.endsAt?.toString() ?? null }));
  }
  const room = rooms.find((item) => item.status === "bidding" && item.turn);
  if (!room || !room.turn) {
    console.log("No active bidding room with a current turn exists, so there is no bid to preview.");
    return;
  }
  const envCap = process.env.AWAN_DEMO_MAX_BID_LAMPORTS;
  const maxBid = envCap && /^[1-9][0-9]*$/.test(envCap) ? BigInt(envCap) : room.maxPrice;
  const mandate: AgentMandate = { id: "read-only-preview", agent: room.turn, duel: room.address,
    cluster: "devnet", maxBid, perRaiseLimit: maxBid, expiresAt: Math.floor(Date.now() / 1000) + 300, revoked: false };
  const proposal = proposeBid(room, mandate, 1n);
  console.log("Read-only preview only; this is not a signed mandate and no transaction is built or sent.");
  console.log(JSON.stringify({ duel: room.address, agentTurn: room.turn, action: proposal.action,
    amountLamports: proposal.amount?.toString() ?? null, reasons: proposal.reasons }));
}

main().catch((error) => {
  console.error(error instanceof AwanSdkError ? JSON.stringify(error.toJSON()) : error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
