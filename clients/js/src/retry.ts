export type RetryOptions = {
  attempts?: number;
  initialDelayMs?: number;
  maxDelayMs?: number;
  sleep?: (milliseconds: number) => Promise<void>;
};

/** Bounded retry helper for idempotent RPC reads only. Do not use for transaction sends. */
export async function retryRpcRead<T>(read: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
  const attempts = options.attempts ?? 3;
  const initialDelayMs = options.initialDelayMs ?? 200;
  const maxDelayMs = options.maxDelayMs ?? 1_000;
  const sleep = options.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
  if (!Number.isInteger(attempts) || attempts < 1 || !Number.isFinite(initialDelayMs) || initialDelayMs < 0 ||
      !Number.isFinite(maxDelayMs) || maxDelayMs < initialDelayMs) {
    throw new Error("RPC retry attempts and delays are invalid.");
  }
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try { return await read(); }
    catch (error) {
      if (attempt + 1 === attempts) throw error;
      const delay = Math.min(initialDelayMs * (2 ** attempt), maxDelayMs);
      await sleep(delay);
    }
  }
  throw new Error("RPC read retry loop ended unexpectedly.");
}
