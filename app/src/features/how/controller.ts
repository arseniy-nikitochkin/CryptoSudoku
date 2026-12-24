/**
 * The walkthrough's controller: a private simulated chain, created for the
 * page and disposed with it, with two demo keys (a creator and a solver), and
 * the run of steps on it. It never touches the app's own simulated world:
 * no persistence, no simulated creators or solvers, solutions kept in memory.
 *
 * An external store: React reads it through `useSyncExternalStore`. Each
 * step's operations are the ones that started while it ran, found by event
 * `seq` in the activity model, so nothing here mirrors chain data.
 */

import type { Address } from "@solana/kit";
import {
  type BoardCheckDetail,
  ChainError,
  type ChainGateway,
  type CreateBountyInput,
  createMemorySolutionStore,
  type ModeName,
  REVEAL_GAP,
  type Signer,
  type SimulationControls,
  type Unsubscribe,
} from "../../chain/index.ts";
import type { SimulatedGateway } from "../../chain/simulated/simulated-gateway.ts";
import {
  type BoxSide,
  checkSolution,
  generatePuzzle,
  type SolutionCheck,
} from "../../sudoku/index.ts";
import { failureText } from "../activity/narrator.ts";
import {
  type ActivityStore,
  type ClockStore,
  createActivityStore,
  createClockStore,
} from "../activity/store.ts";
import { type StepId, stepsFor } from "./steps.ts";

/** 0.1 SOL per winner. */
const PRIZE = 100_000_000n;
/** Keys are topped up below this. */
const MIN_FUNDS = 1_000_000_000n;
/** The speed the walkthrough runs the gap at. */
const GAP_SPEED = 16;
/** Pause between steps of "Run the rest", in ms. */
const BETWEEN_STEPS_MS = 1_200;
/** Accepted schemes at first: Groth16 with arkworks, and the STARK, to compare one transaction with 31. */
const DEFAULT_ACCEPTED: readonly number[] = [0, 5];

/** Where a step stands. */
export type StepStatus = "todo" | "running" | "waiting" | "done" | "failed";

/** One step of the current run. */
export interface StepRun {
  readonly id: StepId;
  readonly status: StepStatus;
  /** Operations that started after this event `seq` belong to the step. */
  readonly fromSeq: number | null;
  /** The last event `seq` of the step; null while it runs. */
  readonly toSeq: number | null;
  readonly error: string | null;
  /** A remark of the walkthrough's own, such as why it moved the clock. */
  readonly note: string | null;
}

/** The puzzle of the run. */
export interface RunPuzzle {
  readonly boxSide: BoxSide;
  readonly givens: Uint8Array;
  readonly solution: Uint8Array;
  /** What the solver submits: the solution, or a wrong one. */
  readonly submitted: Uint8Array;
}

/** The walkthrough's state. */
export interface WalkState {
  readonly status: "preparing" | "ready" | "failed";
  readonly error: string | null;
  readonly stores: { readonly activity: ActivityStore; readonly clock: ClockStore } | null;
  readonly mode: ModeName;
  /** Schemes the bounty accepts (proof mode). */
  readonly accepted: readonly number[];
  /** The scheme the solver proves with (proof mode). */
  readonly scheme: number;
  /** "What if": submit a wrong solution, skipping the app's own check. */
  readonly wrong: boolean;
  /** True once the run has submitted, so the choice can no longer change. */
  readonly wrongLocked: boolean;
  /** "What if": the next transaction is dropped, expires and is resent. */
  readonly dropArmed: boolean;
  /** The speed the user chose. */
  readonly speed: number;
  readonly busy: boolean;
  /** "Run the rest" is going. */
  readonly autoplay: boolean;
  readonly steps: readonly StepRun[];
  readonly selected: number;
  /** Counts runs, for keys. */
  readonly run: number;
  readonly puzzle: RunPuzzle | null;
  readonly bounty: {
    readonly address: Address;
    readonly commitDeadline: number;
    readonly revealDeadline: number;
  } | null;
  /** The witness check of a wrong proof, which fails before any transaction. */
  readonly localFailure: BoardCheckDetail | null;
  readonly signers: { readonly creator: Signer; readonly solver: Signer } | null;
  readonly balances: { readonly creator: bigint | null; readonly solver: bigint | null };
}

