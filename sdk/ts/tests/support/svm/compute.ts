// Compute use and transaction size of every SDK action, measured in LiteSVM against the limit the
// SDK sets (spec 5.8, 7.2 "Compute limit"). A row is one landed (or failed) transaction.

import type { Address, Signature } from "@solana/kit";
import {
  type ActionOptions,
  Board,
  type ProgressReport,
  TransactionFailedError,
} from "../../../src/index.ts";
import { type AssetKind, makeAsset, type TestAsset } from "./assets.ts";
import { board as makeBoard, solution as makeSolution, type Side } from "./boards.ts";
import { createWorld, NOW, type World } from "./world.ts";

export interface Row {
  readonly kind: AssetKind;
  readonly side: Side;
  readonly label: string;
  readonly limit: number;
  /** Compute units the transaction consumed; null when it failed. */
  readonly used: number | null;
  readonly size: number;
  readonly note: string;
}

export const TX_LIMIT = 1_232;

export class Recorder {
  readonly rows: Row[] = [];
  readonly problems: string[] = [];
  readonly ratios: string[] = [];
  private readonly world: World;
  private readonly kind: AssetKind;
  private readonly side: Side;
  constructor(world: World, kind: AssetKind, side: Side) {
    this.world = world;
    this.kind = kind;
    this.side = side;
  }

  /** Runs an action with a progress collector and records one row per transaction it signed. */
  async run<T>(what: string, action: (options: ActionOptions) => Promise<T>): Promise<T | null> {
    const reports: ProgressReport[] = [];
    let result: T | null = null;
    let failure: unknown = null;
    try {
      result = await action({ onProgress: (r) => reports.push(r) });
    } catch (error) {
      failure = error;
    }
    const used = new Map<Signature, number>();
    for (const r of reports) {
      if (
        (r.type === "confirmed" || r.type === "finalized") &&
        r.computeUnitsConsumed !== undefined
      ) {
        used.set(r.signature, Number(r.computeUnitsConsumed));
      }
    }
    let any = false;
    for (const r of reports) {
      if (r.type !== "signed") continue;
      any = true;
      const sent = this.world.sent.find((t) => t.signature === r.signature);
      const consumed = used.get(r.signature) ?? null;
      const row: Row = {
        kind: this.kind,
        side: this.side,
        label: r.label,
        limit: r.computeUnitLimit,
        used: consumed,
        size: sent?.size ?? 0,
        note: "",
      };
      this.rows.push(row);
      const where = `${this.kind} ${this.side * this.side}x${this.side * this.side} ${r.label}`;
      if (consumed === null) {
        this.problems.push(`${where}: failed or never confirmed with limit ${row.limit}`);
      } else {
        if (!(consumed < row.limit))
          this.problems.push(`${where}: used ${consumed}, limit ${row.limit}`);
        if (row.limit > 3 * consumed) {
          this.ratios.push(
            `${where}: limit ${row.limit} is more than three times the ${consumed} used`,
          );
        }
      }
      if (row.size > TX_LIMIT) this.problems.push(`${where}: ${row.size} bytes, above ${TX_LIMIT}`);
    }
    if (failure !== null) {
      const text =
        failure instanceof TransactionFailedError
          ? `${failure.message} ${failure.programError?.name ?? ""}`
          : String(failure);
      this.problems.push(
        `${this.kind} ${this.side * this.side}x${this.side * this.side} ${what}: ${text}`,
      );
    } else if (!any && what.startsWith("!")) {
      this.problems.push(`${what}: no transaction`);
    }
    return failure === null ? result : null;
  }
}

/** Ids and solvers vary per bounty so that each bump (bounty, vault, submission, token account) varies. */
export async function runMatrix(
  kind: AssetKind,
  side: Side,
  count: number,
  options: { winners?: number } = {},
): Promise<{ rows: Row[]; problems: string[]; ratios: string[] }> {
  const world = await createWorld();
  const asset: TestAsset = await makeAsset(world, kind);
  const rec = new Recorder(world, kind, side);
  const creator = await world.actor(1_000_000_000_000n);
  if (!asset.isSol) await asset.fund(creator.address, 10_000_000_000_000n);
  const winners = options.winners ?? 3;
  const prize = asset.isSol ? 10_000_000n : 1_000_000n;
  const bounties: { bounty: Address; solvers: Awaited<ReturnType<World["actor"]>>[] }[] = [];
  const creatorClient = world.client(creator);
  const sdk = Array.from({ length: count }, () => null);
  void sdk;
  // Alternate who pays: the relayer (two signatures, the largest transaction) and the wallet itself (one).
  const clientFor = (i: number, who: Awaited<ReturnType<World["actor"]>>) =>
    world.client(who, { selfPay: i % 2 === 1 });
  const creators = creatorClient;
  void creators;
  for (let i = 0; i < count; i++) {
    const created = await rec.run("create", (o) =>
      clientFor(i, creator).sudokuBounty.createBounty(
        {
          board: makeBoard(side),
          prize: asset.prize(prize),
          winners,
          schedule: { commitFor: 600, revealFor: 7_200 },
        },
        o,
      ),
    );
    if (created === null) continue;
    const solvers = await Promise.all([world.actor(), world.actor(), world.actor()]);
    bounties.push({ bounty: created.bounty, solvers });
  }
  const clients = new Map<string, ReturnType<typeof clientFor>>();
  const cl = (i: number, who: { address: Address } & Awaited<ReturnType<World["actor"]>>) => {
    const key = `${i}/${who.address}`;
    let c = clients.get(key);
    if (!c) {
      c = clientFor(i, who);
      clients.set(key, c);
    }
    return c.sudokuBounty;
  };
  for (const [i, b] of bounties.entries()) {
    for (const s of b.solvers) {
      await rec.run("commit", (o) =>
        cl(i, s).commit({ bounty: b.bounty, solution: makeSolution(side) }, o),
      );
    }
  }
  world.setUnix(NOW + 660n);
  for (const [i, b] of bounties.entries()) {
    const [s0, s1] = b.solvers;
    if (!s0 || !s1) continue;
    await rec.run("reveal+claim", (o) => cl(i, s0).reveal({ bounty: b.bounty }, o));
    await rec.run("reveal", (o) => cl(i, s1).reveal({ bounty: b.bounty, claim: false }, o));
    await rec.run("claim", (o) => cl(i, s1).claim({ bounty: b.bounty }, o));
  }
  world.setUnix(NOW + 600n + 60n + 7_200n);
  for (const [i, b] of bounties.entries()) {
    // Two of three prizes are paid; the creator refunds the third and closes.
    await rec.run("close", (o) =>
      clientFor(i, creator).sudokuBounty.closeBounty({ bounty: b.bounty }, o),
    );
    const s2 = b.solvers[2];
    if (s2) await rec.run("recover", (o) => cl(i, s2).recoverRent({ bounty: b.bounty }, o));
  }
  void Board;
  return { rows: rec.rows, problems: rec.problems, ratios: rec.ratios };
}

