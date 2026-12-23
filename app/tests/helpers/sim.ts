import { getAddressDecoder } from "@solana/kit";
import { expect } from "vitest";
import {
  type ChainError,
  type ChainEvent,
  type CreateBountyInput,
  type CreateBountyResult,
  createMemorySolutionStore,
  type ErrorName,
  isChainError,
  type Signer,
  type SolutionStore,
} from "../../src/chain/index.ts";
import {
  createSimulatedGateway,
  type SimulatedGateway,
} from "../../src/chain/simulated/simulated-gateway.ts";
import type { SimMint } from "../../src/chain/simulated/world.ts";
import type { MintExtension } from "../../src/chain/types.ts";
import { type Side, solved, subset } from "./boards.ts";
import { markCovered } from "./direct.ts";

export interface Sim {
  readonly gw: SimulatedGateway;
  /** The solution store the gateway uses. */
  readonly store: SolutionStore;
  signer(label?: string): Promise<Signer>;
  events: ChainEvent[];
}

/** A fresh simulation: no persistence, no bots, fast slots, an in-memory solution store. */
export async function boot(): Promise<Sim> {
  const store = createMemorySolutionStore();
  const gw = await createSimulatedGateway({ persist: false, bots: false, solutionStore: store });
  gw.simulation.setSpeed(16);
  const events: ChainEvent[] = [];
  gw.subscribe((e) => events.push(e));
  return {
    gw,
    store,
    events,
    signer: (label) => gw.simulation.addDemoSigner(label),
  };
}

export interface Puzzle {
  readonly box: Side;
  readonly givens: Uint8Array;
  readonly solution: Uint8Array;
}

/** A puzzle whose solution is known; any valid solution wins (5.5), the givens need not be unique. */
export function puzzle(box: Side = 2, seed = 1): Puzzle {
  const solution = solved(box, seed);
  return { box, givens: subset(solution, 0.4, seed + 50), solution };
}

export const SCHEDULE = { commitFor: 100, revealFor: 3_600 } as const;

export function createInput(p: Puzzle, over: Partial<CreateBountyInput> = {}): CreateBountyInput {
  return {
    boxSide: p.box,
    givens: p.givens,
    prize: { asset: "SOL", perWinner: 1_000_000_000n },
    winners: 2,
    schedule: SCHEDULE,
    ...over,
  };
}

export async function createSol(
  sim: Sim,
  creator: Signer,
  p: Puzzle,
  over: Partial<CreateBountyInput> = {},
): Promise<CreateBountyResult> {
  return sim.gw.createBounty(createInput(p, over), { signer: creator });
}

/** Asserts the rejection is a program failure of `error`, landed (fee paid), at check `checkId`. */
export async function expectProgramError(
  promise: Promise<unknown>,
  expected: { error: ErrorName; checkId?: string; instruction?: string },
): Promise<ChainError> {
  const caught = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(caught, "expected the action to fail").not.toBeNull();
  expect(isChainError(caught)).toBe(true);
  const err = caught as ChainError;
  expect(err.detail).toMatchObject({ kind: "program", error: expected.error, landed: true });
  if (expected.checkId !== undefined)
    expect(err.detail).toMatchObject({ checkId: expected.checkId });
  if (err.detail.kind === "program") markCovered(err.detail.instruction, err.detail.checkId);
  if (expected.instruction !== undefined)
    expect(err.detail).toMatchObject({ instruction: expected.instruction });
  return err;
}

/** Asserts the rejection is the client's early check: nothing was sent. */
export async function expectPrecheck(
  promise: Promise<unknown>,
  expected: { error: ErrorName; checkId?: string },
): Promise<void> {
  const caught = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(isChainError(caught), "expected a ChainError").toBe(true);
  expect((caught as ChainError).detail).toMatchObject({ kind: "precheck", error: expected.error });
  if (expected.checkId !== undefined)
    expect((caught as ChainError).detail).toMatchObject({ checkId: expected.checkId });
}

/** Adds a simulated mint to the world and returns it. */
export function addMint(
  sim: Sim,
  over: Partial<SimMint> & { program: SimMint["program"]; symbol: string },
): SimMint {
  const bytes = new Uint8Array(32);
  for (let i = 0; i < over.symbol.length; i++)
    bytes[i % 32] = (bytes[i % 32] as number) ^ over.symbol.charCodeAt(i);
  bytes[31] = 0xee;
  const mint: SimMint = {
    address: getAddressDecoder().decode(bytes),
    name: over.symbol,
    decimals: 6,
    freezeAuthority: null,
    closeAuthority: null,
    extensions: [] as MintExtension[],
    wellKnown: false,
    supply: 0n,
    ...over,
  };
  sim.gw.world.mints.set(mint.address, mint);
  return mint;
}
