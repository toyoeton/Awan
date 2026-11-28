import { FC, ReactNode, useCallback, useMemo, useState } from "react";
import {
  ConnectionProvider,
  WalletProvider,
} from "@solana/wallet-adapter-react";
import type { Adapter, WalletError } from "@solana/wallet-adapter-base";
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
  const [walletError, setWalletError] = useState<string | null>(null);
  const onWalletError = useCallback((error: WalletError, adapter?: Adapter) => {
    const causeValue = (error as WalletError & { cause?: unknown }).cause;
    const cause = causeValue instanceof Error ? causeValue.message : typeof causeValue === "string" ? causeValue : undefined;
    const detail = cause && cause !== error.message ? `${error.message}: ${cause}` : error.message;
    const safeDetail = detail.replace(/https?:\/\/\S+/g, "RPC endpoint").slice(0, 220);
    setWalletError(`${adapter?.name ?? "Wallet"}: ${safeDetail || "connection failed"}`);
  }, []);
  // Phantom is discovered through Wallet Standard in current browser builds.
  // Do not register its legacy adapter too, which creates a duplicate wallet.
  const wallets = useMemo(() => [], []);

  return (
    <ConnectionProvider endpoint={endpoint}>
      <WalletProvider wallets={wallets} autoConnect onError={onWalletError}>
        <WalletModalProvider>
          {walletError && <p className="wallet-error-banner" role="alert">
            {walletError}. Check that the wallet extension is unlocked and approve the site connection.
            <button type="button" onClick={() => setWalletError(null)} aria-label="Dismiss wallet error">Dismiss</button>
          </p>}
          {children}
        </WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
};
