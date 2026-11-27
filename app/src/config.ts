import idl from "../../target/idl/awan.json";

const DEFAULT_RPC_ENDPOINT = "https://api.devnet.solana.com";
export const IS_DEMO_MODE = import.meta.env.VITE_AWAN_DEMO_MODE === "true";
export const PROGRAM_ID = import.meta.env.VITE_AWAN_PROGRAM_ID || idl.address;
export const RPC_ENDPOINT = import.meta.env.VITE_SOLANA_RPC_ENDPOINT || DEFAULT_RPC_ENDPOINT;
export const CONFIG_WARNING = import.meta.env.DEV ? [
  !import.meta.env.VITE_SOLANA_RPC_ENDPOINT && "VITE_SOLANA_RPC_ENDPOINT is unset; using Solana Devnet.",
  !import.meta.env.VITE_AWAN_PROGRAM_ID && `VITE_AWAN_PROGRAM_ID is unset; using the configured Awan program ID (${idl.address}).`,
].filter(Boolean).join(" ") : "";
