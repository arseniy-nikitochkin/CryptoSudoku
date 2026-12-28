/**
 * Simulated creators and solvers who act now and then, so the lists feel
 * alive (spec 8, simulation). They use the same actions, transactions and
 * events as the user; their operations carry the actor roles
 * "simulated-creator" and "simulated-solver", so a view can show or hide
 * them. They act on the user's bounties too.
 */

import type { Address } from "@solana/kit";
import type { BoxSide } from "../../sudoku/board.ts";
import { type Difficulty, generatePuzzle } from "../../sudoku/generator.ts";
import { solve } from "../../sudoku/solver.ts";
import { fromHex } from "../commitment.ts";
import type { CreateBountyInput } from "../gateway.ts";
import { REVEAL_GAP } from "../program.ts";
import { schemesInMask } from "../schemes.ts";
import { canStillWin, isWinner, winnersFinal } from "../status.ts";
import type { SimClock } from "./clock.ts";
import type { SimBounty, SimIdentity, WorldState } from "./world.ts";

/** A simulated actor. */
export interface BotActor {
  readonly address: Address;
  readonly label: string;
  readonly role: "simulated-creator" | "simulated-solver";
}

/** What the bots need from the simulated gateway. */
export interface BotHost {
  readonly world: WorldState;
  readonly clock: SimClock;
  commitAs(actor: BotActor, bounty: Address, solution: Uint8Array): Promise<unknown>;
  revealAs(actor: BotActor, bounty: Address, solution: Uint8Array): Promise<unknown>;
  claimAs(actor: BotActor, bounty: Address, solver: Address): Promise<unknown>;
  closeBountyAs(actor: BotActor, bounty: Address): Promise<unknown>;
  closeSubmissionAs(actor: BotActor, bounty: Address): Promise<unknown>;
  createBountyAs(actor: BotActor, input: CreateBountyInput): Promise<unknown>;
  proveAs(actor: BotActor, bounty: Address, solution: Uint8Array, scheme: number): Promise<unknown>;
}

interface Candidate {
  readonly weight: number;
  readonly run: () => Promise<unknown>;
}

/** Seconds of chain time a bot keeps clear of a deadline, so its transaction lands in time. */
const DEADLINE_MARGIN = 20;
/** Live bounties above which bots stop creating new ones. */
const MAX_LIVE_BOUNTIES = 8;

function pickWeighted(candidates: readonly Candidate[]): Candidate | null {
  const total = candidates.reduce((sum, c) => sum + c.weight, 0);
  let r = Math.random() * total;
  for (const c of candidates) {
    r -= c.weight;
    if (r <= 0) return c;
  }
  return candidates[candidates.length - 1] ?? null;
}

function botActor(identity: SimIdentity): BotActor {
  return {
    address: identity.address,
    label: identity.label,
    role: identity.kind === "simulated-creator" ? "simulated-creator" : "simulated-solver",
  };
}

/** Runs the bots on a timer until stopped. */
export class SimBots {
  private readonly host: BotHost;
  private running = false;
  private busy = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly solutions = new Map<string, Uint8Array | null>();

