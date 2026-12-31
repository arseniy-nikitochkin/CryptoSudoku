// Both ends of a prover's browser worker (`provers/shared/worker.ts`) and the choice between a worker
// and the calling thread (`provers/shared/prover.ts`), with a fake `Worker`: one statement in, one
// answer out; an answer, an error answer, a crashed worker, an abort that ends the worker, two proofs
// at once, reuse of the idle worker (spec 7.5 "Provers").

import { getAddressEncoder } from "@solana/kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { arkworksGroth16 } from "../../provers/arkworks/index.ts";
import { gnarkGroth16 } from "../../provers/gnark/index.ts";
import { solutionProver } from "../../provers/shared/prover.ts";
import { inWorker, type Statement, serve } from "../../provers/shared/worker.ts";
import { AbortedError } from "../../src/index.ts";
import { givens, solution } from "../support/svm/boards.ts";

// ------------------------------------------------------------------ a fake Worker

type Listener = (event: never) => void;

class FakeWorker {
  readonly posted: Statement[] = [];
  terminated = 0;
  private readonly listeners = new Map<string, Set<Listener>>();
  /** Answers as soon as a statement is posted, when set. */
  autoAnswer: ((statement: Statement) => unknown) | null = null;

  addEventListener(type: string, listener: Listener, options?: { signal?: AbortSignal }) {
    const set = this.listeners.get(type) ?? new Set<Listener>();
    set.add(listener);
    this.listeners.set(type, set);
    options?.signal?.addEventListener("abort", () => set.delete(listener), { once: true });
  }

  postMessage(statement: Statement) {
    this.posted.push(statement);
    if (this.autoAnswer !== null) {
      const answer = this.autoAnswer(statement);
      queueMicrotask(() => this.answer(answer));
    }
  }

  terminate() {
    this.terminated++;
  }

  answer(data: unknown) {
    for (const listener of [...(this.listeners.get("message") ?? [])]) {
      listener({ data } as never);
    }
  }

  /** An error event: a worker that crashed has a `message`, one whose script did not load has none. */
  crash(event: { message?: string } = {}) {
    for (const listener of [...(this.listeners.get("error") ?? [])]) listener(event as never);
  }

