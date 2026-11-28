import { createInterface } from "node:readline";
import { clusterApiUrl, Connection } from "@solana/web3.js";
import { AwanClient } from "../clients/js/src/agent-sdk";
import { MandateRegistry } from "../clients/js/src/mandate";
import { AWAN_TOOL_DEFINITIONS, callAwanTool } from "../clients/js/src/agent-tools";

const cluster = process.env.AWAN_CLUSTER ?? "devnet";
if (cluster !== "devnet" && cluster !== "localnet") throw new Error("AWAN_CLUSTER must be devnet or localnet.");
const endpoint = process.env.AWAN_RPC_URL ?? (cluster === "localnet" ? "http://127.0.0.1:8899" : clusterApiUrl("devnet"));
const client = new AwanClient(new Connection(endpoint, "confirmed"));
const mandates = new MandateRegistry();
const context = {
  client,
  cluster,
  authorizeMandate: async (id: string, scope: Parameters<MandateRegistry["authorize"]>[1]) => mandates.authorize(id, scope),
  registerMandate: async (mandate: import("../clients/js/src/mandate-format").MandateV1, signatureBase64: string) => {
    const room = await client.getDuel(mandate.duel);
    return mandates.register(mandate, signatureBase64, {
      cluster,
      program: client.programId.toBase58(),
      duel: room.address,
      roomCreatedAt: room.createdAt.toString(),
    });
  },
  revokeMandate: async (id: string, signatureBase64: string) => mandates.revoke(id, signatureBase64),
} as const;

function respond(id: unknown, result: unknown) { process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`); }
function respondError(id: unknown, code: number, message: string) { process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } })}\n`); }

createInterface({ input: process.stdin }).on("line", async (line) => {
  let request: any;
  try { request = JSON.parse(line); }
  catch { respondError(null, -32700, "Invalid JSON."); return; }
  const { id, method, params = {} } = request ?? {};
  if (id === undefined) return; // MCP notifications do not receive a response.
  if (method === "initialize") {
    respond(id, { protocolVersion: params.protocolVersion ?? "2024-11-05", capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "awan-auction-tools", version: "0.1.0" } });
  } else if (method === "ping") respond(id, {});
  else if (method === "tools/list") respond(id, { tools: AWAN_TOOL_DEFINITIONS });
  else if (method === "tools/call") {
    const outcome = await callAwanTool(context, String(params.name ?? ""), params.arguments ?? {});
    respond(id, { isError: !outcome.ok, structuredContent: outcome,
      content: [{ type: "text", text: JSON.stringify(outcome) }] });
  } else respondError(id, -32601, `Unsupported method: ${String(method)}`);
});

process.stderr.write(`Awan MCP tools ready on ${cluster}; reads use ${endpoint}. Signed mandates are verified in memory; the registry resets on restart. Transaction execution is disabled.\n`);
