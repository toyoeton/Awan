export type DisplayMetadata = { name: string; symbol?: string; image?: string };
const MAX_NAME_LENGTH = 200;
const MAX_SYMBOL_LENGTH = 32;

function isLocalOrPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") ||
      host.endsWith(".lan") || host.endsWith(".home.arpa") || host === "::" || host === "::1" ||
      host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80:")) return true;
  const parts = host.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part) || Number(part) > 255)) return false;
  const [first, second] = parts.map(Number);
  return first === 0 || first === 10 || first === 127 || first >= 224 ||
    (first === 169 && second === 254) || (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) || (first === 100 && second >= 64 && second <= 127);
}

export function resolveMetadataUrl(value: string): string | undefined {
  const input = value.trim();
  if (!input || /[\u0000-\u001f\u007f]/.test(input)) return undefined;
  if (input.startsWith("ipfs://")) {
    const path = input.slice(7).replace(/^ipfs\//, "").replace(/^\/+/, "");
    return path ? `https://ipfs.io/ipfs/${path}` : undefined;
  }
  if (input.startsWith("ar://")) {
    const path = input.slice(5).replace(/^\/+/, "");
    return path ? `https://arweave.net/${path}` : undefined;
  }
  try {
    const url = new URL(input);
    if (url.protocol !== "https:" || url.username || url.password || isLocalOrPrivateHost(url.hostname)) return undefined;
    return url.toString();
  } catch { return undefined; }
}

/** Selects display-only fields from untrusted NFT JSON; it never creates model or instruction input. */
export function selectDisplayMetadata(raw: unknown, fallback: { name: string; symbol?: string }): DisplayMetadata {
  const data = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
  const nameValue = typeof data.name === "string" ? data.name : fallback.name;
  const symbolValue = typeof data.symbol === "string" ? data.symbol : fallback.symbol;
  const imageValue = typeof data.image === "string" ? resolveMetadataUrl(data.image) : undefined;
  return {
    name: nameValue.slice(0, MAX_NAME_LENGTH),
    symbol: symbolValue?.slice(0, MAX_SYMBOL_LENGTH),
    image: imageValue,
  };
}