function freshSteps(mode: ModeName): StepRun[] {
  return stepsFor(mode).map((s) => ({
    id: s.id,
    status: "todo",
    fromSeq: null,
    toSeq: null,
    error: null,
    note: null,
  }));
}

/** A value repeated in a row: one empty cell takes the value of its neighbour in the row. */
export function wrongSolutionOf(
  boxSide: BoxSide,
  givens: Uint8Array,
  solution: Uint8Array,
): Uint8Array {
  const n = boxSide * boxSide;
  const out = solution.slice();
  for (let cell = 0; cell < n * n; cell++) {
    if (givens[cell] !== 0) continue;
    const row = Math.floor(cell / n);
    const neighbour = row * n + (((cell % n) + 1) % n);
    out[cell] = solution[neighbour] ?? 1;
    return out;
  }
  return out;
}

/** The board detail of a failed solution check, as the program's check reports it. */
export function boardDetailOf(boxSide: BoxSide, check: SolutionCheck): BoardCheckDetail | null {
  if (check.ok || check.error !== "InvalidSolution") return null;
  const base = {
    kind: "board" as const,
    boxSide,
    cell: null,
    firstCell: null,
    value: null,
    given: null,
    unit: null,
  };
  switch (check.reason) {
    case "repeat":
      return {
        ...base,
        reason: "repeat",
        cell: check.cell,
        firstCell: check.firstCell,
        value: check.value,
        unit: check.unit,
      };
    case "given-mismatch":
      return {
        ...base,
        reason: "given-mismatch",
        cell: check.cell,
        value: check.value,
        given: check.given,
      };
    case "empty":
      return { ...base, reason: "empty", cell: check.cell, value: 0 };
    case "out-of-range":
      return { ...base, reason: "out-of-range", cell: check.cell, value: check.value };
    case "length":
      return { ...base, reason: "length" };
  }
}

function errorText(error: unknown): string {
  if (error instanceof ChainError) return failureText(error.detail);
  return error instanceof Error ? error.message : "Something went wrong.";
}

/**
 * The index of the next step to run, or -1 when the run is over. A failed
 * submission (a wrong solution) still leaves a bounty to close; any other
 * failure ends the run.
 */
export function nextStepIndex(steps: readonly StepRun[]): number {
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    if (!s) break;
    if (s.status === "failed" && s.id !== "reveal" && s.id !== "prove") return -1;
    if (s.status !== "done" && s.status !== "failed") return i;
  }
  return -1;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The walkthrough's controller. */
export class Walkthrough {
  private state: WalkState = {
    status: "preparing",
    error: null,
    stores: null,
    mode: "commit-reveal",
    accepted: DEFAULT_ACCEPTED,
    scheme: DEFAULT_ACCEPTED[0] ?? 0,
    wrong: false,
    wrongLocked: false,
    dropArmed: false,
    speed: 1,
    busy: false,
    autoplay: false,
    steps: freshSteps("commit-reveal"),
    selected: 0,
    run: 1,
    puzzle: null,
    bounty: null,
    localFailure: null,
    signers: null,
    balances: { creator: null, solver: null },
  };
  private readonly listeners = new Set<() => void>();
  /** The private simulation; `unchecked`, which the "wrong solution" choice uses, exists only there. */
  private gateway: SimulatedGateway | null = null;
  private sim: SimulationControls | null = null;
  private disposed = false;
  private offEvents: Unsubscribe | null = null;
  private readonly waiters = new Set<() => void>();

  readonly getState = (): WalkState => this.state;

  readonly subscribe = (listener: () => void): Unsubscribe => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private set(patch: Partial<WalkState>): void {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    for (const listener of [...this.listeners]) listener();
  }

  private setStep(index: number, patch: Partial<StepRun>): void {
    const steps = this.state.steps.slice();
    const step = steps[index];
    if (!step) return;
    steps[index] = { ...step, ...patch };
    this.set({ steps });
  }

