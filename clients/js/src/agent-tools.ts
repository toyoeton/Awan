import { Transaction } from "@solana/web3.js";
import { AwanClient, AwanSdkError, AgentMandate, DuelView, proposeBid } from "./agent-sdk";

export const AWAN_TOOL_DEFINITIONS = [
  { name: "awan_list_duels", description: "List Awan auction rooms.", inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "awan_get_duel", description: "Read one auction room, including whose turn it is, the leading bid, and its deadline.", inputSchema: { type: "object", properties: { duelAddress: { type: "string", description: "Auction room address." } }, required: ["duelAddress"], additionalProperties: false } },
  { name: "awan_propose_bid", description: "Read-only bid proposal constrained by an active mandate.", inputSchema: { type: "object", properties: { duelAddress: { type: "string" }, mandateId: { type: "string" }, minIncrementLamports: { type: "string", pattern: "^[1-9][0-9]*$" } }, required: ["duelAddress", "mandateId", "minIncrementLamports"], additionalProperties: false } },
  { name: "awan_place_bid", description: "Submit a raise only with a valid user approval or active mandate.", inputSchema: { type: "object", properties: { duelAddress: { type: "string" }, bidder: { type: "string" }, amountLamports: { type: "string", pattern: "^[1-9][0-9]*$" }, approvalId: { type: "string" }, mandateId: { type: "string" } }, required: ["duelAddress", "bidder", "amountLamports"], anyOf: [{ required: ["approvalId"] }, { required: ["mandateId"] }], additionalProperties: false } },
  { name: "awan_settle", description: "Settle an ended two-bidder auction room.", inputSchema: { type: "object", properties: { duelAddress: { type: "string" }, caller: { type: "string" } }, required: ["duelAddress", "caller"], additionalProperties: false } },
  { name: "awan_cancel_expired", description: "Cancel an expired listing that did not fill with two bidders.", inputSchema: { type: "object", properties: { duelAddress: { type: "string" }, caller: { type: "string" } }, required: ["duelAddress", "caller"], additionalProperties: false } },
] as const;

type BidApproval = { duel: string; bidder: string; maxBid: bigint; perRaiseLimit: bigint; expiresAt: number };
export type AwanToolContext = {
  client: AwanClient;
  cluster: "devnet" | "localnet";
  resolveMandate?: (id: string) => Promise<AgentMandate | null>;
  resolveApproval?: (id: string) => Promise<BidApproval | null>;
  execute?: (transaction: Transaction) => Promise<string>;
};
export type ToolResult = { ok: true; data: unknown } | { ok: false; error: { code: string; message: string; details?: unknown } };

function objectArgs(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new AwanSdkError("INVALID_INPUT", "Tool arguments must be a JSON object.");
  return value as Record<string, unknown>;
}
function requiredString(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || value.length === 0) throw new AwanSdkError("INVALID_INPUT", `${key} is required and must be a string.`);
  return value;
}
function lamports(value: string, key: string): bigint {
  if (!/^[1-9][0-9]*$/.test(value)) throw new AwanSdkError("INVALID_INPUT", `${key} must be a positive integer string in lamports.`);
  const amount = BigInt(value);
  if (amount > 18_446_744_073_709_551_615n) throw new AwanSdkError("INVALID_INPUT", `${key} exceeds u64.`);
  return amount;
}
function jsonRoom(room: DuelView) {
  return Object.fromEntries(Object.entries(room).map(([key, value]) => [key, typeof value === "bigint" ? value.toString() : value]));
}
function failure(error: unknown): ToolResult {
  if (error instanceof AwanSdkError) return { ok: false, error: error.toJSON() };
  return { ok: false, error: { code: "INTERNAL_ERROR", message: error instanceof Error ? error.message : String(error) } };
}

