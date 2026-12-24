import { useSyncExternalStore } from "react";
import type { Address } from "../../chain/types.ts";
import { getNetwork, loadGateway, subscribeNetwork } from "../wallet/gateway.ts";
import { getSignerState, hydrateSigner, subscribeSigner } from "../wallet/signer.ts";
import { getDevnetEndpoint, subscribeDevnetEndpoint } from "./endpoint.ts";

/*
 * Whether the account the app acts for on devnet can pay for a commit (spec
 * 8, the last warning): its SOL balance read at confirmed commitment, against
 * one signature fee plus `getMinimumBalanceForRentExemption(112)` read from
 * the endpoint. Only on devnet, only when the endpoint's genesis hash is
 * devnet's, and only for a connected wallet or the devnet demo key: a
 * remembered wallet is no signer, so nothing is read for it.
 *
 * The balance is read when the account is connected or made, every 15
 * seconds while the page is visible and never while it is hidden, and when
 * the page becomes visible or regains focus. A failed read changes nothing
 * until a read succeeds.
 *
 * Light on purpose, for the header: the reads are imported on demand.
 */

/** How often the balance is read while the page is visible, in ms (spec 8: every 15 seconds). */
export const FUNDING_REFRESH_MS = 15_000;

/** What a commit costs, as read from the endpoint. */
export interface FundingCost {
  readonly fee: bigint;
  readonly deposit: bigint;
  readonly total: bigint;
}

/** What the store knows. */
export type Funding =
  /** Not on devnet, no account, or the endpoint is not confirmed as devnet. */
  | { readonly status: "off" }
  /** No read has succeeded yet for this account. */
  | { readonly status: "unknown"; readonly address: Address }
  | {
      readonly status: "known";
      readonly address: Address;
      readonly lamports: bigint;
      readonly cost: FundingCost;
      /** True when `lamports` is below `cost.total`; equal is enough. */
      readonly short: boolean;
      /** Local time of the read, in ms. */
      readonly readAt: number;
    };

const OFF: Funding = { status: "off" };

let state: Funding = OFF;
const listeners = new Set<() => void>();
let started = false;
let timer: ReturnType<typeof setInterval> | undefined;
let reading: Address | null = null;

function set(next: Funding) {
  state = next;
  for (const listener of [...listeners]) listener();
}

/** The account to read for, or null when nothing should be read. */
function target(): Address | null {
  if (getNetwork() !== "devnet") return null;
  if (getDevnetEndpoint().status !== "devnet") return null;
  const signer = getSignerState().signer;
  return signer?.network === "devnet" ? signer.address : null;
}

function visible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

/** One read of the balance and the cost. A failure leaves the state as it was. */
async function read(): Promise<void> {
  const address = target();
  if (!address || reading === address) return;
  reading = address;
  try {
    const [{ readCommitCost }, gateway] = await Promise.all([
      import("../../chain/devnet/cluster.ts"),
      loadGateway(),
    ]);
    if (gateway.network !== "devnet" || target() !== address) return;
    const [cost, balances] = await Promise.all([readCommitCost(), gateway.getBalances(address)]);
    if (target() !== address) return;
    set({
      status: "known",
      address,
      lamports: balances.lamports,
      cost,
      short: balances.lamports < cost.total,
      readAt: Date.now(),
    });
  } catch {
    // A failed read changes nothing until a read succeeds (spec 8).
  } finally {
    if (reading === address) reading = null;
  }
}

function stopTimer() {
  if (timer !== undefined) clearInterval(timer);
  timer = undefined;
}

function startTimer() {
  stopTimer();
  if (!target() || !visible()) return;
  timer = setInterval(() => {
    if (visible()) void read();
  }, FUNDING_REFRESH_MS);
}

/** Follows the network, the account and the endpoint: a new account is read at once. */
function evaluate() {
  const address = target();
  const current = state.status === "off" ? null : state.address;
  if (address === current) return;
  if (!address) {
    stopTimer();
    set(OFF);
    return;
  }
  set({ status: "unknown", address });
  startTimer();
  if (visible()) void read();
}

function onVisibility() {
  if (visible()) {
    startTimer();
    void read();
  } else {
    stopTimer();
  }
}

function onFocus() {
  void read();
}

function start() {
  if (started || typeof window === "undefined") return;
  started = true;
  hydrateSigner();
  subscribeNetwork(evaluate);
  subscribeSigner(evaluate);
  subscribeDevnetEndpoint(evaluate);
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("focus", onFocus);
  evaluate();
}

/** Hears every change; the first listener starts the store in the browser. */
export function subscribeFunding(listener: () => void): () => void {
  listeners.add(listener);
  start();
  return () => {
    listeners.delete(listener);
  };
}

/** What the store knows now. */
export function getFunding(): Funding {
  return state;
}

/** Reads the balance now, as when the page regains focus. */
export function refreshFunding(): Promise<void> {
  return read();
}

const getServerSnapshot = () => OFF;

/** Whether the devnet account can pay for a commit; "off" on the server and off devnet. */
export function useFunding(): Funding {
  return useSyncExternalStore(subscribeFunding, getFunding, getServerSnapshot);
}
