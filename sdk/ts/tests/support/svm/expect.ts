// Small assertion helpers shared by the flow tests.

import { expect } from "vitest";

/** Awaits a promise that must reject, and returns what it rejected with. */
export async function rejection(promise: Promise<unknown>, label = "the call"): Promise<unknown> {
  let caught: unknown;
  let resolved = false;
  try {
    await promise;
    resolved = true;
  } catch (error) {
    caught = error;
  }
  expect(resolved, `${label} must reject`).toBe(false);
  return caught;
}

/** Awaits a promise that must reject with an instance of `type`. */
export async function rejectsWith<T extends Error>(
  promise: Promise<unknown>,
  type: new (...args: never[]) => T,
  label?: string,
): Promise<T> {
  const caught = await rejection(promise, label);
  expect(caught).toBeInstanceOf(type);
  return caught as T;
}
