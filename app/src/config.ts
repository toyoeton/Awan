import { clusterApiUrl } from "@solana/web3.js";
import idl from "./idl/awan.json";

const DEFAULT_RPC_ENDPOINT = clusterApiUrl("devnet");
export const IS_DEMO_MODE = import.meta.env.VITE_AWAN_DEMO_MODE === "true";
export const PROGRAM_ID = import.meta.env.VITE_AWAN_PROGRAM_ID || idl.address;
export const RPC_ENDPOINT = import.meta.env.VITE_SOLANA_RPC_ENDPOINT || DEFAULT_RPC_ENDPOINT;
const configWarnings = [
  !import.meta.env.VITE_SOLANA_RPC_ENDPOINT && "VITE_SOLANA_RPC_ENDPOINT is unset; using Solana Devnet.",
  !import.meta.env.VITE_AWAN_PROGRAM_ID && `VITE_AWAN_PROGRAM_ID is unset; using the configured Awan program ID (${idl.address}).`,
].filter((warning): warning is string => Boolean(warning));
export const CONFIG_WARNING = import.meta.env.DEV
  ? configWarnings.length > 1 ? "Using the default RPC and Awan program ID." : configWarnings[0] ?? ""
  : "";
export const CONFIG_WARNING_DETAILS = configWarnings.join(" ");
