import { FC, useEffect, useState } from "react";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import { BN } from "@coral-xyz/anchor";
import { useWallet, useConnection } from "@solana/wallet-adapter-react";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { useAwanProgram } from "./Useawanprogram";
import { NETWORK_LABEL } from "./SolanaProvider";
import { CONFIG_WARNING, CONFIG_WARNING_DETAILS, IS_DEMO_MODE } from "./config";
import { AskFirstQueue, AskFirstRequest } from "../../clients/js/src/ask-first";
import { createMandateMessage, createMandateRevocationMessage, MandateV1 } from "../../clients/js/src/mandate-format";
import { PolicyDecision, PolicyStrategy, decide } from "../../clients/js/src/policy";
import { AgentMandate, DuelView } from "../../clients/js/src/agent-sdk";
import { DisplayMetadata, resolveMetadataUrl, selectDisplayMetadata } from "../../clients/js/src/untrusted-metadata";
import "./App.css";

const LAMPORTS_PER_SOL = 1_000_000_000;
type UserRole = "bidder" | "lister";
type AgentMode = "off" | "ask-first" | "autopilot";
type AgentPreset = "cautious" | "balanced" | "aggressive";
type AgentHistoryItem = { id: string; at: number; action: string; amount?: bigint; signature?: string; reason: string };

const AGENT_PRESETS: Record<AgentPreset, { incrementSol: string; perBidSol: string; aggression: string; patience: string; walkAway: string }> = {
  cautious: { incrementSol: "0.1", perBidSol: "0.25", aggression: "0.2", patience: "30", walkAway: "0.7" },
  balanced: { incrementSol: "0.25", perBidSol: "1", aggression: "0.5", patience: "15", walkAway: "0.9" },
  aggressive: { incrementSol: "0.1", perBidSol: "2", aggression: "0.8", patience: "0", walkAway: "1" },
};

function formatLamports(lamports: bigint): string {
  const whole = lamports / BigInt(LAMPORTS_PER_SOL);
  const fraction = (lamports % BigInt(LAMPORTS_PER_SOL)).toString().padStart(9, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

function localDateTimeValue(unixSeconds: number): string {
  const date = new Date(unixSeconds * 1000);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function supportedCluster(endpoint: string): "devnet" | "localnet" | null {
  const value = endpoint.toLowerCase();
  if (value.includes("localhost") || value.includes("127.0.0.1")) return "localnet";
  if (value.includes("devnet")) return "devnet";
  return null;
}

function solToLamports(value: string): BN {
  const trimmed = value.trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,9})?$/.test(trimmed)) {
    throw new Error("Enter a SOL amount with up to 9 decimal places.");
  }
  const [whole, fraction = ""] = trimmed.split(".");
  return new BN(whole).mul(new BN(LAMPORTS_PER_SOL)).add(new BN(fraction.padEnd(9, "0") || "0"));
}

function agentSolToLamports(value: string): BN {
  const trimmed = value.trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(trimmed)) {
    throw new Error("Enter a SOL amount with up to 2 decimal places.");
  }
  const [whole, fraction = ""] = trimmed.split(".");
  return new BN(whole).mul(new BN(LAMPORTS_PER_SOL)).add(new BN(fraction.padEnd(9, "0") || "0"));
}

type NftVisualData = {
  collection: string;
  title: string;
  accentA: string;
  accentB: string;
  accentC: string;
  badge: string;
};

type NftMetadata = DisplayMetadata;

function buildNftVisualData(mintAddress?: string, forcedTitle?: string): NftVisualData {
  const source = (mintAddress ?? "Awan NFT").trim() || "Awan NFT";
  const hash = [...source].reduce((sum, char) => sum + char.charCodeAt(0), 0);
  const palettes = [
    { accentA: "#d5f36a", accentB: "#8dd7f7", accentC: "#fff5b8" },
    { accentA: "#ffa76b", accentB: "#f36d8b", accentC: "#ffe0a6" },
    { accentA: "#7cf0d0", accentB: "#5fa0ff", accentC: "#d4ccff" },
    { accentA: "#d0a6ff", accentB: "#8ad0ff", accentC: "#f7ffb4" },
  ];
  const palette = palettes[hash % palettes.length];

  return {
    collection: "SPL NFT",
    title: forcedTitle ?? `NFT ${source.slice(-4)}`,
    accentA: palette.accentA,
    accentB: palette.accentB,
    accentC: palette.accentC,
    badge: "Auction",
  };
}

