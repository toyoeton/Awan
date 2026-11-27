import { FC, ReactNode, useMemo } from "react";
import {
  ConnectionProvider,
  WalletProvider,
} from "@solana/wallet-adapter-react";
import { PhantomWalletAdapter } from "@solana/wallet-adapter-phantom";
import { WalletModalProvider } from "@solana/wallet-adapter-react-ui";
import "@solana/wallet-adapter-react-ui/styles.css";
import { RPC_ENDPOINT } from "./config";

export const NETWORK_LABEL = RPC_ENDPOINT.includes("127.0.0.1") || RPC_ENDPOINT.includes("localhost")
  ? "Solana Localnet"
  : RPC_ENDPOINT.includes("devnet")
    ? "Solana Devnet"
    : "Solana network";

export const SolanaProvider: FC<{ children: ReactNode }> = ({ children }) => {
  const endpoint = useMemo(() => RPC_ENDPOINT, []);
  // Wallet Standard discovery can expose Phantom too, but some extension
  // versions fail during StandardWalletAdapter.connect. Give the legacy
  // injected adapter a distinct display name so WalletProvider does not
  // filter it as a duplicate; users can choose either Phantom entry.
  const wallets = useMemo(() => {
    const phantom = new PhantomWalletAdapter();
    Object.defineProperty(phantom, "name", { value: "Phantom (Injected)" });
    return [phantom];
  }, []);

  return (
    <ConnectionProvider endpoint={endpoint}>
      <WalletProvider wallets={wallets} autoConnect localStorageKey="awanWalletName">
        <WalletModalProvider>{children}</WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
};
