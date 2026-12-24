import type { Address } from "@solana/kit";
import type { ChainEvent, OperationInfo } from "../../src/chain/index.ts";

let seq = 0;
export function resetSeq(): void {
  seq = 0;
}

/** A synthetic event with a fresh sequence number; fields override the envelope. */
export function ev(
  operationId: string,
  type: ChainEvent["type"],
  fields: Record<string, unknown> = {},
): ChainEvent {
  seq += 1;
  return {
    seq,
    at: 1_000 + seq,
    slot: 100 + seq,
    unixTimestamp: 1_700_000_000 + seq,
    operationId,
    simulated: true,
    type,
    ...fields,
  } as unknown as ChainEvent;
}

export function info(
  id: string,
  kind: OperationInfo["kind"],
  over: Partial<OperationInfo> = {},
): OperationInfo {
  return {
    id,
    kind,
    actor: {
      address: "UserAddr11111111111111111111111111111111111" as Address,
      role: "user",
      signerKind: "demo",
      name: null,
    },
    bounty: null,
    scheme: null,
    params: {},
    ...over,
  };
}

/** operation.started then operation.finished (succeeded) for `id`. */
export function startFinish(
  id: string,
  kind: OperationInfo["kind"] = "commit",
  over: Partial<OperationInfo> = {},
): ChainEvent[] {
  return [
    ev(id, "operation.started", { operation: info(id, kind, over) }),
    ev(id, "operation.finished", { kind, outcome: "succeeded", error: null, result: null }),
  ];
}
