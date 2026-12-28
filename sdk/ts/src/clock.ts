/** The Clock sysvar's account data. */

import type { ClockSnapshot } from "./transport.ts";

/** Size of the Clock sysvar's data: five 8-byte fields. */
export const CLOCK_DATA_SIZE = 40;

/**
 * Reads the Clock sysvar from its account data: `slot` u64 at 0 and
 * `unix_timestamp` i64 at 32.
 *
 * @throws Error when the data is shorter than a Clock.
 */
export function decodeClockData(data: Uint8Array): ClockSnapshot {
  if (data.length < CLOCK_DATA_SIZE) throw new Error("The Clock sysvar account is too short.");
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return { slot: view.getBigUint64(0, true), unixTimestamp: view.getBigInt64(32, true) };
}

/** The data of a Clock sysvar account for a clock: the inverse of `decodeClockData`. Fields not kept here are zero. */
export function encodeClockData(clock: ClockSnapshot): Uint8Array {
  const data = new Uint8Array(CLOCK_DATA_SIZE);
  const view = new DataView(data.buffer);
  view.setBigUint64(0, clock.slot, true);
  view.setBigInt64(32, clock.unixTimestamp, true);
  return data;
}
