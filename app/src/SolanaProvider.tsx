import { FC, ReactNode, useMemo } from "react";
import {
  ConnectionProvider,
  WalletProvider,
} from "@solana/wallet-adapter-react";
import { PhantomWalletAdapter } from "@solana/wallet-adapter-phantom";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import "@solana/wallet-adapter-react-ui/styles.css";

// Set VITE_SOLANA_RPC_ENDPOINT for local validator rehearsal; Devnet is default.
const RPC_ENDPOINT = import.meta.env.VITE_SOLANA_RPC_ENDPOINT ?? "https://api.devnet.solana.com";
export const NETWORK_LABEL = RPC_ENDPOINT.includes("127.0.0.1") || RPC_ENDPOINT.includes("localhost")
  ? "Solana Localnet"
  : RPC_ENDPOINT.includes("devnet")
    ? "Solana Devnet"
    : "Solana network";

export const SolanaProvider: FC<{ children: ReactNode }> = ({ children }) => {
  const endpoint = useMemo(() => RPC_ENDPOINT, []);
  const wallets = useMemo(() => [new PhantomWalletAdapter()], []);

  return (
    <ConnectionProvider endpoint={endpoint}>
      {/* Keep Wallet Standard discovery while explicitly supporting Phantom's
          injected provider as a fallback. The adapter filters duplicate names. */}
      <WalletProvider wallets={wallets} autoConnect>
        <WalletModalProvider>{children}</WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
};