/** The table the report prints: per action and board size, the largest use, limit, ratio and size. */
export function table(rows: readonly Row[]): string {
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const key = `${r.kind}|${r.side * r.side}x${r.side * r.side}|${r.label}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const lines = ["asset  board  action            n   max used  max limit  max ratio  max bytes"];
  for (const [key, group] of [...groups].sort()) {
    const [kind, board, label] = key.split("|");
    const done = group.filter((r) => r.used !== null);
    const used = Math.max(0, ...done.map((r) => r.used as number));
    const limit = Math.max(...group.map((r) => r.limit));
    const ratio = Math.max(0, ...done.map((r) => r.limit / (r.used as number)));
    const size = Math.max(...group.map((r) => r.size));
    lines.push(
      `${String(kind).padEnd(6)} ${String(board).padEnd(6)} ${String(label).padEnd(16)} ${String(group.length).padStart(3)}  ${String(used).padStart(8)}  ${String(limit).padStart(9)}  ${ratio.toFixed(2).padStart(9)}  ${String(size).padStart(9)}`,
    );
  }
  return lines.join("\n");
}

/** A deterministic shuffle (mulberry32), so that a run is reproducible. */
export function shuffled<T>(items: readonly T[], seed: number): T[] {
  const out = [...items];
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

/**
 * A full winners list: 32 winners, 32 solvers who commit in order and reveal in the given order of
 * sequence numbers, with the claim in the same transaction or without it and claimed afterwards one
 * by one (every position of the list), then the close.
 */
export async function runFullList(
  kind: AssetKind,
  side: Side,
  order: "ascending" | "descending" | "random",
  withClaim: boolean,
): Promise<{ rows: Row[]; problems: string[]; ratios: string[] }> {
  const world = await createWorld();
  const asset = await makeAsset(world, kind);
  const rec = new Recorder(world, kind, side);
  const creator = await world.actor(1_000_000_000_000n);
  if (!asset.isSol) await asset.fund(creator.address, 1_000_000_000_000n);
  const solvers = await Promise.all(Array.from({ length: 32 }, () => world.actor()));
  const prize = asset.isSol ? 1_000_000n : 1_000n;
  const created = await rec.run("create", (o) =>
    world.client(creator).sudokuBounty.createBounty(
      {
        board: makeBoard(side),
        prize: asset.prize(prize),
        winners: 32,
        schedule: { commitFor: 600, revealFor: 7_200 },
      },
      o,
    ),
  );
  if (created === null) return { rows: rec.rows, problems: rec.problems, ratios: rec.ratios };
  for (const s of solvers) {
    await rec.run("commit", (o) =>
      world
        .client(s)
        .sudokuBounty.commit({ bounty: created.bounty, solution: makeSolution(side) }, o),
    );
  }
  world.setUnix(NOW + 660n);
  const seqs = solvers.map((_, i) => i);
  const sequence =
    order === "ascending"
      ? seqs
      : order === "descending"
        ? [...seqs].reverse()
        : shuffled(seqs, 12345);
  for (const i of sequence) {
    const s = solvers[i];
    if (!s) continue;
    await rec.run(withClaim ? "reveal+claim" : "reveal", (o) =>
      world.client(s).sudokuBounty.reveal({ bounty: created.bounty, claim: withClaim }, o),
    );
  }
  if (!withClaim) {
    // Every position of the list is claimed, in the order of the reveals.
    for (const i of sequence) {
      const s = solvers[i];
      if (!s) continue;
      await rec.run("claim", (o) =>
        world.client(s).sudokuBounty.claim({ bounty: created.bounty }, o),
      );
    }
  }
  await rec.run("close", (o) =>
    world.client(creator).sudokuBounty.closeBounty({ bounty: created.bounty }, o),
  );
  return { rows: rec.rows, problems: rec.problems, ratios: rec.ratios };
}
