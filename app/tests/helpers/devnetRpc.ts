/**
 * A mocked JSON-RPC endpoint for the devnet preview's tests. It replaces
 * `fetch`, answers only the four methods the preview may call, and records
 * every request so a test can assert exactly which methods, addresses and
 * commitments were used. Any other method is recorded and answered with an
 * error, so that a read the spec does not allow shows up in `methods()`.
 */

import { vi } from "vitest";

export const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
export const OTHER_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
export const CLOCK_ADDRESS = "SysvarC1ock11111111111111111111111111111111";
/** What the mocked endpoint reports for 112 bytes unless a test says otherwise. */
export const RENT_112 = 1_781_760n;
export const FEE = 5_000n;
export const ENOUGH = FEE + RENT_112;

export interface RpcCall {
  readonly url: string;
  readonly method: string;
  readonly params: readonly unknown[];
}

export interface MockRpcOptions {
  genesis?: string;
  rent?: bigint;
  /** Balance by address; an address not listed has the `defaultBalance`. */
  balances?: Record<string, bigint>;
  defaultBalance?: bigint;
  unixTimestamp?: bigint;
  slot?: bigint;
}

export interface MockRpc {
  readonly calls: RpcCall[];
  /** Methods called, in order. */
  methods(): string[];
  callsOf(method: string): RpcCall[];
  setBalance(address: string, lamports: bigint): void;
  setRent(lamports: bigint): void;
  /** While true every request rejects like an unreachable endpoint. */
  unreachable: boolean;
  /** While set, `getBalance` rejects (a failed read) and the rest answers. */
  failBalance: boolean;
  /** Replaces the genesis hash the endpoint reports. */
  setGenesis(hash: string): void;
  restore(): void;
}

function u64(value: bigint): Uint8Array {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, value, true);
  return out;
}

function clockBytes(slot: bigint, unix: bigint): string {
  const bytes = new Uint8Array(40);
  bytes.set(u64(slot), 0);
  bytes.set(u64(0n), 8);
  bytes.set(u64(0n), 16);
  bytes.set(u64(0n), 24);
  new DataView(bytes.buffer).setBigInt64(32, unix, true);
  return btoa(String.fromCharCode(...bytes));
}

/**
 * Kit's HTTP transport raises the listener limit of the request's signal with
 * Node's `events.setMaxListeners`, which accepts only Node's own event
 * targets. happy-dom's `AbortSignal` is not one, so it is marked as one, the
 * way Node recognises its own (a registered symbol on the constructor). This
 * changes only how the test environment's signal is classified.
 */
function acceptHappyDomSignals(): void {
  const marker = Symbol.for("nodejs.event_target");
  for (const ctor of [AbortSignal, AbortController, EventTarget]) {
    (ctor as unknown as Record<symbol, unknown>)[marker] = true;
  }
}

export function installMockRpc(options: MockRpcOptions = {}): MockRpc {
  acceptHappyDomSignals();
  const balances = new Map<string, bigint>(Object.entries(options.balances ?? {}));
  const state = { genesis: options.genesis ?? DEVNET_GENESIS, rent: options.rent ?? RENT_112 };
  const defaultBalance = options.defaultBalance ?? 0n;
  const calls: RpcCall[] = [];
  const mock: MockRpc = {
    calls,
    methods: () => calls.map((c) => c.method),
    callsOf: (method) => calls.filter((c) => c.method === method),
    setBalance: (address, lamports) => balances.set(address, lamports),
    setRent: (lamports) => {
      state.rent = lamports;
    },
    setGenesis: (hash) => {
      state.genesis = hash;
    },
    unreachable: false,
    failBalance: false,
    restore: () => vi.unstubAllGlobals(),
  };
  const slot = options.slot ?? 1_000n;
  const unix = options.unixTimestamp ?? 1_800_000_000n;

  const answer = (method: string, params: readonly unknown[]): unknown => {
    switch (method) {
      case "getGenesisHash":
        return state.genesis;
      case "getMinimumBalanceForRentExemption":
        return Number(state.rent);
      case "getBalance": {
        const address = String(params[0]);
        return {
          context: { slot: Number(slot) },
          value: Number(balances.get(address) ?? defaultBalance),
        };
      }
      case "getAccountInfo": {
        if (params[0] !== CLOCK_ADDRESS) throw new Error(`unexpected account ${String(params[0])}`);
        return {
          context: { slot: Number(slot) },
          value: {
            data: [clockBytes(slot, unix), "base64"],
            executable: false,
            lamports: 1_169_280,
            owner: "Sysvar1111111111111111111111111111111111111",
            rentEpoch: 0,
            space: 40,
          },
        };
      }
      default:
        throw new Error(`method not allowed in the preview: ${method}`);
    }
  };

  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown, init?: { body?: unknown }) => {
      if (mock.unreachable) throw new TypeError("Failed to fetch");
      const request = JSON.parse(String(init?.body)) as {
        id: number;
        method: string;
        params?: unknown[];
      };
      const params = request.params ?? [];
      calls.push({ url: String(url), method: request.method, params });
      const reply = (body: object) =>
        new Response(JSON.stringify({ jsonrpc: "2.0", id: request.id, ...body }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      if (request.method === "getBalance" && mock.failBalance) {
        return reply({ error: { code: -32005, message: "Node is unhealthy" } });
      }
      try {
        return reply({ result: answer(request.method, params) });
      } catch (error) {
        return reply({ error: { code: -32601, message: (error as Error).message } });
      }
    }),
  );
  return mock;
}
