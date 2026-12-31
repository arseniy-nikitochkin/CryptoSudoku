/**
 * Which schemes this app offers where (spec 8 "Proof mode"). On the
 * simulation every scheme of its table has a stub prover, previews included.
 * On devnet a scheme is offered when the SDK knows it for the board size and
 * the app has a prover for it (`chain/devnet/provers.ts`). The SDK's table is
 * a plain constant: importing it loads no prover.
 */

import { proofScheme } from "@sudoku-bounty/sdk";
import {
  canProveHere,
  DEVNET_PROVER_SCHEMES,
  SCHEMES,
  type SchemeInfo,
} from "../../chain/index.ts";
import type { BoxSide } from "../../sudoku/index.ts";

/** The networks the app runs on. */
export type ProofNetwork = "simulation" | "devnet";

/** The board sizes the SDK has keys for, for a scheme; null when it does not know the scheme. */
function sdkBoxSides(scheme: number): readonly BoxSide[] | null {
  return proofScheme(scheme)?.boxSides ?? null;
}

/** The schemes the creator's form lists on a network, whatever the board size. */
export function offeredSchemes(network: ProofNetwork): readonly SchemeInfo[] {
  if (network === "simulation") return SCHEMES;
  return SCHEMES.filter((s) => DEVNET_PROVER_SCHEMES.includes(s.id) && sdkBoxSides(s.id) !== null);
}

/** Whether this app can prove for a scheme and board size on a network. */
export function canSolveHere(network: ProofNetwork, scheme: number, boxSide: BoxSide): boolean {
  return canProveHere(network, scheme, boxSide, network === "devnet" ? sdkBoxSides(scheme) : null);
}