  count(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

const proofOf = (byte: number) => Uint8Array.from({ length: 192 }, () => byte);

function statement(): Statement {
  return {
    boxSide: 2,
    givens: givens(2),
    solution: solution(2),
    wallet: Uint8Array.from({ length: 32 }, (_, i) => i + 1),
  };
}

function pool() {
  const opened: FakeWorker[] = [];
  const open = () => {
    const worker = new FakeWorker();
    opened.push(worker);
    return worker as unknown as Worker;
  };
  return { opened, open };
}

// ---------------------------------------------------------------- the worker's end

describe("serve (the worker's end)", () => {
  type Handler = (event: { data: Statement }) => Promise<void>;
  let handlers: Handler[];
  let posted: unknown[];

  beforeEach(() => {
    handlers = [];
    posted = [];
    vi.stubGlobal("addEventListener", (type: string, handler: Handler) => {
      if (type === "message") handlers.push(handler);
    });
    vi.stubGlobal("postMessage", (message: unknown) => posted.push(message));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("listens for messages once, proves the statement it is sent and posts the proof", async () => {
    const seen: Statement[] = [];
    serve(async (s) => {
      seen.push(s);
      return proofOf(7) as Uint8Array<ArrayBuffer>;
    });
    expect(handlers).toHaveLength(1);
    const sent = statement();
    await handlers[0]?.({ data: sent });
    expect(seen).toEqual([sent]);
    expect(seen[0]).toBe(sent);
    expect(posted).toEqual([{ proof: proofOf(7) }]);
  });

  it("posts the message of an error that proving threw, and nothing else", async () => {
    serve(async () => {
      throw new Error("the key did not load");
    });
    await handlers[0]?.({ data: statement() });
    expect(posted).toEqual([{ error: "the key did not load" }]);
  });

  it("posts the text of something that is not an Error", async () => {
    serve(async () => {
      throw "plain";
    });
    await handlers[0]?.({ data: statement() });
    expect(posted).toEqual([{ error: "plain" }]);
  });

  it("serves the next statement after a failed one, one answer for each", async () => {
    let calls = 0;
    serve(async () => {
      if (calls++ === 0) throw new Error("first fails");
      return proofOf(9) as Uint8Array<ArrayBuffer>;
    });
    await handlers[0]?.({ data: statement() });
    await handlers[0]?.({ data: statement() });
    expect(posted).toEqual([{ error: "first fails" }, { proof: proofOf(9) }]);
  });
});

// ------------------------------------------------------------------- the page's end

describe("inWorker (the page's end)", () => {
  it("opens a worker on the first proof, posts the statement as given and resolves with the proof", async () => {
    const { opened, open } = pool();
    const prove = inWorker(open);
    expect(opened).toHaveLength(0);
    const sent = statement();
    const pending = prove(sent);
    expect(opened).toHaveLength(1);
    expect(opened[0]?.posted).toEqual([sent]);
    expect(opened[0]?.posted[0]).toBe(sent);
    opened[0]?.answer({ proof: proofOf(1) });
    expect(Array.from(await pending)).toEqual(Array.from(proofOf(1)));
    expect(opened[0]?.terminated).toBe(0);
  });

  it("an error answer rejects with its message and ends that worker", async () => {
    const { opened, open } = pool();
    const prove = inWorker(open);
    const pending = prove(statement());
    opened[0]?.answer({ error: "the circuit is not satisfied" });
    await expect(pending).rejects.toThrow("the circuit is not satisfied");
    expect(opened[0]?.terminated).toBe(1);
    // The next proof gets a fresh worker: the failed one is not reused.
    const next = prove(statement());
    expect(opened).toHaveLength(2);
    opened[1]?.answer({ proof: proofOf(2) });
    await next;
  });

  it("a worker that crashes, or whose script did not load, rejects the proof and is ended", async () => {
    const { opened, open } = pool();
    const prove = inWorker(open);
    const pending = prove(statement());
    opened[0]?.crash();
    await expect(pending).rejects.toThrow("The prover's worker failed.");
    expect(opened[0]?.terminated).toBe(1);
    const next = prove(statement());
    expect(opened).toHaveLength(2);
    opened[1]?.crash();
    await expect(next).rejects.toThrow("The prover's worker failed.");
  });

  it("a worker whose script did not load says so: its error event has no message", async () => {
    const { opened, open } = pool();
    const pending = inWorker(open)(statement());
    opened[0]?.crash();
    await expect(pending).rejects.toThrow(
      new Error("The prover's worker failed. Its script could not be loaded."),
    );
    expect(opened[0]?.terminated).toBe(1);
  });

  it("a worker that crashed with a message keeps the plain message, without the script note", async () => {
    const { opened, open } = pool();
    const pending = inWorker(open)(statement());
    opened[0]?.crash({ message: "Uncaught RangeError: out of memory" });
    const error = await pending.then(
      () => null,
      (e: unknown) => e as Error,
    );
    expect(error?.message).toBe("The prover's worker failed.");
    expect(opened[0]?.terminated).toBe(1);
  });

  it("an abort rejects with AbortedError at once, ends the worker, and a later answer from it changes nothing", async () => {
    const { opened, open } = pool();
    const prove = inWorker(open);
    const controller = new AbortController();
    const pending = prove(statement(), controller.signal);
    controller.abort();
    await expect(pending).rejects.toBeInstanceOf(AbortedError);
    expect(opened[0]?.terminated).toBe(1);
    opened[0]?.answer({ proof: proofOf(3) });
    // Not reused: the next proof opens a new worker.
    const next = prove(statement());
    expect(opened).toHaveLength(2);
    expect(opened[1]?.posted).toHaveLength(1);
    opened[1]?.answer({ proof: proofOf(4) });
    expect(Array.from(await next)).toEqual(Array.from(proofOf(4)));
  });

  it("an abort after the proof was made does nothing to the idle worker", async () => {
    const { opened, open } = pool();
    const prove = inWorker(open);
    const controller = new AbortController();
    const pending = prove(statement(), controller.signal);
    opened[0]?.answer({ proof: proofOf(5) });
    await pending;
    controller.abort();
    expect(opened[0]?.terminated).toBe(0);
    const next = prove(statement());
    expect(opened).toHaveLength(1);
    opened[0]?.answer({ proof: proofOf(6) });
    await next;
  });

  it("a free worker is reused, with what it has loaded: one worker for proofs one after another", async () => {
    const { opened, open } = pool();
    const prove = inWorker(open);
    for (const byte of [1, 2, 3]) {
      const pending = prove(statement());
      opened[0]?.answer({ proof: proofOf(byte) });
      expect(Array.from(await pending)).toEqual(Array.from(proofOf(byte)));
    }
    expect(opened).toHaveLength(1);
    expect(opened[0]?.posted).toHaveLength(3);
    expect(opened[0]?.terminated).toBe(0);
  });

  it("proofs at the same time get a worker each; of the two that end, one is kept and one is ended", async () => {
    const { opened, open } = pool();
    const prove = inWorker(open);
    const first = prove(statement());
    const second = prove(statement());
    expect(opened).toHaveLength(2);
    expect(opened[0]?.posted).toHaveLength(1);
    expect(opened[1]?.posted).toHaveLength(1);
    // Answers cross: each proof gets the answer of its own worker.
    opened[1]?.answer({ proof: proofOf(22) });
    opened[0]?.answer({ proof: proofOf(11) });
    expect(Array.from(await first)).toEqual(Array.from(proofOf(11)));
    expect(Array.from(await second)).toEqual(Array.from(proofOf(22)));
    // The worker that ended first is kept idle, the later one is ended.
    expect(opened.map((w) => w.terminated).sort()).toEqual([0, 1]);
    const kept = opened.find((w) => w.terminated === 0) as FakeWorker;
    const third = prove(statement());
    expect(opened).toHaveLength(2);
    expect(kept.posted).toHaveLength(2);
    kept.answer({ proof: proofOf(33) });
    await third;
  });

  it("an abort of one proof does not disturb another at the same time", async () => {
    const { opened, open } = pool();
    const prove = inWorker(open);
    const controller = new AbortController();
    const aborted = prove(statement(), controller.signal);
    const other = prove(statement());
    controller.abort();
    await expect(aborted).rejects.toBeInstanceOf(AbortedError);
    expect(opened[0]?.terminated).toBe(1);
    expect(opened[1]?.terminated).toBe(0);
    opened[1]?.answer({ proof: proofOf(8) });
    expect(Array.from(await other)).toEqual(Array.from(proofOf(8)));
  });

  it("takes its listeners off the worker when a proof ends, however it ends", async () => {
    const { opened, open } = pool();
    const prove = inWorker(open);
    const ok = prove(statement());
    opened[0]?.answer({ proof: proofOf(1) });
    await ok;
    expect(opened[0]?.count("message")).toBe(0);
    expect(opened[0]?.count("error")).toBe(0);
    const failed = prove(statement());
    opened[0]?.answer({ error: "no" });
    await expect(failed).rejects.toThrow();
    expect(opened[0]?.count("message")).toBe(0);
    expect(opened[0]?.count("error")).toBe(0);
  });
});

// ---------------------------------------------- worker or thread, and the interface

describe("a prover chooses between a worker and the calling thread", () => {
  afterEach(() => vi.unstubAllGlobals());

  const wallet = "11111111111111111111111111111112" as never;
  const input = () => ({
    boxSide: 2 as const,
    givens: givens(2),
    solution: solution(2),
    wallet,
  });

  function harness(options: { worker?: boolean }) {
    const loads: Statement[] = [];
    const { opened, open } = pool();
    const load = vi.fn(async () => async (s: Statement) => {
      loads.push(s);
      return proofOf(1) as Uint8Array<ArrayBuffer>;
    });
    const openSpy = vi.fn(open);
    const prover = solutionProver(5, load, openSpy, options);
    return { prover, load, open: openSpy, opened, loads };
  }

  it("nothing is loaded and no worker is opened before the first proof, not by creating the prover or asking supports", () => {
    const h = harness({});
    h.prover.supports(2);
    expect(h.load).not.toHaveBeenCalled();
    expect(h.open).not.toHaveBeenCalled();
  });

  it("by default it proves in the calling thread where there is no Worker, as in Node", async () => {
    vi.stubGlobal("Worker", undefined);
    const h = harness({});
    const proof = await h.prover.prove(input());
    expect(h.load).toHaveBeenCalledTimes(1);
    expect(h.open).not.toHaveBeenCalled();
    expect(Array.from(proof)).toEqual(Array.from(proofOf(1)));
  });

  it("by default it uses a worker where there is one, as in a browser", async () => {
    vi.stubGlobal("Worker", class {});
    const h = harness({});
    const pending = h.prover.prove(input());
    expect(h.open).toHaveBeenCalledTimes(1);
    expect(h.load).not.toHaveBeenCalled();
    h.opened[0]?.answer({ proof: proofOf(4) });
    expect(Array.from(await pending)).toEqual(Array.from(proofOf(4)));
  });

  it("worker: true uses a worker even where none is advertised; worker: false uses the thread even where there is one", async () => {
    vi.stubGlobal("Worker", undefined);
    const forced = harness({ worker: true });
    const pending = forced.prover.prove(input());
    expect(forced.open).toHaveBeenCalledTimes(1);
    expect(forced.load).not.toHaveBeenCalled();
    forced.opened[0]?.answer({ proof: proofOf(2) });
    await pending;
    vi.stubGlobal("Worker", class {});
    const thread = harness({ worker: false });
    await thread.prover.prove(input());
    expect(thread.load).toHaveBeenCalledTimes(1);
    expect(thread.open).not.toHaveBeenCalled();
  });

  it("gives the statement with the wallet as its 32 bytes, and the scheme and the board sizes it supports", async () => {
    vi.stubGlobal("Worker", undefined);
    const h = harness({});
    expect(h.prover.scheme).toBe(5);
    expect([2, 3, 4].map((side) => h.prover.supports(side as 2))).toEqual([true, true, true]);
    for (const side of [0, 1, 5, 9, 16]) expect(h.prover.supports(side as never)).toBe(false);
    await h.prover.prove(input());
    const [seen] = h.loads;
    expect(seen?.boxSide).toBe(2);
    expect(Array.from(seen?.givens ?? [])).toEqual(Array.from(givens(2)));
    expect(Array.from(seen?.solution ?? [])).toEqual(Array.from(solution(2)));
    expect(Array.from(seen?.wallet ?? [])).toEqual(Array.from(getAddressEncoder().encode(wallet)));
    expect(seen?.wallet).toHaveLength(32);
  });

  it("a signal that is already aborted rejects with AbortedError before anything is loaded or opened", async () => {
    const controller = new AbortController();
    controller.abort();
    for (const worker of [false, true]) {
      const h = harness({ worker });
      await expect(
        h.prover.prove({ ...input(), signal: controller.signal }),
      ).rejects.toBeInstanceOf(AbortedError);
      expect(h.load).not.toHaveBeenCalled();
      expect(h.open).not.toHaveBeenCalled();
    }
  });

  it("in the calling thread an abort takes effect once the proof is made: AbortedError, and the proof is dropped", async () => {
    const controller = new AbortController();
    const h = harness({ worker: false });
    h.load.mockImplementation(async () => async () => {
      controller.abort();
      return proofOf(1) as Uint8Array<ArrayBuffer>;
    });
    await expect(h.prover.prove({ ...input(), signal: controller.signal })).rejects.toBeInstanceOf(
      AbortedError,
    );
  });

  it("in a worker an abort ends the worker at once", async () => {
    const controller = new AbortController();
    const h = harness({ worker: true });
    const pending = h.prover.prove({ ...input(), signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toBeInstanceOf(AbortedError);
    expect(h.opened[0]?.terminated).toBe(1);
  });

  it("a failure of the thread's load or prove is the prover's own error, unchanged", async () => {
    vi.stubGlobal("Worker", undefined);
    const h = harness({});
    h.load.mockRejectedValue(new Error("module did not load"));
    await expect(h.prover.prove(input())).rejects.toThrow("module did not load");
  });
});

describe("each prover opens its own worker script as a module worker", () => {
  afterEach(() => vi.unstubAllGlobals());

  for (const [name, make, scheme, path] of [
    ["arkworks", arkworksGroth16, 1, "/provers/arkworks/worker.ts"],
    ["gnark", gnarkGroth16, 2, "/provers/gnark/worker.ts"],
  ] as const) {
    it(`${name}: scheme ${scheme}, worker ${path}`, async () => {
      const made: { url: URL; options: unknown; worker: FakeWorker }[] = [];
      vi.stubGlobal(
        "Worker",
        class extends FakeWorker {
          constructor(url: URL, options: unknown) {
            super();
            made.push({ url, options, worker: this });
            this.autoAnswer = () => ({ proof: proofOf(1) });
          }
        },
      );
      const prover = make();
      expect(prover.scheme).toBe(scheme);
      expect(made).toHaveLength(0);
      const proof = await prover.prove({
        boxSide: 2,
        givens: givens(2),
        solution: solution(2),
        wallet: "11111111111111111111111111111112" as never,
      });
      expect(proof).toHaveLength(192);
      expect(made).toHaveLength(1);
      expect(made[0]?.url.protocol).toBe("file:");
      expect(made[0]?.url.pathname.endsWith(path)).toBe(true);
      expect(made[0]?.options).toEqual({ type: "module" });
      expect(made[0]?.worker.posted[0]?.wallet).toHaveLength(32);
    });
  }
});
