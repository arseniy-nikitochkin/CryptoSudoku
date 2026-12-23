/**
 * Web Worker entry: generates, solves and counts off the main thread. Started
 * by `engine-client.ts` with Vite's `new Worker(new URL(...), { type: "module" })`.
 * One request runs at a time; the client cancels a running one by
 * terminating the worker.
 */

import { runEngineRequest } from "./engine-local.ts";
import type { EngineRequest, EngineResponse } from "./engine-protocol.ts";

/** The part of the worker scope this file uses, so it compiles under the DOM or the WebWorker lib. */
interface WorkerScope {
  addEventListener(type: "message", listener: (event: { readonly data: unknown }) => void): void;
  postMessage(message: EngineResponse): void;
}

const scope = globalThis as unknown as WorkerScope;

scope.addEventListener("message", (event) => {
  const request = event.data as EngineRequest;
  let response: EngineResponse;
  try {
    response = { id: request.id, ok: true, result: runEngineRequest(request) };
  } catch (error) {
    const e = error instanceof Error ? error : new Error(String(error));
    response = { id: request.id, ok: false, error: { name: e.name, message: e.message } };
  }
  scope.postMessage(response);
});