  /** Creates the private chain and the two keys. */
  async start(): Promise<void> {
    try {
      const { createSimulatedGateway } = await import("../../chain/simulated/simulated-gateway.ts");
      const gateway = await createSimulatedGateway({
        persist: false,
        bots: false,
        solutionStore: createMemorySolutionStore({ namespace: "how" }),
      });
      if (this.disposed) {
        gateway.dispose();
        return;
      }
      this.gateway = gateway;
      this.sim = gateway.simulation;
      const creator = await gateway.simulation.addDemoSigner("Creator");
      const solver = await gateway.simulation.addDemoSigner("Solver");
      const activity = createActivityStore(gateway);
      const clock = createClockStore(gateway);
      // "Drop next" is cleared by the simulation when it drops; follow it.
      this.offEvents = gateway.subscribe(() => {
        const armed = gateway.simulation.getFaults().dropNext;
        if (armed !== this.state.dropArmed) this.set({ dropArmed: armed });
      });
      this.set({ status: "ready", stores: { activity, clock }, signers: { creator, solver } });
      await this.refreshBalances();
    } catch (error) {
      this.set({ status: "failed", error: errorText(error) });
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const wake of [...this.waiters]) wake();
    this.offEvents?.();
    this.state.stores?.activity.dispose();
    this.state.stores?.clock.dispose();
    this.gateway?.dispose();
    this.listeners.clear();
  }

  // ---------------------------------------------------------------- choices

  /** Starts a new run in this mode. */
  setMode(mode: ModeName): void {
    if (this.state.busy || mode === this.state.mode) return;
    this.set({ mode });
    this.replay();
  }

  setAccepted(ids: readonly number[]): void {
    if (this.state.busy || this.stepDone("create")) return;
    const accepted = ids.length > 0 ? ids : this.state.accepted;
    const scheme = accepted.includes(this.state.scheme) ? this.state.scheme : (accepted[0] ?? 0);
    this.set({ accepted: ids, scheme });
  }

  setScheme(id: number): void {
    if (this.state.busy || this.stepDone("prove")) return;
    this.set({ scheme: id });
  }

  setWrong(on: boolean): void {
    if (this.state.busy || this.state.wrongLocked) return;
    this.set({ wrong: on });
  }

  setDrop(on: boolean): void {
    this.sim?.setFaults({ dropNext: on });
    this.set({ dropArmed: on });
  }

  setSpeed(speed: number): void {
    this.set({ speed });
    // During the gap the clock runs fast; the choice applies after it.
    if (!this.state.steps.some((s) => s.status === "waiting")) this.sim?.setSpeed(speed);
  }

  select(index: number): void {
    if (index >= 0 && index < this.state.steps.length) this.set({ selected: index });
  }

  /** A new run on the same chain, keeping the choices; the clock keeps going. */
  replay(options: { readonly mode?: ModeName; readonly scheme?: number } = {}): void {
    if (this.state.busy) return;
    const mode = options.mode ?? this.state.mode;
    let accepted = this.state.accepted;
    let scheme = this.state.scheme;
    if (options.scheme !== undefined) {
      scheme = options.scheme;
      if (!accepted.includes(scheme)) accepted = [...accepted, scheme].sort((a, b) => a - b);
    }
    this.set({
      mode,
      accepted,
      scheme,
      steps: freshSteps(mode),
      selected: 0,
      run: this.state.run + 1,
      puzzle: null,
      bounty: null,
      localFailure: null,
      wrongLocked: false,
      autoplay: false,
    });
  }

  // ---------------------------------------------------------------- running

  private stepDone(id: StepId): boolean {
    return this.state.steps.some((s) => s.id === id && s.status === "done");
  }

  /** The index of the next step to run, or -1 when the run is over. */
  nextIndex(): number {
    return nextStepIndex(this.state.steps);
  }

  private lastSeq(): number {
    const events = this.gateway?.recentEvents({ limit: 1 }) ?? [];
    return events[events.length - 1]?.seq ?? 0;
  }

