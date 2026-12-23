/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** RPC endpoint, https. Defaults to the public devnet endpoint (src/config.ts). */
  readonly VITE_RPC_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
