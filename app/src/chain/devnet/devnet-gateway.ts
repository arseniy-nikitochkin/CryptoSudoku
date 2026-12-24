/**
 * The devnet `ChainGateway`, not yet wired (spec 8 "A network switch shows
 * devnet as not yet available"). Every action rejects with `NotWiredError`,
 * which says it waits for the TypeScript SDK (M7) and the devnet deployment
 * (M8); listings return nothing. M9 replaces this with an adapter over the
 * SDK that maps its progress reports onto the same events (spec 7.2).
 */

import type { Address } from "@solana/kit";
import { NotWiredError } from "../errors.ts";
import { type ChainEvent, createEmitter, type Unsubscribe } from "../events.ts";
import type {
  ActionOptions,
  BountyFilter,
  ChainGateway,
  ClaimResult,
  CloseBountyResult,
  CloseSubmissionResult,
  CommitResult,
  CreateBountyInput,
  CreateBountyResult,
  ExternalChange,
  ProveAndSubmitResult,
  RevealResult,
} from "../gateway.ts";
import type {
  Asset,
  Balances,
  BountyStatus,
  BountyView,
  ChainClock,
  SolverStatus,
  TokenAsset,
} from "../types.ts";

/** The devnet gateway before M7 and M8. */
export class DevnetGateway implements ChainGateway {
  readonly network = "devnet" as const;
  readonly simulated = false;
  readonly available = false;
  readonly simulation = null;
  private readonly emitter = createEmitter<ChainEvent>();

  getClock(): Promise<ChainClock> {
    return Promise.reject(new NotWiredError("getClock"));
  }

  subscribeClock(_listener: (clock: ChainClock) => void): Unsubscribe {
    return () => {};
  }

  subscribe(listener: (event: ChainEvent) => void): Unsubscribe {
    return this.emitter.subscribe(listener);
  }

  /**
   * Nothing to report before M7 and M8. The adapter that replaces this must
   * report other actors' account changes here, from an account subscription
   * or by polling (`ChainGateway.subscribeChanges`).
   */
  subscribeChanges(_listener: (change: ExternalChange) => void): Unsubscribe {
    return () => {};
  }

  recentEvents(): readonly ChainEvent[] {
    return [];
  }

  async listAssets(): Promise<readonly Asset[]> {
    return [];
  }

  async getAsset(_mint: Address): Promise<TokenAsset | null> {
    return null;
  }

  getBalances(_owner: Address): Promise<Balances> {
    return Promise.reject(new NotWiredError("getBalances"));
  }

  async listBounties(_filter?: BountyFilter): Promise<readonly BountyView[]> {
    return [];
  }

  async getBounty(_bounty: Address): Promise<BountyView | null> {
    return null;
  }

  async getBountyStatus(_bounty: Address): Promise<BountyStatus | null> {
    return null;
  }

  async getSolverStatus(_bounty: Address, _solver: Address): Promise<SolverStatus | null> {
    return null;
  }

  async listSolverStatuses(_solver: Address): Promise<readonly SolverStatus[]> {
    return [];
  }

  createBounty(_input: CreateBountyInput, _options: ActionOptions): Promise<CreateBountyResult> {
    return Promise.reject(new NotWiredError("createBounty"));
  }

  commit(
    _input: { readonly bounty: Address; readonly solution: Uint8Array },
    _options: ActionOptions,
  ): Promise<CommitResult> {
    return Promise.reject(new NotWiredError("commit"));
  }

  reveal(
    _input: { readonly bounty: Address; readonly solution?: Uint8Array },
    _options: ActionOptions,
  ): Promise<RevealResult> {
    return Promise.reject(new NotWiredError("reveal"));
  }

  claim(
    _input: { readonly bounty: Address; readonly solver?: Address },
    _options: ActionOptions,
  ): Promise<ClaimResult> {
    return Promise.reject(new NotWiredError("claim"));
  }

  closeBounty(
    _input: { readonly bounty: Address },
    _options: ActionOptions,
  ): Promise<CloseBountyResult> {
    return Promise.reject(new NotWiredError("closeBounty"));
  }

  closeSubmission(
    _input: { readonly bounty: Address },
    _options: ActionOptions,
  ): Promise<CloseSubmissionResult> {
    return Promise.reject(new NotWiredError("closeSubmission"));
  }

  proveAndSubmit(
    _input: { readonly bounty: Address; readonly solution: Uint8Array; readonly scheme: number },
    _options: ActionOptions,
  ): Promise<ProveAndSubmitResult> {
    return Promise.reject(new NotWiredError("proveAndSubmit"));
  }

  dispose(): void {}
}

/** A devnet gateway that is not wired yet. */
export function createDevnetGateway(): DevnetGateway {
  return new DevnetGateway();
}