  constructor(host: BotHost) {
    this.host = host;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.schedule(4_000);
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private schedule(ms: number): void {
    if (!this.running) return;
    const speed = this.host.clock.getSpeed();
    this.timer = setTimeout(() => void this.tick(), ms / speed);
  }

  private async tick(): Promise<void> {
    if (!this.running) return;
    if (!this.busy && !this.host.clock.isPaused()) {
      const choice = pickWeighted(this.candidates());
      if (choice) {
        this.busy = true;
        try {
          await choice.run();
        } catch {
          // A bot's failed action is visible in the event stream; nothing to do here.
        } finally {
          this.busy = false;
        }
      }
    }
    this.schedule(7_000 + Math.random() * 13_000);
  }

  private solutionFor(b: SimBounty): Uint8Array | null {
    const key = `${b.address}/${b.createdSlot}`;
    if (this.solutions.has(key)) return this.solutions.get(key) ?? null;
    const result = solve(b.boxSide, b.cells, { timeLimitMs: 300 });
    const solution = result.status === "solved" ? result.solution : null;
    this.solutions.set(key, solution);
    return solution;
  }

  /** Every action a bot could take now, weighted. */
  private candidates(): Candidate[] {
    const { world, clock } = this.host;
    const now = clock.unixTimestamp;
    const finalized = clock.snapshot().finalizedUnixTimestamp;
    const solvers = world.identities.filter((i) => i.kind === "simulated-solver").map(botActor);
    const creators = world.identities.filter((i) => i.kind === "simulated-creator").map(botActor);
    const out: Candidate[] = [];

    for (const sub of world.submissions.values()) {
      const solver = solvers.find((s) => s.address === sub.solver);
      if (!solver) continue;
      const b = world.bounties.get(sub.bounty);
      const live = b !== undefined && b.createdSlot === sub.bountyCreatedSlot;
      if (!live || !b) {
        out.push({ weight: 2, run: () => this.host.closeSubmissionAs(solver, sub.bounty) });
        continue;
      }
      const opens = b.commitDeadline + REVEAL_GAP;
      if (sub.state === 1) {
        const stored = world.botSolutions.get(`${b.address}/${solver.address}`);
        const revealOpen =
          finalized >= opens && now < b.revealDeadline - DEADLINE_MARGIN && !b.refunded;
        if (revealOpen && stored && canStillWin(b, sub.seq)) {
          out.push({
            weight: 6,
            run: () => this.host.revealAs(solver, b.address, fromHex(stored)),
          });
        } else if (now >= b.revealDeadline || (now >= opens && !canStillWin(b, sub.seq))) {
          out.push({ weight: 2, run: () => this.host.closeSubmissionAs(solver, b.address) });
        }
      } else if (isWinner(b, sub.seq)) {
        if (sub.seq < b.maxWinners || now >= b.revealDeadline) {
          out.push({ weight: 5, run: () => this.host.claimAs(solver, b.address, solver.address) });
        }
      } else if (winnersFinal(b, now) || !canStillWin(b, sub.seq)) {
        out.push({ weight: 2, run: () => this.host.closeSubmissionAs(solver, b.address) });
      }
    }

    for (const b of world.bounties.values()) {
      if (
        b.mode === 0 &&
        now < b.commitDeadline - DEADLINE_MARGIN &&
        b.commitCount < b.maxWinners + 2
      ) {
        const free = solvers.filter(
          (s) =>
            s.address !== b.creator &&
            ![...world.submissions.values()].some(
              (x) => x.bounty === b.address && x.solver === s.address,
            ),
        );
        const solver = free[Math.floor(Math.random() * free.length)];
        if (solver) {
          out.push({
            weight: 3,
            run: async () => {
              const solution = this.solutionFor(b);
              if (solution) await this.host.commitAs(solver, b.address, solution);
            },
          });
        }
      }
      if (
        b.mode === 1 &&
        now < b.revealDeadline - DEADLINE_MARGIN &&
        !b.refunded &&
        b.winnersLen < b.maxWinners
      ) {
        const inline = schemesInMask(b.schemes).find(
          (s) => s.delivery === "inline" && s.boxSides.includes(b.boxSide),
        );
        const won = new Set(
          [...world.winnerRecords.values()]
            .filter((r) => r.bounty === b.address && r.bountyCreatedSlot === b.createdSlot)
            .map((r) => r.solver),
        );
        const solver = solvers.find((s) => !won.has(s.address) && s.address !== b.creator);
        if (inline && solver && Math.random() < 0.5) {
          out.push({
            weight: 1,
            run: async () => {
              const solution = this.solutionFor(b);
              if (solution) await this.host.proveAs(solver, b.address, solution, inline.id);
            },
          });
        }
      }
      const creator = creators.find((c) => c.address === b.creator);
      if (creator && (b.mode === 0 || b.mode === 1) && winnersFinal(b, now)) {
        if (!b.refunded || b.claimed === b.winnersLen) {
          out.push({ weight: 3, run: () => this.host.closeBountyAs(creator, b.address) });
        } else if (now >= b.revealDeadline) {
          // Pay a winner who has not claimed, so the bounty can close (5.3 `claim_*` by anyone).
          const unpaid = [...world.submissions.values()].find(
            (s) => s.bounty === b.address && s.state === 2 && isWinner(b, s.seq),
          );
          if (unpaid)
            out.push({
              weight: 2,
              run: () => this.host.claimAs(creator, b.address, unpaid.solver),
            });
        }
      }
    }

    if (world.bounties.size < MAX_LIVE_BOUNTIES && creators.length > 0) {
      const creator = creators[Math.floor(Math.random() * creators.length)];
      if (creator)
        out.push({ weight: 1, run: () => this.host.createBountyAs(creator, randomBountyInput()) });
    }
    return out;
  }
}

function randomBountyInput(): CreateBountyInput {
  const boxSide: BoxSide = Math.random() < 0.35 ? 2 : 3;
  const difficulties: readonly Difficulty[] = ["easy", "medium", "hard"];
  const difficulty = difficulties[Math.floor(Math.random() * 3)] ?? "medium";
  const puzzle = generatePuzzle({ boxSide, difficulty });
  const winners = 1 + Math.floor(Math.random() * 4);
  const perWinner = BigInt(1 + Math.floor(Math.random() * 20)) * 10_000_000n;
  const commitFor = (10 + Math.floor(Math.random() * 50)) * 60;
  return {
    boxSide,
    givens: puzzle.givens,
    prize: { asset: "SOL", perWinner },
    winners,
    schedule: { commitFor, revealFor: 3_600 + Math.floor(Math.random() * 4) * 1_800 },
  };
}
