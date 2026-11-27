import idl from "../../target/idl/awan.json";

const DEFAULT_RPC_ENDPOINT = "https://api.devnet.solana.com";
export const PROGRAM_ID = import.meta.env.VITE_AWAN_PROGRAM_ID || idl.address;
export const RPC_ENDPOINT = import.meta.env.VITE_SOLANA_RPC_ENDPOINT || DEFAULT_RPC_ENDPOINT;
export const CONFIG_WARNINGS = [
  !import.meta.env.VITE_SOLANA_RPC_ENDPOINT && "VITE_SOLANA_RPC_ENDPOINT is unset; using Solana Devnet.",
  !import.meta.env.VITE_AWAN_PROGRAM_ID && `VITE_AWAN_PROGRAM_ID is unset; using the configured Awan program ID (${idl.address}).`,
].filter((warning): warning is string => Boolean(warning));
