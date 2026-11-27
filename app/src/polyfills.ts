import { Buffer } from "buffer";

// This module must be imported before Solana libraries so their module bodies
// can use Buffer during evaluation in the browser.
globalThis.Buffer = Buffer;
