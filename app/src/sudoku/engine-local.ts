/**
 * Runs one engine request synchronously. Used inside the worker, and on the
 * main thread when no worker can be started. Loaded on demand by the client.
 */

import type { EngineRequestBody, EngineResultMap } from "./engine-protocol.ts";
import { generatePuzzle } from "./generator.ts";
import { createRandom } from "./random.ts";
import { countSolutions, type SearchLimits, solve } from "./solver.ts";

/** Runs a request and returns its result; throws what the engine throws. */
export function runEngineRequest(
  body: EngineRequestBody,
): EngineResultMap[EngineRequestBody["kind"]] {
  switch (body.kind) {
    case "generate":
      return generatePuzzle(body.options);
    case "solve": {
      const { seed, timeLimitMs } = body.options;
      return solve(body.boxSide, body.givens, {
        ...(seed === null ? {} : { random: createRandom(seed) }),
        ...(timeLimitMs === null ? {} : { timeLimitMs }),
      });
    }
    case "count": {
      const limits: SearchLimits =
        body.timeLimitMs === null ? {} : { timeLimitMs: body.timeLimitMs };
      return countSolutions(body.boxSide, body.givens, body.limit, limits);
    }
  }
}
