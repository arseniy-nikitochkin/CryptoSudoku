/** Both ends of a prover's browser worker: one statement in, one answer out. */

import type { BoxSide } from "../../src/board.ts";
import { AbortedError } from "../../src/errors.ts";

/** What one proof is made from. `wallet` is the address as 32 bytes. */
export interface Statement {
  readonly boxSide: BoxSide;
  readonly givens: Uint8Array;
  readonly solution: Uint8Array;
  readonly wallet: Uint8Array;
}

export type Prove = (statement: Statement) => Promise<Uint8Array<ArrayBuffer>>;

type Answer = { readonly proof: Uint8Array<ArrayBuffer> } | { readonly error: string };

/** The worker's end: proves every statement it is sent. */
export function serve(prove: Prove): void {
  addEventListener("message", async (event: MessageEvent<Statement>) => {
    let answer: Answer;
    try {
      answer = { proof: await prove(event.data) };
    } catch (error) {
      answer = { error: error instanceof Error ? error.message : String(error) };
    }
    postMessage(answer);
  });
}

/**
 * The page's end. A free worker is kept with what it has loaded; proofs made at
 * the same time get their own. An abort ends the worker at once.
 */
export function inWorker(
  open: () => Worker,
): (s: Statement, signal?: AbortSignal) => Promise<Uint8Array> {
  let idle: Worker | undefined;
  return async (statement, signal) => {
    const worker = idle ?? open();
    idle = undefined;
    const { promise, resolve, reject } = Promise.withResolvers<Uint8Array>();
    const done = new AbortController();
    const listen = { signal: done.signal };
    worker.addEventListener(
      "message",
      ({ data }: MessageEvent<Answer>) => {
        if ("proof" in data) resolve(data.proof);
        else reject(new Error(data.error));
      },
      listen,
    );
    // The worker ended in a way it could not report, or its script did not load. Only the first
    // comes with a message.
    worker.addEventListener(
      "error",
      (event) =>
        reject(
          new Error(
            typeof (event as { message?: unknown }).message === "string"
              ? "The prover's worker failed."
              : "The prover's worker failed. Its script could not be loaded.",
          ),
        ),
      listen,
    );
    signal?.addEventListener("abort", () => reject(new AbortedError()), listen);
    try {
      worker.postMessage(statement);
      const proof = await promise;
      if (idle === undefined) idle = worker;
      else worker.terminate();
      return proof;
    } catch (error) {
      worker.terminate();
      throw error;
    } finally {
      done.abort();
    }
  };
}
