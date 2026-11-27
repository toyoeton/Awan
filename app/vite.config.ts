import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  resolve: {
    // Force Node's `buffer` imports through the browser polyfill package.
    alias: { buffer: "buffer/" },
  },
  optimizeDeps: { include: ["buffer"] },
  define: {
    global: "globalThis",
  },
});