function NftVisual({ mintAddress, title, status, imageUrl }: { mintAddress?: string; title?: string; status?: string; imageUrl?: string }) {
  const data = buildNftVisualData(mintAddress, title);

  return (
    <div className="nft-visual-card">
      <div
        className="nft-visual"
        style={{
          background: `radial-gradient(circle at top left, ${data.accentC} 0%, ${data.accentA} 20%, ${data.accentB} 60%, #171912 100%)`,
        }}
      >
        {imageUrl && <img className="nft-visual__image" src={imageUrl} alt={title ?? "NFT artwork"} loading="lazy" />}
        <div className="nft-visual__header">
          <span>{status ?? data.badge}</span>
          <span>{data.collection}</span>
        </div>
        <div className="nft-visual__art">
          <div className="nft-visual__orb" />
          <div className="nft-visual__ring" />
        </div>
        <div className="nft-visual__footer">
          <strong>{data.title}</strong>
          <small>{mintAddress ? `${mintAddress.slice(0, 6)}…${mintAddress.slice(-4)}` : "Live NFT"}</small>
        </div>
      </div>
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const className =
    status === "open"
      ? "awan-badge awan-badge-open"
      : status === "settled"
      ? "awan-badge awan-badge-settled"
      : "awan-badge awan-badge-waiting";
  return <span className={className}>{status}</span>;
}

const App: FC = () => {
  const { publicKey, connected, signMessage } = useWallet();
  const { connection } = useConnection();
  const program = useAwanProgram();

  const [duelAddress, setDuelAddress] = useState("");
  const [duel, setDuel] = useState<any>(null);
  const [settled, setSettled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [rpcState, setRpcState] = useState<"checking" | "online" | "offline">("checking");
  const [rpcRetry, setRpcRetry] = useState(0);
  const [userRole, setUserRole] = useState<UserRole>("bidder");

  const [joinAmount, setJoinAmount] = useState("2");
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);

  const [raising, setRaising] = useState(false);
  const [raiseError, setRaiseError] = useState<string | null>(null);
  const [askFirstQueue] = useState(() => new AskFirstQueue());
  const [pendingRaiseApproval, setPendingRaiseApproval] = useState<AskFirstRequest | null>(null);
  const [pendingConcedeApproval, setPendingConcedeApproval] = useState<{ id: string; key: string; duel: string; roomCreatedAt: string; turn: string; expiresAt: number } | null>(null);
  const [agentExpanded, setAgentExpanded] = useState(false);
  const [agentMode, setAgentMode] = useState<AgentMode>("off");
  const [agentPreset, setAgentPreset] = useState<AgentPreset>("balanced");
  const [agentWallet, setAgentWallet] = useState("");
  const [agentMaxBid, setAgentMaxBid] = useState("4");
  const [agentPerBidLimit, setAgentPerBidLimit] = useState(AGENT_PRESETS.balanced.perBidSol);
  const [agentAggression, setAgentAggression] = useState(AGENT_PRESETS.balanced.aggression);
  const [agentPatience, setAgentPatience] = useState(AGENT_PRESETS.balanced.patience);
  const [agentWalkAway, setAgentWalkAway] = useState(AGENT_PRESETS.balanced.walkAway);
  const [agentExpiry, setAgentExpiry] = useState("");
  const [agentMandate, setAgentMandate] = useState<{ value: MandateV1; id: string } | null>(null);
  const [agentNotice, setAgentNotice] = useState<string | null>(null);
  const [agentError, setAgentError] = useState<string | null>(null);
  const [agentHistory, setAgentHistory] = useState<AgentHistoryItem[]>([]);
  const [turnObservedAt, setTurnObservedAt] = useState(Math.floor(Date.now() / 1000));
  const [lastHistoryDecision, setLastHistoryDecision] = useState("");
  const [conceding, setConceding] = useState(false);
  const [concedeError, setConcedeError] = useState<string | null>(null);


  const [listingMinPrice, setListingMinPrice] = useState("2");
  const [listingMaxPrice, setListingMaxPrice] = useState("10");
  const [listingMint, setListingMint] = useState("");
  const [listingDuration, setListingDuration] = useState("300");
  const [ownedNfts, setOwnedNfts] = useState<{ mint: string; tokenAccount: string }[]>([]);
  const [nftLoadError, setNftLoadError] = useState<string | null>(null);
  const [marketAuctions, setMarketAuctions] = useState<{ publicKey: PublicKey; account: any }[]>([]);
  const [marketLoading, setMarketLoading] = useState(false);
  const [nftMetadata, setNftMetadata] = useState<Record<string, NftMetadata>>({});
  const [now, setNow] = useState(Math.floor(Date.now() / 1000));
  const [creatingDuel, setCreatingDuel] = useState(false);
  const [settling, setSettling] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createdDuelAddress, setCreatedDuelAddress] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const checkRpc = async () => {
      let timeout: number | undefined;
      try {
        await Promise.race([
          connection.getVersion(),
          new Promise<never>((_, reject) => { timeout = window.setTimeout(() => reject(new Error("RPC timeout")), 8000); }),
        ]);
        if (active) setRpcState("online");
      } catch {
        if (active) setRpcState("offline");
      } finally {
        if (timeout !== undefined) window.clearTimeout(timeout);
      }
    };
    setRpcState("checking");
    void checkRpc();
    const interval = window.setInterval(() => void checkRpc(), 30_000);
    return () => { active = false; window.clearInterval(interval); };
  }, [connection, rpcRetry]);

  async function readNftMetadata(mintAddress: string): Promise<NftMetadata | null> {
    try {
      const mint = new PublicKey(mintAddress);
      const metadataProgram = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
      const [metadataPda] = PublicKey.findProgramAddressSync(
        [new TextEncoder().encode("metadata"), metadataProgram.toBuffer(), mint.toBuffer()],
        metadataProgram,
      );
      const metadataAccount = await connection.getAccountInfo(metadataPda);
      if (!metadataAccount) return null;
      const data = metadataAccount.data;
      const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
      let offset = 1 + 32 + 32;
      const readString = () => {
        const length = view.getUint32(offset, true);
        offset += 4;
        const value = new TextDecoder().decode(data.subarray(offset, offset + length)).replace(/\0+$/g, "").trim();
        offset += length;
        return value;
      };
      const name = readString();
      const symbol = readString();
      const uri = readString().replace(/\0+$/g, "").trim();
      if (!uri) return { name, symbol };
      const jsonUrl = resolveMetadataUrl(uri);
      if (!jsonUrl) return { name, symbol };
      const response = await fetch(jsonUrl, { signal: AbortSignal.timeout(8000), credentials: "omit", redirect: "error" });
      if (!response.ok) return { name, symbol };
      const contentLength = Number(response.headers.get("content-length") ?? 0);
      if (contentLength > 1_000_000) return { name, symbol };
      const text = await response.text();
      if (text.length > 1_000_000) return { name, symbol };
      return selectDisplayMetadata(JSON.parse(text), { name, symbol });
    } catch {
      return null;
    }
  }

  async function loadMetadataFor(mints: string[]) {
    const uniqueMints = [...new Set(mints)].filter((mint) => mint && !nftMetadata[mint]);
    const entries = await Promise.all(uniqueMints.map(async (mint) => [mint, await readNftMetadata(mint)] as const));
    setNftMetadata((previous) => {
      const next = { ...previous };
      entries.forEach(([mint, metadata]) => { if (metadata) next[mint] = metadata; });
      return next;
    });
  }

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (duel?.endsAt) setAgentExpiry(localDateTimeValue(duel.endsAt.toNumber()));
    else if (duel?.createdAt && duel?.durationSeconds) {
      setAgentExpiry(localDateTimeValue(duel.createdAt.toNumber() + duel.durationSeconds.toNumber()));
    } else setAgentExpiry("");
    setPendingRaiseApproval(null);
    setLastHistoryDecision("");
  }, [duelAddress, duel?.endsAt?.toString(), duel?.createdAt?.toString(), duel?.durationSeconds?.toString()]);

  useEffect(() => {
    setTurnObservedAt(now);
  }, [duel?.turn?.toBase58()]);

  useEffect(() => {
    if (pendingRaiseApproval && pendingRaiseApproval.expiresAt <= now) setPendingRaiseApproval(null);
  }, [pendingRaiseApproval?.id, pendingRaiseApproval?.expiresAt, now]);

  useEffect(() => {
    if (pendingConcedeApproval && pendingConcedeApproval.expiresAt <= now) setPendingConcedeApproval(null);
  }, [pendingConcedeApproval?.id, pendingConcedeApproval?.expiresAt, now]);

  async function loadMyNfts() {
    setNftLoadError(null);
    if (!publicKey) return;
    try {
      const tokenProgram = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
      const associatedTokenProgram = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
      const accounts = await connection.getParsedTokenAccountsByOwner(publicKey, { programId: tokenProgram });
      const nfts = accounts.value.flatMap(({ pubkey, account }) => {
        const parsed = (account.data as any).parsed.info;
        const mint = new PublicKey(parsed.mint);
        const [ata] = PublicKey.findProgramAddressSync(
          [publicKey.toBuffer(), tokenProgram.toBuffer(), mint.toBuffer()], associatedTokenProgram,
        );
        return pubkey.equals(ata) && parsed.tokenAmount.decimals === 0 && parsed.tokenAmount.amount === "1"
          ? [{ mint: parsed.mint as string, tokenAccount: pubkey.toBase58() }]
          : [];
      });
      setOwnedNfts(nfts);
      void loadMetadataFor(nfts.map((nft) => nft.mint));
      if (!listingMint && nfts.length) setListingMint(nfts[0].mint);
    } catch (err: any) {
      setNftLoadError(err.message ?? "Could not load NFTs from this wallet.");
    }
  }

  async function loadMarketplace() {
    setMarketLoading(true);
    try {
      const auctions = await program.account.duel.all();
      setMarketAuctions(auctions.filter(({ account }) => {
        const status = Object.keys(account.status)[0];
        return status === "awaitingBidders" || status === "open";
      }));
      void loadMetadataFor(auctions.map(({ account }) => account.nftMint.toBase58()));
    } catch (err: any) {
      setError(err.message ?? "Could not load marketplace auctions.");
    } finally {
      setMarketLoading(false);
    }
  }

  useEffect(() => { void loadMarketplace(); }, [program]);
  useEffect(() => { if (userRole === "lister" && publicKey) void loadMyNfts(); }, [userRole, publicKey]);

  async function handleCreateDuel() {
    setCreateError(null);
    setCreatedDuelAddress(null);
    if (!program || !publicKey) {
      setCreateError("Connect a wallet first.");
      return;
    }

    try {
      const mint = new PublicKey(listingMint.trim());
      const minLamports = solToLamports(listingMinPrice);
      const maxLamports = solToLamports(listingMaxPrice);
      const durationSeconds = Number(listingDuration);
      if (minLamports.lten(0) || maxLamports.lt(minLamports)) {
        throw new Error("Enter a minimum above zero and a maximum at least as high as the minimum.");
      }
      if (!Number.isInteger(durationSeconds) || durationSeconds < 60 || durationSeconds > 2_592_000) {
        throw new Error("Auction duration must be from 1 minute to 30 days.");
      }

      // The program accepts classic SPL Token NFTs (one token, zero decimals).
      const mintInfo = await connection.getParsedAccountInfo(mint);
      const parsedMint = (mintInfo.value?.data as any)?.parsed?.info;
      if (!parsedMint || parsedMint.decimals !== 0 || parsedMint.supply !== "1") {
        throw new Error("This mint is not a classic one-of-one NFT (supply 1, 0 decimals).");
      }

      setCreatingDuel(true);
      const tokenProgram = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
      const associatedTokenProgram = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
      const [duelPda] = PublicKey.findProgramAddressSync(
        [new TextEncoder().encode("duel"), mint.toBuffer(), publicKey.toBuffer()],
        program.programId,
      );
      const [vaultPda] = PublicKey.findProgramAddressSync(
        [new TextEncoder().encode("vault"), duelPda.toBuffer()],
        program.programId,
      );
      const associatedAddress = (owner: PublicKey) => PublicKey.findProgramAddressSync(
        [owner.toBuffer(), tokenProgram.toBuffer(), mint.toBuffer()],
        associatedTokenProgram,
      )[0];
      const sellerAta = associatedAddress(publicKey);
      const sellerToken = await connection.getParsedAccountInfo(sellerAta);
      const sellerTokenInfo = (sellerToken.value?.data as any)?.parsed?.info;
      if (!sellerTokenInfo || sellerTokenInfo.mint !== mint.toBase58() || sellerTokenInfo.tokenAmount.amount !== "1") {
        throw new Error("This wallet does not hold this NFT in its associated token account.");
      }

      await program.methods.createDuel(
        minLamports,
        maxLamports,
        new BN(durationSeconds),
      ).accountsPartial({
        seller: publicKey,
        nftMint: mint,
        duel: duelPda,
        vault: vaultPda,
        sellerNftAccount: sellerAta,
        vaultNftAccount: associatedAddress(vaultPda),
        tokenProgram,
        associatedTokenProgram,
        systemProgram: new PublicKey("11111111111111111111111111111111"),
      }).rpc();

      setCreatedDuelAddress(duelPda.toBase58());
      await loadMarketplace();
    } catch (err: any) {
      setCreateError(err.message ?? "Could not create the duel.");
    } finally {
      setCreatingDuel(false);
    }
  }

  function getDuelPda(): PublicKey {
    return new PublicKey(duelAddress.trim());
  }

  async function loadDuel() {
    setError(null);
    setDuel(null);
    setSettled(false);

    if (!program) {
      setError("Connect a wallet first.");
      return;
    }

    try {
      setLoading(true);
      const account = await program.account.duel.fetch(getDuelPda());
      setDuel(account);
      void loadMetadataFor([account.nftMint.toBase58()]);
      setDuelAddress(getDuelPda().toBase58());
    } catch (err: any) {
      if (String(err.message).includes("Account does not exist")) {
        setSettled(true);
      } else {
        setError(err.message ?? "Failed to load that duel.");
      }
    } finally {
      setLoading(false);
    }
  }

  async function openAuction(address: PublicKey) {
    setDuelAddress(address.toBase58());
    setError(null);
    setSettled(false);
    if (!program) return;
    try {
      setLoading(true);
      const account = await program.account.duel.fetch(address);
      setDuel(account);
      void loadMetadataFor([account.nftMint.toBase58()]);
    } catch (err: any) {
      setError(err.message ?? "Could not load this auction.");
      setDuel(null);
    } finally {
      setLoading(false);
    }
  }

  async function handleFinalize() {
    if (!program || !duel || !publicKey || now < duel.endsAt.toNumber()) return;
    const bidderAWins = duel.bidA.gt(duel.bidB);
    const winner = bidderAWins ? duel.bidderA : duel.bidderB;
    const loser = bidderAWins ? duel.bidderB : duel.bidderA;
    try {
      setSettling(true);
      setError(null);
      await program.methods.finalize().accountsPartial({
        caller: publicKey, duel: getDuelPda(), seller: duel.seller, winner, loser, nftMint: duel.nftMint,
      }).rpc();
      await loadDuel();
      await loadMarketplace();
    } catch (err: any) {
      setError(err.message ?? "Could not settle this auction.");
    } finally {
      setSettling(false);
    }
  }

  async function handleCancelListing() {
    if (!program || !duel || !publicKey) return;
    try {
      setCancelling(true);
      const tokenProgram = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
      const associatedTokenProgram = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
      const [vault] = PublicKey.findProgramAddressSync([new TextEncoder().encode("vault"), getDuelPda().toBuffer()], program.programId);
      const associatedAddress = (owner: PublicKey) => PublicKey.findProgramAddressSync(
        [owner.toBuffer(), tokenProgram.toBuffer(), duel.nftMint.toBuffer()], associatedTokenProgram,
      )[0];
      await program.methods.cancelListing().accountsPartial({
        caller: publicKey, seller: duel.seller, duel: getDuelPda(), vault, nftMint: duel.nftMint,
        vaultNftAccount: associatedAddress(vault), sellerNftAccount: associatedAddress(publicKey),
        bidderA: duel.bidderA.equals(PublicKey.default) ? null : duel.bidderA,
      }).rpc();
      await loadDuel();
      await loadMarketplace();
    } catch (err: any) {
      setError(err.message ?? "Could not cancel this listing.");
    } finally {
      setCancelling(false);
    }
  }

  async function handleJoin() {
    setJoinError(null);
    if (!program || !publicKey) {
      setJoinError("Connect a wallet first.");
      return;
    }
    try {
      setJoining(true);
      const amountLamports = solToLamports(joinAmount);
      await program.methods
        .joinDuel(amountLamports)
        .accounts({ bidder: publicKey, duel: getDuelPda() })
        .rpc();
      await loadDuel();
      await loadMarketplace();
    } catch (err: any) {
      setJoinError(err.message ?? "Join failed.");
    } finally {
      setJoining(false);
    }
  }

  async function handleManualRaise(newBidLamports: BN) {
    setRaiseError(null);
    if (!program || !publicKey || !duel) {
      setRaiseError("Connect a wallet first.");
      return;
    }
    if (!isMyTurn) { setRaiseError("It is not your turn to raise."); return; }
    if (now >= duel.endsAt.toNumber()) { setRaiseError("The auction timer has ended; bids are closed."); return; }
    try {
      setRaising(true);
      await program.methods
        .raise(newBidLamports)
        .accounts({ bidder: publicKey, duel: getDuelPda() })
        .rpc();
      await loadDuel();
      await loadMarketplace();
    } catch (err: any) {
      setRaiseError(err.message ?? "Raise failed.");
    } finally {
      setRaising(false);
    }
  }

  async function approveRaise() {
    setRaiseError(null);
    const request = pendingRaiseApproval;
    if (!request || !program || !publicKey || !duel || request.owner !== publicKey.toBase58()) {
      setRaiseError("The pending bid approval no longer matches the connected wallet.");
      return;
    }
    const currentBid = duel.bidA.gte(duel.bidB) ? duel.bidA : duel.bidB;
    if (request.duel !== getDuelPda().toBase58() || request.roomCreatedAt !== duel.createdAt.toString() ||
        request.amountLamports <= BigInt(currentBid.toString()) ||
        request.amountLamports > BigInt(duel.maxPrice.toString()) ||
        duel.turn.toBase58() !== publicKey.toBase58() || now >= duel.endsAt.toNumber()) {
      setPendingRaiseApproval(null);
      setRaiseError("This approval expired or belongs to a different room instance or bid turn.");
      return;
    }
    try {
      askFirstQueue.resolve(request.id, publicKey.toBase58(), "approve", now);
      askFirstQueue.consume(request.id, publicKey.toBase58(), now);
      setRaising(true);
      const signature = await program.methods
        .raise(new BN(request.amountLamports.toString()))
        .accounts({ bidder: publicKey, duel: getDuelPda() })
        .rpc();
      setPendingRaiseApproval(null);
      const txUrl = `${connection.rpcEndpoint.includes("devnet") ? "https://explorer.solana.com/tx/" + signature + "?cluster=devnet" : ""}`;
      setAgentHistory((history) => {
        const matching = history.findIndex((entry) => entry.action === "Raise" && entry.amount === request.amountLamports && !entry.signature);
        if (matching < 0) return [{ id: signature, at: now, action: "Raise", amount: request.amountLamports,
          signature: txUrl || signature, reason: "Approved by the wallet and submitted." }, ...history].slice(0, 5);
        return history.map((entry, index) => index === matching
          ? { ...entry, signature: txUrl || signature, reason: "Approved by the wallet and submitted." } : entry);
      });
      await loadDuel();
      await loadMarketplace();
    } catch (err: any) {
      setRaiseError(err.message ?? "Raise failed.");
      setPendingRaiseApproval(null);
    } finally {
      setRaising(false);
    }
  }

  function rejectRaise() {
    if (pendingRaiseApproval && publicKey) {
      try { askFirstQueue.resolve(pendingRaiseApproval.id, publicKey.toBase58(), "reject", now); } catch { /* stale approval */ }
      setAgentHistory((history) => [{ id: pendingRaiseApproval.id, at: now, action: "Rejected",
        amount: pendingRaiseApproval.amountLamports, reason: "You rejected the proposed bid." }, ...history].slice(0, 5));
    }
    setPendingRaiseApproval(null);
  }

  function applyAgentPreset(preset: AgentPreset) {
    setAgentPreset(preset);
    const defaults = AGENT_PRESETS[preset];
    setAgentPerBidLimit(defaults.perBidSol);
    setAgentAggression(defaults.aggression);
    setAgentPatience(defaults.patience);
    setAgentWalkAway(defaults.walkAway);
  }

  async function createSignedMandate() {
    setAgentError(null);
    setAgentNotice(null);
    if (!publicKey || !signMessage || !duel || !duelAddress || !program) {
      setAgentError("Connect a message-signing wallet and open a room.");
      return;
    }
    try {
      const cluster = supportedCluster(connection.rpcEndpoint);
      if (!cluster) throw new Error("Use Devnet or Localnet to create a mandate.");
      const nonceBytes = new Uint8Array(16);
      globalThis.crypto.getRandomValues(nonceBytes);
      const nonce = [...nonceBytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
      const expirySeconds = Math.floor(new Date(agentExpiry).getTime() / 1000);
      if (!Number.isFinite(expirySeconds) || expirySeconds <= now) throw new Error("Mandate expiry must be in the future.");
      const expiresAt = new Date(expirySeconds * 1000).toISOString();
      const maxBidLamports = BigInt(agentSolToLamports(agentMaxBid).toString());
      const maxPerRaiseLamports = BigInt(agentSolToLamports(agentPerBidLimit).toString());
      if (maxBidLamports > BigInt(duel.maxPrice.toString())) throw new Error("Maximum bid cannot exceed this room's maximum price.");
      if (maxPerRaiseLamports > maxBidLamports) throw new Error("Maximum increase per turn cannot exceed the total bid cap.");
      const mandate: MandateV1 = {
        version: 1, cluster, program: program.programId.toBase58(),
        duel: getDuelPda().toBase58(), owner: publicKey.toBase58(),
        roomCreatedAt: duel.createdAt.toString(),
        agent: new PublicKey(agentWallet.trim() || publicKey.toBase58()).toBase58(),
        maxBidLamports: maxBidLamports.toString(),
        maxPerRaiseLamports: maxPerRaiseLamports.toString(), expiresAt, nonce,
      };
      const message = createMandateMessage(mandate);
      const signature = await signMessage(new TextEncoder().encode(message));
      const signatureBase64 = btoa(String.fromCharCode(...signature));
      const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(message));
      const mandateId = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
      setAgentMandate({ value: mandate, id: mandateId });
      await navigator.clipboard.writeText(JSON.stringify({ mandate, signatureBase64 }));
      setAgentNotice("Signed mandate copied. Register it with the MCP server to activate its limits.");
    } catch (err: any) {
      setAgentError(err.message ?? "Could not sign the mandate.");
    }
  }

  async function revokeAgent() {
    setAgentError(null);
    setAgentNotice(null);
    setAgentExpanded(true);
    try {
      if (agentMandate && signMessage) {
        const message = createMandateRevocationMessage(agentMandate.value, agentMandate.id);
        const signature = await signMessage(new TextEncoder().encode(message));
        const signatureBase64 = btoa(String.fromCharCode(...signature));
        await navigator.clipboard.writeText(JSON.stringify({ mandateId: agentMandate.id, signatureBase64 }));
        setAgentNotice("Signed revocation copied. Submit it with awan_revoke_mandate.");
      } else {
        setAgentNotice("Autopilot disabled.");
      }
      rejectRaise();
      setAgentMode("off");
      setAgentMandate(null);
    } catch (err: any) {
      setAgentError(err.message ?? "Could not revoke the agent mandate.");
    }
  }

  async function handleConcede(skipConfirmation = false) {
    setConcedeError(null);
    if (!program || !duel || !publicKey || !isMyTurn || now >= duel.endsAt.toNumber()) return;
    if (!skipConfirmation && !window.confirm("Concede this auction? Your escrowed SOL will be refunded, and the other bidder receives the NFT and their standing bid is paid to the seller.")) return;
    const bidderA = duel.bidderA as PublicKey;
    const winner = bidderA.equals(publicKey) ? duel.bidderB : bidderA;
    const tokenProgram = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
    const associatedTokenProgram = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
    const [vault] = PublicKey.findProgramAddressSync([new TextEncoder().encode("vault"), getDuelPda().toBuffer()], program.programId);
    const associatedAddress = (owner: PublicKey) => PublicKey.findProgramAddressSync(
      [owner.toBuffer(), tokenProgram.toBuffer(), duel.nftMint.toBuffer()], associatedTokenProgram,
    )[0];
    try {
      setConceding(true);
      await program.methods.concede().accountsPartial({
        conceder: publicKey,
        duel: getDuelPda(),
        vault,
        seller: duel.seller,
        winner,
        nftMint: duel.nftMint,
        vaultNftAccount: associatedAddress(vault),
        winnerNftAccount: associatedAddress(winner),
        tokenProgram,
        associatedTokenProgram,
        systemProgram: SystemProgram.programId,
      }).rpc();
      await loadDuel();
      await loadMarketplace();
    } catch (err: any) {
      setConcedeError(err.message ?? "Could not concede this auction.");
    } finally {
      setConceding(false);
    }
  }

  function rejectConcede() {
    if (pendingConcedeApproval) {
      setLastHistoryDecision(pendingConcedeApproval.key);
      setAgentHistory((history) => [{ id: pendingConcedeApproval.id, at: now, action: "Rejected concede",
        reason: "You rejected the proposed concede." }, ...history].slice(0, 5));
    }
    setPendingConcedeApproval(null);
  }

  async function approveConcede() {
    const approval = pendingConcedeApproval;
    if (!approval || !duel || !publicKey || approval.expiresAt <= now || approval.duel !== getDuelPda().toBase58() ||
        approval.roomCreatedAt !== duel.createdAt.toString() ||
        approval.turn !== publicKey.toBase58() || !isMyTurn || now >= duel.endsAt.toNumber()) {
      setPendingConcedeApproval(null);
      setAgentError("The concede approval expired or no longer matches this turn.");
      return;
    }
    setLastHistoryDecision(approval.key);
    setPendingConcedeApproval(null);
    setAgentHistory((history) => [{ id: approval.id, at: now, action: "Concede approved",
      reason: "Approved for this turn; the connected wallet will review the transaction." }, ...history].slice(0, 5));
    await handleConcede(true);
  }

  function getRaiseOptions(): { label: string; lamports: BN; sol: number }[] {
    if (!duel) return [];
    const leading = duel.bidA.gte(duel.bidB) ? duel.bidA : duel.bidB;
    const max = duel.maxPrice as BN;
    if (leading.gte(max)) return [];
    const remaining = max.sub(leading);
    const options = [0.1, 0.25, 0.5, 1.0].map((pct) => ({
      label: pct === 1 ? "Buyout" : `+${pct * 100}%`,
      lamports: leading.add(remaining.muln(Math.round(pct * 100)).divn(100)),
    }));
    const unique = new Map<string, { label: string; lamports: BN; sol: number }>();
    for (const option of options) {
      if (option.lamports.gt(leading) && option.lamports.lte(max)) {
        unique.set(option.lamports.toString(), { ...option, sol: option.lamports.toNumber() / LAMPORTS_PER_SOL });
      }
    }
    return [...unique.values()];
  }

  const nftPreviewMint = duel ? duel.nftMint.toBase58() : "AwanDeck";
  const isMyTurn =
    duel && publicKey && duel.turn.toBase58() === publicKey.toBase58();
  const canConcede = Boolean(
    isMyTurn && duel && publicKey &&
    !duel.seller.equals(publicKey) &&
    (duel.bidderA.equals(publicKey) || duel.bidderB.equals(publicKey)) &&
    Object.keys(duel.status)[0] === "open" && now < duel.endsAt.toNumber()
  );
  const agentCluster = supportedCluster(connection.rpcEndpoint);
  const agentExpirySeconds = agentExpiry ? Math.floor(new Date(agentExpiry).getTime() / 1000) : 0;
  let agentDecision: PolicyDecision | null = null;
  let agentDecisionError: string | null = null;
  if (agentMode !== "off" && duel && publicKey && agentCluster) {
    try {
      const rawStatus = Object.keys(duel.status)[0];
      const bidderA = duel.bidderA.toBase58() === PublicKey.default.toBase58() ? null : duel.bidderA.toBase58();
      const bidderB = duel.bidderB.toBase58() === PublicKey.default.toBase58() ? null : duel.bidderB.toBase58();
      const bidA = BigInt(duel.bidA.toString());
      const bidB = BigInt(duel.bidB.toString());
      const currentBid = bidA > bidB ? bidA : bidB;
      const agentRoom: DuelView = {
        address: getDuelPda().toBase58(), seller: duel.seller.toBase58(), nftMint: duel.nftMint.toBase58(),
        minPrice: BigInt(duel.minPrice.toString()), maxPrice: BigInt(duel.maxPrice.toString()),
        bidderA, bidderB, bidA, bidB, turn: rawStatus === "open" ? duel.turn.toBase58() : null,
        currentBid, nextBidMinimum: currentBid > 0n ? currentBid + 1n : BigInt(duel.minPrice.toString()),
        durationSeconds: BigInt(duel.durationSeconds.toString()), createdAt: BigInt(duel.createdAt.toString()),
        endsAt: rawStatus === "open" ? BigInt(duel.endsAt.toString()) : null,
        status: rawStatus === "open" && now < duel.endsAt.toNumber() ? "bidding" : rawStatus === "open" ? "ended" :
          rawStatus === "settled" ? "settled" : now >= duel.createdAt.toNumber() + duel.durationSeconds.toNumber() ? "expired" : "waiting_for_second_bidder",
        rawStatus: rawStatus === "open" ? "open" : rawStatus === "settled" ? "settled" : "awaitingBidders",
      };
      const maxBid = BigInt(agentSolToLamports(agentMaxBid).toString());
      const preset = AGENT_PRESETS[agentPreset];
      const strategy: PolicyStrategy = {
        maxBid,
        minIncrement: BigInt(agentSolToLamports(preset.incrementSol).toString()),
        aggression: Number(agentAggression),
        patience: Number(agentPatience),
        walkAway: Number(agentWalkAway),
      };
      const policyAgent = new PublicKey(agentWallet.trim() || publicKey.toBase58()).toBase58();
      const mandate: AgentMandate = {
        id: agentMandate?.id ?? "local-policy-preview", agent: policyAgent, duel: agentRoom.address,
        cluster: agentCluster, maxBid, perRaiseLimit: BigInt(agentSolToLamports(agentPerBidLimit).toString()),
        expiresAt: agentExpirySeconds, revoked: false,
      };
      agentDecision = decide({ room: agentRoom, cluster: agentCluster, nowSeconds: now,
        secondsOnTurn: Math.max(0, now - turnObservedAt) }, mandate, strategy);
    } catch (err: any) {
      agentDecisionError = err.message ?? "Agent settings are invalid.";
    }
  }

  useEffect(() => {
    if (agentMode === "off" || !duel || !publicKey || !agentDecision) return;
    const key = `${getDuelPda().toBase58()}:${agentDecision.action}:${agentDecision.amount?.toString() ?? ""}:${duel.turn.toBase58()}:${duel.bidA.toString()}:${duel.bidB.toString()}`;
    if (key === lastHistoryDecision) return;
    setLastHistoryDecision(key);
    const action = agentDecision.action === "raise" ? "Raise" : agentDecision.action === "concede" ? "Concede" :
      agentDecision.action === "hold" ? "Wait" : "No action";
    setAgentHistory((history) => [{ id: key, at: now, action, amount: agentDecision?.amount,
      reason: agentDecision?.reasons[0] ?? "No action is available." }, ...history].slice(0, 5));
  }, [agentMode, duel?.turn?.toBase58(), duel?.bidA?.toString(), duel?.bidB?.toString(), agentDecision?.action,
    agentDecision?.amount?.toString(), agentDecision?.reasons[0], publicKey?.toBase58()]);

  useEffect(() => {
    if ((agentMode !== "ask-first" && agentMode !== "autopilot") || !agentDecision ||
        agentDecision.action !== "raise" || agentDecision.amount === undefined || !duel || !publicKey || agentExpirySeconds <= now) return;
    if (pendingRaiseApproval?.amountLamports === agentDecision.amount && pendingRaiseApproval.duel === getDuelPda().toBase58()) return;
    try {
      if (agentWallet.trim() && new PublicKey(agentWallet.trim()).toBase58() !== publicKey.toBase58()) return;
      const leading = duel.bidA.gte(duel.bidB) ? duel.bidA : duel.bidB;
      const maxBidLamports = BigInt(agentSolToLamports(agentMaxBid).toString());
      const perRaiseLamports = BigInt(agentSolToLamports(agentPerBidLimit).toString());
      const approval = askFirstQueue.create({
        owner: publicKey.toBase58(), agent: publicKey.toBase58(), duel: getDuelPda().toBase58(),
        roomCreatedAt: duel.createdAt.toString(),
        amountLamports: agentDecision.amount, currentBidLamports: BigInt(leading.toString()),
        maxBidLamports, maxPerRaiseLamports: perRaiseLamports,
        reasons: agentDecision.reasons, expiresAt: Math.min(agentExpirySeconds, now + 120),
      }, now);
      setRaiseError(null);
      setPendingRaiseApproval(approval);
      setAgentExpanded(true);
    } catch (err: any) {
      setAgentError(err.message ?? "Could not prepare this bid for approval.");
    }
  }, [agentMode, agentDecision?.action, agentDecision?.amount?.toString(), duel?.turn?.toBase58(),
    duel?.bidA?.toString(), duel?.bidB?.toString(), pendingRaiseApproval?.amountLamports?.toString(),
    publicKey?.toBase58(), agentWallet, agentMaxBid, agentPerBidLimit, agentExpirySeconds, now]);

  const concedeDecisionKey = agentDecision?.action === "concede" && duel && publicKey
    ? `${getDuelPda().toBase58()}:${duel.createdAt.toString()}:concede:${duel.turn.toBase58()}:${duel.bidA.toString()}:${duel.bidB.toString()}` : "";

  useEffect(() => {
    if ((agentMode !== "ask-first" && agentMode !== "autopilot") || !concedeDecisionKey || !duel || !publicKey ||
        !isMyTurn || !agentCluster || agentExpirySeconds <= now || concedeDecisionKey === lastHistoryDecision ||
        pendingConcedeApproval?.key === concedeDecisionKey) return;
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    const id = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    setPendingConcedeApproval({ id, key: concedeDecisionKey, duel: getDuelPda().toBase58(), roomCreatedAt: duel.createdAt.toString(),
      turn: publicKey.toBase58(), expiresAt: Math.min(agentExpirySeconds, now + 120) });
    setAgentExpanded(true);
  }, [agentMode, concedeDecisionKey, duel?.turn?.toBase58(), duel?.bidA?.toString(), duel?.bidB?.toString(),
    publicKey?.toBase58(), isMyTurn, agentCluster, agentExpirySeconds, now, lastHistoryDecision, pendingConcedeApproval?.key]);

  const rivalIsLeading = Boolean(duel && publicKey &&
    (duel.bidA.gte(duel.bidB) ? !duel.bidderA.equals(publicKey) : !duel.bidderB.equals(publicKey)));
  const decisionLine = pendingRaiseApproval
    ? `Raise to ${formatLamports(pendingRaiseApproval.amountLamports)} SOL. ${rivalIsLeading ? "Rival raised; under your limit." : "Within your bid limit."}`
    : pendingConcedeApproval ? "Concede now. Your remaining deposit is returned; the other bidder receives the NFT."
    : !duel ? "Open an auction room to get a bid recommendation."
    : agentMode === "off" ? "Agent is off."
    : !agentCluster ? "Agent recommendations are unavailable on this cluster."
    : agentDecisionError ? "Review the agent settings and try again."
    : !isMyTurn ? "Wait. It is not your turn."
    : agentDecision?.action === "raise" && agentDecision.amount !== undefined
      ? `Raise to ${formatLamports(agentDecision.amount)} SOL. ${rivalIsLeading ? "Rival raised; under your limit." : "Within your bid and per-bid limits."}`
    : agentDecision?.action === "concede" ? "Concede now. The price passed your walk-away limit."
    : agentDecision?.action === "hold" ? "Wait. Your patience setting has not elapsed."
    : "No bid is available within your settings.";
  const currentBidLamports = duel ? BigInt((duel.bidA.gte(duel.bidB) ? duel.bidA : duel.bidB).toString()) : 0n;
  let bidRoomLeft = 0n;
  try { bidRoomLeft = BigInt(agentSolToLamports(agentMaxBid).toString()) - currentBidLamports; } catch { /* input error is shown below */ }
  if (bidRoomLeft < 0n) bidRoomLeft = 0n;
  const agentDeadline = duel ? Object.keys(duel.status)[0] === "open" ? duel.endsAt.toNumber() :
    duel.createdAt.toNumber() + duel.durationSeconds.toNumber() : 0;
  const timeRemaining = Math.max(0, agentDeadline - now);
  const timeRemainingText = timeRemaining >= 3600 ? `${Math.floor(timeRemaining / 3600)}h ${Math.floor((timeRemaining % 3600) / 60)}m` :
    timeRemaining >= 60 ? `${Math.floor(timeRemaining / 60)} min` : `${timeRemaining}s`;
  const activeAgentError = agentError ?? raiseError ?? agentDecisionError ?? (duelAddress && !duel && !loading ? error : null);
  const agentWalletMismatch = Boolean(publicKey && agentWallet.trim() && (() => {
    try { return new PublicKey(agentWallet.trim()).toBase58() !== publicKey.toBase58(); }
    catch { return false; }
  })());

  return (
    <div className="awan-app">
      <div className="awan-header">
        <div className="brand-lockup">
          <div className="brand-mark">A</div>
          <div>
            <h1>Awan<span className="brand-period">.</span></h1>
            <p className="awan-endpoint">NFT auctions on {NETWORK_LABEL}</p>
          </div>
        </div>
        <WalletMultiButton />
      </div>
      {IS_DEMO_MODE && <p className="demo-mode-banner" role="status">DEMO MODE · {NETWORK_LABEL}</p>}
      {import.meta.env.DEV && CONFIG_WARNING && <p className="config-warning" title={CONFIG_WARNING_DETAILS} role="status">{CONFIG_WARNING}</p>}
      {rpcState === "offline" && (import.meta.env.DEV
        ? <p className="config-warning rpc-warning" role="status">
          {NETWORK_LABEL} RPC is unreachable. Check your internet connection or RPC endpoint.
          <button type="button" onClick={() => setRpcRetry((attempt) => attempt + 1)}>Retry</button>
        </p>
        : <p className="rpc-production-status" role="status">{NETWORK_LABEL} is temporarily unreachable.</p>)}
      {import.meta.env.DEV && rpcState === "checking" && <p className="rpc-status" role="status">Checking {NETWORK_LABEL} RPC…</p>}

      {connected && publicKey && (
        <p className="awan-wallet-line">
          <span className="connection-dot" /> Connected <code>{publicKey.toBase58()}</code>
        </p>
      )}

      <section className="intro">
        <p className="eyebrow">{NETWORK_LABEL.toUpperCase()} • ON-CHAIN NFT AUCTIONS</p>
        <h2>Two bidders.<br /><span>One winner.</span></h2>
        <p>Browse auctions without a wallet. Connect one to list an NFT or join a room.</p>
      </section>

      <div className="awan-card role-switch-card">
        <div className="section-heading">
          <div>
            <span className="step-label">00 / SELECT ROLE</span>
            <h2>Choose how you want to play</h2>
          </div>
        </div>
        <div className="role-switch" role="tablist" aria-label="User role selector">
          <button
            className={`awan-button role-button ${userRole === "bidder" ? "role-button-active" : ""}`}
            onClick={() => setUserRole("bidder")}
          >
            Bidder
          </button>
          <button
            className={`awan-button role-button ${userRole === "lister" ? "role-button-active" : ""}`}
            onClick={() => setUserRole("lister")}
          >
            Lister
          </button>
        </div>
      </div>

      {userRole === "bidder" ? (
        <>
          <div className="awan-card load-card">
            <div className="section-heading">
              <div><span className="step-label">01 / FIND AN AUCTION</span><h2>Browse auction rooms</h2></div>
              <span className="heading-icon">↗</span>
            </div>
            <div className="marketplace-block">
              <div className="section-heading">
                <div><span className="step-label">LIVE ON-CHAIN LISTINGS</span><h2>Browse auctions</h2></div>
                <button className="awan-button" onClick={loadMarketplace} disabled={marketLoading}>{marketLoading ? "Refreshing…" : "Refresh"}</button>
              </div>
              {marketAuctions.length === 0 ? <p className="hint">{marketLoading ? "Loading auctions…" : "No active auctions found on this network."}</p> : (
                <div className="market-grid">
                  {marketAuctions.map(({ publicKey: address, account }) => {
                    const status = Object.keys(account.status)[0];
                    const mint = account.nftMint.toBase58();
                    return <button className="market-item" key={address.toBase58()} onClick={() => openAuction(address)}>
                      <NftVisual mintAddress={mint} title={nftMetadata[mint]?.name} imageUrl={nftMetadata[mint]?.image} status={status === "open" ? "Live" : "Waiting"} />
                      {nftMetadata[mint]?.name && <strong className="market-name">{nftMetadata[mint].name}</strong>}
                      <span className="market-price">{(account.minPrice.toNumber() / LAMPORTS_PER_SOL).toFixed(2)} – {(account.maxPrice.toNumber() / LAMPORTS_PER_SOL).toFixed(2)} SOL</span>
                      <small>{status === "open" ? `Ends ${new Date(account.endsAt.toNumber() * 1000).toLocaleString()}` : "Waiting for two bidders"}</small>
                      <code>{address.toBase58().slice(0, 8)}…{address.toBase58().slice(-5)}</code>
                    </button>;
                  })}
                </div>
              )}
            </div>
            <div className="awan-row">
              <input
                type="text"
                placeholder="Paste an auction room address"
                value={duelAddress}
                onChange={(e) => setDuelAddress(e.target.value)}
                className="awan-input awan-pda-input"
              />
              <button className="awan-button awan-button-primary" onClick={loadDuel} disabled={loading}>
                {loading ? "Loading…" : "Open room"}
              </button>
            </div>
            {error && <p className="awan-error">{error}</p>}
            {settled && (
              <p className="awan-settled-banner">
                No active auction room exists at this address. It may have been settled or the address may be invalid.
              </p>
            )}

            {duel && (
              <div className="duel-overview">
                <div className="nft-hero">
                  <NftVisual mintAddress={duel.nftMint.toBase58()} title={nftMetadata[duel.nftMint.toBase58()]?.name} imageUrl={nftMetadata[duel.nftMint.toBase58()]?.image} status="Escrowed NFT" />
                  <div className="nft-hero__details">
                    <span className="step-label">NFT MINT</span>
                    <h3>{nftMetadata[duel.nftMint.toBase58()]?.name ?? `${duel.nftMint.toBase58().slice(0, 8)}…${duel.nftMint.toBase58().slice(-6)}`}</h3>
                    <p>Classic SPL one-of-one token held in the auction escrow.</p>
                    <div className="duel-topline"><span className="step-label">AUCTION ROOM</span><StatusBadge status={Object.keys(duel.status)[0]} /></div>
                  </div>
                </div>

                <div className="bidder-grid">
                  {[
                    { name: "Bidder A", key: duel.bidderA, bid: duel.bidA },
                    { name: "Bidder B", key: duel.bidderB, bid: duel.bidB },
                  ].map((bidder, index) => {
                    const turnIsLive = Object.keys(duel.status)[0] === "open" && duel.turn.toBase58() === bidder.key.toBase58();
                    return (
                      <div className={`bidder-panel ${turnIsLive ? "is-turn" : ""}`} key={bidder.name}>
                        <div className="bidder-label"><span className="bidder-avatar">{index === 0 ? "A" : "B"}</span>{bidder.name}{turnIsLive && <span className="turn-tag">UP NEXT</span>}</div>
                        <strong className="bid-amount">{(bidder.bid.toNumber() / LAMPORTS_PER_SOL).toFixed(2)} <small>SOL</small></strong>
                        <span className="wallet-short">{bidder.key.toBase58() === PublicKey.default.toBase58() ? "Waiting for bidder" : `${bidder.key.toBase58().slice(0, 5)}…${bidder.key.toBase58().slice(-5)}`}</span>
                      </div>
                    );
                  })}
                </div>
                <div className="duel-meta">
                  <div><span>PRICE RANGE</span><strong>{(duel.minPrice.toNumber() / LAMPORTS_PER_SOL).toFixed(2)} – {(duel.maxPrice.toNumber() / LAMPORTS_PER_SOL).toFixed(2)} SOL</strong></div>
                  <div><span>NFT MINT</span><strong title={duel.nftMint.toBase58()}>{duel.nftMint.toBase58().slice(0, 7)}…{duel.nftMint.toBase58().slice(-6)}</strong></div>
                  <div><span>{Object.keys(duel.status)[0] === "open" ? "AUCTION ENDS" : "BIDDING WINDOW"}</span><strong>{Object.keys(duel.status)[0] === "open" ? new Date(duel.endsAt.toNumber() * 1000).toLocaleString() : `${Math.max(0, Math.ceil((duel.createdAt.toNumber() + duel.durationSeconds.toNumber() - now) / 60))} min left for two bidders to join`}</strong></div>
                </div>
                {Object.keys(duel.status)[0] === "open" && <p className="hint">{now < duel.endsAt.toNumber() ? `Time left: ${Math.floor((duel.endsAt.toNumber() - now) / 3600)}h ${Math.floor(((duel.endsAt.toNumber() - now) % 3600) / 60)}m ${Math.max(0, (duel.endsAt.toNumber() - now) % 60)}s` : "Bidding has ended. Anyone can settle this auction."}</p>}
                {Object.keys(duel.status)[0] === "open" && <p className="hint">A valid raise must beat the other bidder’s current bid. If final bids tie, bidder B wins.</p>}
                <button className="awan-button" onClick={() => openAuction(getDuelPda())} disabled={loading}>{loading ? "Refreshing room…" : "Refresh room"}</button>
                {Object.keys(duel.status)[0] === "open" && now >= duel.endsAt.toNumber() && <button className="awan-button awan-button-primary" onClick={handleFinalize} disabled={settling || !publicKey}>{settling ? "Settling…" : "Settle auction and transfer NFT"}</button>}
                {Object.keys(duel.status)[0] === "awaitingBidders" && publicKey && now >= duel.createdAt.toNumber() + duel.durationSeconds.toNumber() && <button className="awan-button awan-button-danger" onClick={handleCancelListing} disabled={cancelling}>{cancelling ? "Returning NFT…" : "Return NFT and refund first bidder"}</button>}
                <details className="duel-details"><summary>Seller and account details</summary><div className="awan-field"><span className="awan-field-label">Seller</span><span className="awan-field-value">{duel.seller.toBase58()}</span></div><div className="awan-field"><span className="awan-field-label">Auction room address</span><span className="awan-field-value">{duelAddress}</span></div></details>
              </div>
            )}
          </div>

          <div className="awan-card">
            <div className="section-heading"><div><span className="step-label">02 / JOIN AN AUCTION</span><h2>Join this auction</h2></div><span className="heading-icon">＋</span></div>
            <p className="hint">
              Joins using whichever wallet is currently connected. Locks the
              auction's full maximum price, regardless of your opening bid.
            </p>
            <div className="awan-row">
              <input
                type="text"
                value={joinAmount}
                onChange={(e) => setJoinAmount(e.target.value)}
                className="awan-input"
                style={{ maxWidth: "160px" }}
              />
              <span className="input-suffix">SOL opening bid</span>
              {!publicKey && <p className="hint">Connect a wallet to join. Your wallet must cover the full maximum price plus transaction fees.</p>}
              <button className="awan-button awan-button-primary" onClick={handleJoin} disabled={joining || !publicKey || !duel || Object.keys(duel.status)[0] !== "awaitingBidders"}>
                {joining ? "Joining…" : !publicKey ? "Connect wallet to join" : "Join auction"}
              </button>
            </div>
            {joinError && <p className="awan-error">{joinError}</p>}
          </div>

          {duel && Object.keys(duel.status)[0] === "open" && (
            <div className="awan-card">
              <div className="section-heading"><div><span className="step-label">YOUR MOVE</span><h2>Raise the bid</h2></div><span className="heading-icon">↑</span></div>
              {!isMyTurn && <p className="hint">Not your turn. The other bidder must act first.</p>}
              <div className="awan-row">
                {getRaiseOptions().map((opt) => (
                  <button
                    key={opt.label}
                    className="awan-button"
                    onClick={() => void handleManualRaise(opt.lamports)}
                    disabled={!isMyTurn || raising}
                  >
                    {opt.label} ({formatLamports(BigInt(opt.lamports.toString()))} SOL)
                  </button>
                ))}
                {canConcede && <button className="awan-button awan-button-danger" onClick={() => void handleConcede()} disabled={conceding || raising}>{conceding ? "Conceding…" : "Concede and forfeit"}</button>}
                {getRaiseOptions().length === 0 && <span className="hint">The maximum price has been reached. The auction will settle after its timer ends.</span>}
              </div>
              {raiseError && <p className="awan-error">{raiseError}</p>}
              {concedeError && <p className="awan-error">{concedeError}</p>}

            </div>
          )}
          <section className="agent-panel" aria-label="Auction agent">
            {publicKey ? <div className="agent-panel__header">
              <button className="agent-panel__toggle" aria-expanded={agentExpanded} onClick={() => setAgentExpanded((expanded) => !expanded)}>
                Agent: {agentMode === "off" ? "Off" : agentMode === "ask-first" ? "Ask first" : "Autopilot"}
              </button>
              {agentMode === "autopilot" && <button className="agent-panel__revoke" onClick={revokeAgent}>Revoke</button>}
            </div> : <div className="agent-panel__connect"><span>Connect a wallet to use the agent.</span><WalletMultiButton /></div>}
            {agentExpanded && publicKey && <div className="agent-panel__body">
              {!agentCluster ? <p className="agent-warning">Agent supports Devnet or Localnet.</p> : loading ?
                <p className="agent-muted">Loading auction room…</p> : activeAgentError ?
                <p className="agent-error" role="alert"><span>{activeAgentError}</span>
                  <button onClick={() => { setAgentError(null); setRaiseError(null); if (duelAddress) void loadDuel(); else void loadMarketplace(); }}>Retry</button>
                </p> : <>
                <div className="agent-mode-switch" role="group" aria-label="Agent mode">
                  {(["off", "ask-first", "autopilot"] as AgentMode[]).map((mode) => (
                    <button key={mode} className={agentMode === mode ? "is-active" : ""} aria-pressed={agentMode === mode}
                      onClick={() => { if (mode === "off" && pendingRaiseApproval) rejectRaise(); if (mode === "off" && pendingConcedeApproval) rejectConcede(); setAgentMode(mode); }}>
                      {mode === "ask-first" ? "Ask first" : mode === "autopilot" ? "Autopilot" : "Off"}
                    </button>
                  ))}
                </div>
                <label className="agent-field"><span>Preset</span><select value={agentPreset} onChange={(event) => applyAgentPreset(event.target.value as AgentPreset)}>
                  <option value="cautious">Cautious</option><option value="balanced">Balanced</option><option value="aggressive">Aggressive</option>
                </select></label>
                <label className="agent-field"><span>Max bid (SOL)</span><input type="number" min="0.01" step="0.01" inputMode="decimal" value={agentMaxBid} onChange={(event) => setAgentMaxBid(event.target.value)} /></label>
                <p className="agent-decision" aria-live="polite">{decisionLine}</p>
                {pendingRaiseApproval && <div className="agent-approval">
                  <button className="agent-approve" onClick={approveRaise} disabled={raising || !isMyTurn || pendingRaiseApproval.expiresAt <= now}>
                    {raising ? "Waiting for wallet…" : `Approve ${formatLamports(pendingRaiseApproval.amountLamports)} SOL`}
                  </button>
                  <button className="agent-reject" onClick={rejectRaise} disabled={raising}>Reject</button>
                </div>}
                {pendingConcedeApproval && <div className="agent-approval">
                  <button className="agent-approve" onClick={() => void approveConcede()} disabled={!isMyTurn || pendingConcedeApproval.expiresAt <= now}>Approve concede</button>
                  <button className="agent-reject" onClick={rejectConcede}>Reject</button>
                </div>}
                {agentMode === "autopilot" && <p className="agent-muted">Autopilot recommends only. Each transaction still needs your approval.</p>}
                {agentWalletMismatch && <p className="agent-muted">External agent signing is disabled in this MVP.</p>}
                {duel && <p className="agent-status">{formatLamports(bidRoomLeft)} SOL left, {timeRemainingText}</p>}
                {agentNotice && <p className="agent-muted" role="status">{agentNotice}</p>}
                <details className="agent-advanced"><summary>Advanced</summary>
                  <label className="agent-field"><span>Agent wallet (optional)</span><input type="password" autoComplete="off" spellCheck={false} value={agentWallet} onChange={(event) => setAgentWallet(event.target.value)} placeholder="Use connected wallet" /></label>
                  <label className="agent-field"><span>Per-bid limit (SOL)</span><input type="number" min="0" step="0.01" inputMode="decimal" value={agentPerBidLimit} onChange={(event) => setAgentPerBidLimit(event.target.value)} /></label>
                  <label className="agent-field"><span>Aggression (0–1)</span><input type="number" min="0" max="1" step="0.1" value={agentAggression} onChange={(event) => setAgentAggression(event.target.value)} /></label>
                  <label className="agent-field"><span>Patience (seconds)</span><input type="number" min="0" step="1" value={agentPatience} onChange={(event) => setAgentPatience(event.target.value)} /></label>
                  <label className="agent-field"><span>Walk-away ratio</span><input type="number" min="0" max="1" step="0.05" value={agentWalkAway} onChange={(event) => setAgentWalkAway(event.target.value)} /></label>
                  <label className="agent-field"><span>Mandate expiry</span><input type="datetime-local" value={agentExpiry} onChange={(event) => setAgentExpiry(event.target.value)} /></label>
                  <button className="agent-sign" onClick={createSignedMandate} disabled={!signMessage || !duel}>Sign mandate</button>
                </details>
                <details className="agent-history"><summary>History</summary>
                  {agentHistory.length === 0 ? <p className="agent-muted">No decisions yet.</p> : agentHistory.slice(0, 5).map((entry) => (
                    <details className="agent-history__item" key={entry.id}>
                      <summary><time>{new Date(entry.at * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>
                        <span>{entry.action}</span>{entry.amount !== undefined && <span>{formatLamports(entry.amount)} SOL</span>}
                        {entry.signature && (entry.signature.startsWith("https://")
                          ? <a href={entry.signature} target="_blank" rel="noreferrer">tx {entry.signature.split("/tx/")[1]?.slice(0, 6)}…</a>
                          : <span>tx {entry.signature.slice(0, 6)}…</span>)}
                      </summary><p>{entry.reason}</p>
                    </details>
                  ))}
                </details>
              </>}
            </div>}
          </section>
        </>
      ) : (
        <div className="awan-card listing-card">
          <div className="section-heading">
            <div><span className="step-label">LIST YOUR NFT</span><h2>Set up an auction</h2></div>
            <span className="heading-icon">◎</span>
          </div>

          <div className="listing-layout">
            <NftVisual mintAddress={listingMint || nftPreviewMint} title={nftMetadata[listingMint]?.name} imageUrl={nftMetadata[listingMint]?.image} status="Preview" />
            <div className="listing-form">
              <div className="listing-field"><span>Select an NFT in your wallet</span><div className="awan-row"><select className="awan-input" value={listingMint} onChange={(e) => setListingMint(e.target.value)}><option value="">Choose an NFT</option>{ownedNfts.map((nft) => <option key={nft.mint} value={nft.mint}>{nft.mint.slice(0, 8)}…{nft.mint.slice(-5)}</option>)}</select><button type="button" className="awan-button" onClick={loadMyNfts}>Load my NFTs</button></div>{nftLoadError && <small className="awan-error">{nftLoadError}</small>}{ownedNfts.length === 0 && <small className="hint">Connect your wallet, then load NFTs. Supports classic SPL one-of-one NFTs held in an associated token account.</small>}</div>
              <div className="listing-row">
                <label className="listing-field">
                  <span>Min price</span>
                  <input
                    className="awan-input"
                    type="number"
                    step="0.1"
                    value={listingMinPrice}
                    onChange={(e) => setListingMinPrice(e.target.value)}
                  />
                </label>
                <label className="listing-field">
                  <span>Max price</span>
                  <input
                    className="awan-input"
                    type="number"
                    step="0.1"
                    value={listingMaxPrice}
                    onChange={(e) => setListingMaxPrice(e.target.value)}
                  />
                </label>
              </div>
              <label className="listing-field"><span>Auction duration</span><select className="awan-input" value={listingDuration} onChange={(e) => setListingDuration(e.target.value)}><option value="60">1 minute (demo)</option><option value="300">5 minutes (demo)</option><option value="3600">1 hour</option><option value="21600">6 hours</option><option value="86400">24 hours</option><option value="604800">7 days</option><option value="2592000">30 days</option></select><small className="hint">This is the time to find two bidders. Once the second bidder joins, a new bidding timer of the same length starts.</small></label>
              <p className="hint">NFT name and artwork load from the token’s Metaplex metadata when available. Auction rooms are identified by their room address.</p>
              <p className="hint">Creating the auction transfers this NFT into escrow. Your wallet must own it and will pay the transaction and account rent.</p>
              <button className="awan-button awan-button-primary" type="button" onClick={handleCreateDuel} disabled={!connected || !publicKey || creatingDuel || !listingMint.trim()}>
                {!connected || !publicKey ? "Connect wallet to list" : creatingDuel ? "Creating auction…" : "Create auction"}
              </button>
              {createError && <p className="awan-error">{createError}</p>}
              {createdDuelAddress && <div className="listing-summary"><span>Auction created — share this auction room address</span><code className="awan-field-value">{createdDuelAddress}</code><button className="awan-button" type="button" onClick={() => navigator.clipboard.writeText(createdDuelAddress)}>Copy auction room address</button></div>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default App;