export async function callAwanTool(context: AwanToolContext, name: string, rawArgs: unknown): Promise<ToolResult> {
  try {
    const args = objectArgs(rawArgs);
    if (name === "awan_list_duels") return { ok: true, data: (await context.client.listDuels()).map(jsonRoom) };
    if (name === "awan_get_duel") return { ok: true, data: jsonRoom(await context.client.getDuel(requiredString(args, "duelAddress"))) };

    if (name === "awan_propose_bid") {
      const duelAddress = requiredString(args, "duelAddress");
      const mandateId = requiredString(args, "mandateId");
      const increment = lamports(requiredString(args, "minIncrementLamports"), "minIncrementLamports");
      if (!context.resolveMandate) throw new AwanSdkError("MANDATE_REQUIRED", "No mandate registry is configured; cannot verify an active mandate.");
      const [room, mandate] = await Promise.all([context.client.getDuel(duelAddress), context.resolveMandate(mandateId)]);
      if (!mandate || mandate.revoked || mandate.expiresAt <= Math.floor(Date.now() / 1000) || mandate.cluster !== context.cluster || mandate.duel !== room.address) {
        throw new AwanSdkError("MANDATE_INVALID", "Mandate is missing, revoked, expired, or bound to a different cluster or room.");
      }
      const proposal = proposeBid(room, mandate, increment);
      return { ok: true, data: { ...proposal, amount: proposal.amount?.toString() ?? null, mandateId } };
    }

    if (name === "awan_place_bid") {
      const duelAddress = requiredString(args, "duelAddress");
      const bidder = requiredString(args, "bidder");
      const amount = lamports(requiredString(args, "amountLamports"), "amountLamports");
      const mandateId = typeof args.mandateId === "string" ? args.mandateId : null;
      const approvalId = typeof args.approvalId === "string" ? args.approvalId : null;
      if (!mandateId && !approvalId) throw new AwanSdkError("APPROVAL_REQUIRED", "Bid placement requires approvalId or mandateId.");
      const room = await context.client.getDuel(duelAddress);
      let maxBid: bigint; let perRaiseLimit: bigint;
      if (mandateId) {
        if (!context.resolveMandate) throw new AwanSdkError("MANDATE_REQUIRED", "No mandate registry is configured.");
        const mandate = await context.resolveMandate(mandateId);
        if (!mandate || mandate.revoked || mandate.expiresAt <= Math.floor(Date.now() / 1000) || mandate.cluster !== context.cluster || mandate.duel !== room.address || mandate.agent !== bidder) {
          throw new AwanSdkError("MANDATE_INVALID", "Mandate is missing, revoked, expired, or bound to a different bidder, cluster, or room.");
        }
        maxBid = mandate.maxBid; perRaiseLimit = mandate.perRaiseLimit;
      } else {
        if (!context.resolveApproval) throw new AwanSdkError("APPROVAL_REQUIRED", "Approval verification is not configured.");
        const approval = await context.resolveApproval(approvalId!);
        if (!approval || approval.expiresAt <= Math.floor(Date.now() / 1000) || approval.duel !== room.address || approval.bidder !== bidder) {
          throw new AwanSdkError("APPROVAL_REQUIRED", "Approval is missing, expired, or bound to a different bidder or room.");
        }
        maxBid = approval.maxBid; perRaiseLimit = approval.perRaiseLimit;
      }
      if (amount <= room.currentBid || amount > maxBid || amount > room.maxPrice || amount - room.currentBid > perRaiseLimit) {
        throw new AwanSdkError("INVALID_INPUT", "Requested bid exceeds the active cap or per-raise limit, or does not exceed the leading bid.");
      }
      if (!context.execute) throw new AwanSdkError("EXECUTION_DISABLED", "Transaction execution is not configured; no transaction was sent.");
      return { ok: true, data: { signature: await context.execute(context.client.buildRaise({ bidder, duel: room.address, newBid: amount })) } };
    }

    if (name === "awan_settle" || name === "awan_cancel_expired") {
      const duelAddress = requiredString(args, "duelAddress");
      const caller = requiredString(args, "caller");
      if (!context.execute) throw new AwanSdkError("EXECUTION_DISABLED", "Transaction execution is not configured; no transaction was sent.");
      const room = await context.client.getDuel(duelAddress);
      const transaction = name === "awan_settle" ? context.client.buildSettle({ caller, room }) : context.client.buildCancelExpired({ caller, room });
      return { ok: true, data: { signature: await context.execute(transaction) } };
    }
    throw new AwanSdkError("INVALID_INPUT", `Unknown Awan tool: ${name}`);
  } catch (error) { return failure(error); }
}
