import { PublicKey } from "@solana/web3.js";

class ApprovalQueueError extends Error {
  constructor(message: string) { super(message); this.name = "ApprovalQueueError"; }
}

export type ApprovalStatus = "pending" | "approved" | "rejected" | "expired" | "consumed";
export type AskFirstRequest = {
  id: string;
  owner: string;
  agent: string;
  duel: string;
  roomCreatedAt: string;
  amountLamports: bigint;
  currentBidLamports: bigint;
  maxBidLamports: bigint;
  maxPerRaiseLamports: bigint;
  reasons: string[];
  expiresAt: number;
  status: ApprovalStatus;
};

/** Client-side, single-process approval state. It is not a server authorization credential. */
export class AskFirstQueue {
  private readonly requests = new Map<string, AskFirstRequest>();

  create(input: Omit<AskFirstRequest, "id" | "status">, nowSeconds = Math.floor(Date.now() / 1000)): AskFirstRequest {
    for (const [value, field] of [[input.owner, "owner"], [input.agent, "agent"], [input.duel, "duel"]] as const) {
      try { new PublicKey(value); }
      catch { throw new ApprovalQueueError(`${field} must be a valid public key.`); }
    }
    if (input.amountLamports <= input.currentBidLamports || input.amountLamports > input.maxBidLamports ||
        input.amountLamports - input.currentBidLamports > input.maxPerRaiseLamports) {
      throw new ApprovalQueueError("Approval request exceeds the bid cap or per-raise limit.");
    }
    if (input.expiresAt <= nowSeconds) throw new ApprovalQueueError("Approval request expiry must be in the future.");
    const bytes = new Uint8Array(16);
    if (!globalThis.crypto?.getRandomValues) throw new ApprovalQueueError("Secure randomness is unavailable for approval IDs.");
    globalThis.crypto.getRandomValues(bytes);
    const id = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    const request: AskFirstRequest = { ...input, id, reasons: [...input.reasons], status: "pending" };
    this.requests.set(request.id, request);
    return { ...request, reasons: [...request.reasons] };
  }

  resolve(id: string, owner: string, decision: "approve" | "reject", nowSeconds = Math.floor(Date.now() / 1000)): AskFirstRequest {
    const request = this.requests.get(id);
    if (!request) throw new ApprovalQueueError("Approval request was not found.");
    if (request.owner !== owner) throw new ApprovalQueueError("Only the request owner can approve or reject it.");
    if (request.status !== "pending") throw new ApprovalQueueError(`Approval request is already ${request.status}.`);
    if (request.expiresAt <= nowSeconds) {
      request.status = "expired";
      return { ...request, reasons: [...request.reasons] };
    }
    request.status = decision === "approve" ? "approved" : "rejected";
    return { ...request, reasons: [...request.reasons] };
  }

  consume(id: string, owner: string, nowSeconds = Math.floor(Date.now() / 1000)): AskFirstRequest {
    const request = this.requests.get(id);
    if (!request) throw new ApprovalQueueError("Approval request was not found.");
    if (request.owner !== owner) throw new ApprovalQueueError("Only the request owner can consume this approval.");
    if (request.status !== "approved") throw new ApprovalQueueError("Approval must be approved and unused.");
    if (request.expiresAt <= nowSeconds) {
      request.status = "expired";
      throw new ApprovalQueueError("Approval request has expired.");
    }
    request.status = "consumed";
    return { ...request, reasons: [...request.reasons] };
  }

  listPending(owner: string): AskFirstRequest[] {
    return [...this.requests.values()].filter((request) => request.owner === owner && request.status === "pending")
      .map((request) => ({ ...request, reasons: [...request.reasons] }));
  }
}