  /** Runs the next step. */
  async runNext(): Promise<boolean> {
    const index = this.nextIndex();
    if (index < 0 || this.state.busy || this.state.status !== "ready") return false;
    const step = this.state.steps[index];
    if (!step) return false;
    this.set({ busy: true, selected: index });
    this.setStep(index, { status: "running", fromSeq: this.lastSeq(), toSeq: null, error: null });
    let ok = true;
    try {
      await this.perform(step.id, index);
      this.setStep(index, { status: "done", toSeq: this.lastSeq() });
    } catch (error) {
      ok = false;
      this.setStep(index, { status: "failed", toSeq: this.lastSeq(), error: errorText(error) });
    }
    this.set({ busy: false });
    await this.refreshBalances();
    return ok;
  }

  /** Runs every remaining step, with a pause between them. */
  async runRest(): Promise<void> {
    if (this.state.busy || this.state.autoplay) return;
    this.set({ autoplay: true });
    while (!this.disposed && this.state.autoplay && this.nextIndex() >= 0) {
      const ok = await this.runNext();
      if (!ok || this.nextIndex() < 0) break;
      await sleep(BETWEEN_STEPS_MS);
    }
    this.set({ autoplay: false });
  }

  stopAutoplay(): void {
    this.set({ autoplay: false });
  }

  private async perform(id: StepId, index: number): Promise<void> {
    const gateway = this.gateway;
    const signers = this.state.signers;
    if (!gateway || !signers) throw new Error("The walkthrough's chain is not ready.");
    switch (id) {
      case "create":
        return this.create(gateway, signers.creator);
      case "commit":
        return this.commit(gateway, signers.solver);
      case "reveal":
        return this.reveal(gateway, signers.solver, index);
      case "prove":
        return this.prove(gateway, signers.solver);
      case "close":
        return this.close(gateway, signers, index);
    }
  }

  private async create(gateway: ChainGateway, creator: Signer): Promise<void> {
    await this.topUp(gateway, creator.address);
    const puzzle = generatePuzzle({ boxSide: 2, difficulty: "easy" });
    const solution = puzzle.solution;
    const submitted = this.state.wrong
      ? wrongSolutionOf(puzzle.boxSide, puzzle.givens, solution)
      : solution;
    this.set({
      puzzle: { boxSide: puzzle.boxSide, givens: puzzle.givens, solution, submitted },
      localFailure: null,
    });
    const proof = this.state.mode === "proof";
    const input: CreateBountyInput = {
      boxSide: puzzle.boxSide,
      givens: puzzle.givens,
      prize: { asset: "SOL", perWinner: PRIZE },
      winners: 1,
      schedule: proof ? { expiresIn: 600 } : { commitFor: 120, revealFor: 3_600 },
      mode: this.state.mode,
      ...(proof ? { schemes: this.state.accepted } : {}),
    };
    const result = await gateway.createBounty(input, { signer: creator });
    this.set({
      bounty: {
        address: result.bounty,
        commitDeadline: result.commitDeadline,
        revealDeadline: result.revealDeadline,
      },
    });
  }

  /** The solution as submitted now; fixes the "wrong" choice for the run. */
  private submission(): Uint8Array {
    const puzzle = this.state.puzzle;
    if (!puzzle) throw new Error("No puzzle yet.");
    const submitted = this.state.wrong
      ? wrongSolutionOf(puzzle.boxSide, puzzle.givens, puzzle.solution)
      : puzzle.solution;
    this.set({ puzzle: { ...puzzle, submitted }, wrongLocked: true });
    return submitted;
  }

  private async commit(gateway: SimulatedGateway, solver: Signer): Promise<void> {
    const bounty = this.requireBounty();
    const solution = this.submission();
    // A wrong solution skips the app's own early check (7.2), so the program's check decides.
    await gateway.commit(
      { bounty: bounty.address, solution },
      {
        signer: solver,
        unchecked: this.state.wrong,
      },
    );
  }

  private async reveal(gateway: SimulatedGateway, solver: Signer, index: number): Promise<void> {
    const bounty = this.requireBounty();
    const sim = this.requireSim();
    const opens = bounty.commitDeadline + REVEAL_GAP;
    this.setStep(index, {
      status: "waiting",
      note: `The clock moves to the commit deadline, then runs at ${GAP_SPEED}× through the gap until the finalized clock passes the opening time.`,
    });
    await sim.jumpTo(bounty.address, "commit-deadline");
    sim.setSpeed(GAP_SPEED);
    try {
      await this.waitForClock((c) => c.unixTimestamp >= opens && c.finalizedUnixTimestamp >= opens);
    } finally {
      sim.setSpeed(this.state.speed);
    }
    this.setStep(index, { status: "running" });
    await gateway.reveal(
      { bounty: bounty.address },
      { signer: solver, unchecked: this.state.wrong },
    );
  }

  private async prove(gateway: ChainGateway, solver: Signer): Promise<void> {
    const bounty = this.requireBounty();
    const puzzle = this.state.puzzle;
    if (!puzzle) throw new Error("No puzzle yet.");
    const solution = this.submission();
    if (this.state.wrong) {
      // The stub's witness step will refuse it; draw why.
      this.set({
        localFailure: boardDetailOf(
          puzzle.boxSide,
          checkSolution(puzzle.boxSide, puzzle.givens, solution),
        ),
      });
    }
    await gateway.proveAndSubmit(
      { bounty: bounty.address, solution, scheme: this.state.scheme },
      { signer: solver },
    );
  }

  private async close(
    gateway: ChainGateway,
    signers: { readonly creator: Signer; readonly solver: Signer },
    index: number,
  ): Promise<void> {
    const bounty = this.requireBounty();
    const sim = this.requireSim();
    const status = await gateway.getBountyStatus(bounty.address);
    if (status !== null && !status.winnersFinal) {
      const proof = this.state.mode === "proof";
      this.setStep(index, {
        note: proof
          ? "Nobody won, so the creator waits for the expiry: the walkthrough moves the clock past it."
          : "Nobody won, so the creator waits for the reveal deadline: the walkthrough moves the clock past it.",
      });
      await sim.jumpTo(bounty.address, proof ? "expiry" : "reveal-deadline");
    }
    await gateway.closeBounty({ bounty: bounty.address }, { signer: signers.creator });
    // The solver's account left behind: a winner record (proof mode), or a submission never paid.
    const solver = await gateway.getSolverStatus(bounty.address, signers.solver.address);
    if (solver && (solver.submission !== null || solver.winnerRecord !== null)) {
      await gateway.closeSubmission({ bounty: bounty.address }, { signer: signers.solver });
    }
  }

  // ---------------------------------------------------------------- helpers

  private requireBounty() {
    const bounty = this.state.bounty;
    if (!bounty) throw new Error("No bounty yet.");
    return bounty;
  }

  private requireSim(): SimulationControls {
    if (!this.sim) throw new Error("No simulation.");
    return this.sim;
  }

  private async topUp(gateway: ChainGateway, owner: Address): Promise<void> {
    const balances = await gateway.getBalances(owner);
    if (balances.lamports < MIN_FUNDS) await this.requireSim().airdrop(owner);
  }

  private async refreshBalances(): Promise<void> {
    const gateway = this.gateway;
    const signers = this.state.signers;
    if (!gateway || !signers) return;
    const [creator, solver] = await Promise.all([
      gateway.getBalances(signers.creator.address),
      gateway.getBalances(signers.solver.address),
    ]);
    this.set({ balances: { creator: creator.lamports, solver: solver.lamports } });
  }

  private waitForClock(
    done: (clock: {
      readonly unixTimestamp: number;
      readonly finalizedUnixTimestamp: number;
    }) => boolean,
  ): Promise<void> {
    const gateway = this.gateway;
    if (!gateway) return Promise.reject(new Error("No chain."));
    return new Promise((resolve, reject) => {
      let off: Unsubscribe | null = null;
      const finish = (error: Error | null) => {
        off?.();
        this.waiters.delete(wake);
        if (error) reject(error);
        else resolve();
      };
      const wake = () => finish(new Error("The walkthrough was closed."));
      this.waiters.add(wake);
      off = gateway.subscribeClock((clock) => {
        if (done(clock)) finish(null);
      });
      gateway.getClock().then(
        (clock) => {
          if (done(clock)) finish(null);
        },
        () => {},
      );
    });
  }
}
