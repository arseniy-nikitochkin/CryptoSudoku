/**
 * Compute limit and priority fee (spec 7.2 "Compute limit", "Priority fee").
 */

import type { BoxSide } from "./board.ts";
import {
  LAMPORTS_PER_SIGNATURE,
  MAX_FEE_CAP,
  MIN_FEE_CAP_SOL,
  MIN_PRIORITY_PRICE,
} from "./constants.ts";
import { STARK_SCHEME } from "./provers.ts";

/** The token program and mint a token instruction runs against, for sizing its compute limit. */
export type TokenVariant =
  /** SPL Token. */
  | "spl-token"
  /** Token-2022 with a mint that has no extension. */
  | "token-2022"
  /** Token-2022 with a mint that has extensions, or whose extensions are not known (read as the dearest case). */
  | "token-2022-extensions";

/**
 * COMPUTE_MEASUREMENT: the source of the figures below is `docs/compute.md`
 * (Mollusk with the real token programs; `program/benches/compute.rs`). Its
 * worst rows are the bases here, at bump 255 and without the 300 units of the
 * two compute budget instructions. `computeUnitLimit` adds `255 - bump`
 * candidates for each searched address at the price of that search
 * (`PROGRAM_SEARCH_TRY_UNITS` is the largest of 352, 356 and 362, rounded up;
 * `ASSOCIATED_SEARCH_TRY_UNITS` is 1,500; a vault is in both), then 300 and 10%.
 *
 * What differs from `docs/compute.md`, found in LiteSVM 1.6.5 through the SDK's
 * actions (over at least 50 addresses per instruction, limit 1,400,000):
 *
 * - A create costs exactly 130 units per given cell of the board. The tables
 *   hold the cost with no given cell and the limit adds `GIVEN_CELL_UNITS` for
 *   each given cell of the board.
 * - Lamports sent to the Bounty's address below the rent add 2,277 to a create
 *   (1,114 at the rent), and to the vault's address 1,335. The limit always adds
 *   `PREFUNDED_BOUNTY_UNITS` and, for a token bounty, `PREFUNDED_VAULT_UNITS`.
 * - `reveal` varies by about 0.5 units per given cell (16x16, every cell given
 *   against one: 41,956 against 41,701); the figures are the report's worst
 *   full-list row plus that. Every list is sized as a full list of 32.
 * - `claim_*` is the last of 32, sent by another; `commit` is the first with
 *   lamports below the rent at the Submission's address; `close_bounty_token`
 *   is always the refund, sweep and close figure, because anyone can put
 *   tokens into the vault after the read.
 *
 * Proof mode (`docs/compute.md`, "Proof mode", measured 2026-12-31 with Mollusk
 * on the build with `devnet-test-keys` and real proofs): `submitProofSol` and
 * `submitProofToken` are the table's rows for each board size and token,
 * rounded up to the next 100. A record address that already holds lamports
 * below the rent adds 2,275 (4x4, SOL); the limit always adds
 * `PREFUNDED_RECORD_UNITS`, as it does for a commit's Submission. The winner
 * record's address is searched like a Submission's. `closeWinnerRecord` is the
 * dearer of its two rows (699, a Bounty of another instance at the address).
 * The cost does not depend on the winners list. The rows are those of the
 * Groth16 schemes (1, 2 and 3), which differ by at most 3 units; scheme 4
 * (PLONK) adds `PLONK_EXTRA_UNITS`.
 *
 * The STARK (scheme 5, 4x4 only) costs what its proof makes it: 508,802 to 520,183 units for SOL
 * over four proofs. `STARK_EXTRA_UNITS` puts that row at 530,000. The instructions of a proof upload
 * do not depend on the board; their rows repeat one figure for every size.
 *
 * Not measured: a mint whose extension data is large (a long `TokenMetadata`),
 * and account extensions beyond `ImmutableOwner`. A transaction that runs out
 * of compute is signed again once with twice the limit (spec 7.2), which covers
 * them. A close that moves nothing uses less than a third of its limit's
 * figure on Token-2022; the safe limit is kept.
 */

/** The instructions of the program that move or touch tokens. */
export type TokenInstruction =
  "createBountyToken" | "claimToken" | "closeBountyToken" | "submitProofToken";

/**
 * Compute units of each instruction by board size (the box side), at bump 255
 * and without the compute budget instructions, for SOL and for SPL Token.
 * `createBountySol` and `createBountyToken` are the cost with no given cell;
 * see `GIVEN_CELL_UNITS`. `reveal` is the worst full-list row. `claimSol` and
 * `claimToken` are the last of 32, sent by someone other than the solver.
 * `closeBountyToken` is a refund, the sweep of a leftover and the closing.
 */
export const MEASURED_UNITS = {
  createBountySol: { 2: 3_700, 3: 4_150, 4: 5_380 },
  createBountyToken: { 2: 19_175, 3: 19_630, 4: 20_855 },
  commit: { 2: 4_650, 3: 4_650, 4: 4_650 },
  reveal: { 2: 4_820, 3: 15_200, 4: 43_100 },
  claimSol: { 2: 1_150, 3: 1_150, 4: 1_150 },
  claimToken: { 2: 3_390, 3: 3_390, 4: 3_390 },
  closeBountySol: { 2: 650, 3: 650, 4: 650 },
  closeBountyToken: { 2: 5_200, 3: 5_200, 4: 5_200 },
  closeSubmission: { 2: 990, 3: 990, 4: 990 },
  submitProofSol: { 2: 90_200, 3: 100_500, 4: 131_100 },
  submitProofToken: { 2: 91_800, 3: 102_100, 4: 132_700 },
  closeWinnerRecord: { 2: 700, 3: 700, 4: 700 },
  /** What `submit_uploaded_proof_*` costs above `submit_proof_*` (measured 276 to 277). */
  readProofUpload: { 2: 300, 3: 300, 4: 300 },
  /**
   * The dearest growth (2,138), or a creation with lamports below the rent at the address, which
   * costs 2,277 more than one without (1,911) for the program's other accounts.
   */
  resizeProofUpload: { 2: 4_200, 3: 4_200, 4: 4_200 },
  writeProofUpload: { 2: 373, 3: 373, 4: 373 },
  closeProofUpload: { 2: 374, 3: 374, 4: 374 },
} as const satisfies Record<string, Record<BoxSide, number>>;

/** Same as `MEASURED_UNITS` for the token instructions run by Token-2022 with a mint without extensions. */
export const TOKEN_2022_UNITS = {
  createBountyToken: { 2: 23_975, 3: 24_430, 4: 25_655 },
  claimToken: { 2: 5_330, 3: 5_330, 4: 5_330 },
  closeBountyToken: { 2: 10_540, 3: 10_540, 4: 10_540 },
  submitProofToken: { 2: 93_700, 3: 104_000, 4: 134_600 },
} as const satisfies Record<TokenInstruction, Record<BoxSide, number>>;

/** Same again for Token-2022 with a mint that carries every extension a bounty accepts. */
export const TOKEN_2022_EXTENSIONS_UNITS = {
  createBountyToken: { 2: 29_775, 3: 30_230, 4: 31_455 },
  claimToken: { 2: 7_870, 3: 7_870, 4: 7_870 },
  closeBountyToken: { 2: 15_620, 3: 15_620, 4: 15_620 },
  submitProofToken: { 2: 96_300, 3: 106_500, 4: 137_100 },
} as const satisfies Record<TokenInstruction, Record<BoxSide, number>>;

/** The name of a measured instruction. */
export type MeasuredInstruction = keyof typeof MEASURED_UNITS;

/** Units a create costs for each given cell of the board (measured 130 exactly; rounded up). */
export const GIVEN_CELL_UNITS = 131;

/** Units a create adds when lamports were sent to the Bounty's address below the rent (measured 2,277). */
export const PREFUNDED_BOUNTY_UNITS = 2_300;

/** Units a token create adds when lamports were sent to the vault's address below the rent (measured 1,335). */
export const PREFUNDED_VAULT_UNITS = 1_340;

/** Units `submit_proof_*` adds when lamports were sent to the winner record's address below the rent (measured 2,275). */
export const PREFUNDED_RECORD_UNITS = 2_300;

/** The scheme id of PLONK (spec 15.2). */
const PLONK_SCHEME = 4;

/**
 * Units the verifier of scheme 4 costs above that of the Groth16 schemes, by box side. It varies
 * with the proof: the table's difference, plus the 2,300 (4x4) and 1,900 (9x9) that the dearest
 * proof measured is above it, rounded up. The scheme has no key for 16x16.
 */
export const PLONK_EXTRA_UNITS: Readonly<Record<2 | 3, number>> = { 2: 295_000, 3: 311_000 };

/** Units the verifier of scheme 5 costs above that of the Groth16 schemes, for its dearest proofs. */
export const STARK_EXTRA_UNITS = 440_000;

/**
 * Units a create with scheme 4 costs above one with another scheme (measured 4,576): the program
 * reads the scheme's key, whose numbers it converts.
 */
export const PLONK_CREATE_EXTRA_UNITS = 4_700;

/** Units one candidate bump costs in the program's own address search (measured 352 to 362). */
export const PROGRAM_SEARCH_TRY_UNITS = 365;

/** Units one candidate bump costs in the Associated Token Account program's search (measured 1,500). */
export const ASSOCIATED_SEARCH_TRY_UNITS = 1_500;

/** The highest bump, the first candidate: the bases are at this bump. */
export const FIRST_BUMP = 255;

/**
 * Units one idempotent create of an associated token account costs at bump
 * 255, by token program and mint; `ComputeWork.associatedSearchBumps` adds
 * the candidates beyond the first.
 */
export const TOKEN_ACCOUNT_CREATE_UNITS: Readonly<Record<TokenVariant, number>> = {
  "spl-token": 13_550,
  "token-2022": 16_400,
  "token-2022-extensions": 19_450,
};

/** Units of the two compute budget instructions (150 each). */
export const COMPUTE_BUDGET_UNITS = 300;

/** The protocol's ceiling on a transaction's compute units. */
export const MAX_COMPUTE_UNIT_LIMIT = 1_400_000;

/** The instructions that create a bounty. */
export type CreateInstruction = "createBountySol" | "createBountyToken";

/** The instructions that verify a proof. */
export type ProofInstruction = "submitProofSol" | "submitProofToken";

/** What a transaction does, for sizing its compute limit. */
export interface ComputeWork {
  /**
   * The program's instructions in the transaction, with the board size and,
   * for a token instruction, the token program and mint it runs against.
   * A token instruction without `token` is sized as SPL Token.
   */
  readonly instructions: readonly ({
    readonly boxSide: BoxSide;
    readonly token?: TokenVariant;
    /** For a create: the number of cells the board gives. Default every cell. */
    readonly givens?: number;
  } & (
    | {
        readonly name: Exclude<MeasuredInstruction, ProofInstruction | CreateInstruction>;
        readonly scheme?: undefined;
      }
    /** The scheme id of a proof-mode bounty; without one it is a commit-reveal create. */
    | { readonly name: CreateInstruction; readonly scheme?: number }
    /** The bounty's scheme id is required: PLONK costs several times what Groth16 does. */
    | { readonly name: ProofInstruction; readonly scheme: number }
  ))[];
  /**
   * The bump of each address the program itself searches in these instructions
   * (the Bounty, the Submission, the winner record, the vault on a token
   * bounty's creation, the solver's token account in `claim_token`). Each costs `255 - bump`
   * candidates of `PROGRAM_SEARCH_TRY_UNITS`.
   */
  readonly searchBumps: readonly number[];
  /**
   * The bump of each address the Associated Token Account program searches (the
   * accounts this transaction creates, and a vault on creation). Each costs
   * `255 - bump` candidates of `ASSOCIATED_SEARCH_TRY_UNITS`.
   */
  readonly associatedSearchBumps?: readonly number[];
  /** Associated token accounts the transaction creates, with the variant of each. */
  readonly tokenAccountsCreated: readonly TokenVariant[];
}

/** The measured units of one instruction, at bump 255. */
export function measuredUnits(
  name: MeasuredInstruction,
  boxSide: BoxSide,
  token: TokenVariant = "spl-token",
  givens: number = boxSide ** 4,
  scheme?: number,
): number {
  let units: number = MEASURED_UNITS[name][boxSide];
  if (
    name === "createBountyToken" ||
    name === "claimToken" ||
    name === "closeBountyToken" ||
    name === "submitProofToken"
  ) {
    if (token === "token-2022") units = TOKEN_2022_UNITS[name][boxSide];
    if (token === "token-2022-extensions") units = TOKEN_2022_EXTENSIONS_UNITS[name][boxSide];
  }
  if (name === "createBountySol" || name === "createBountyToken") {
    units += GIVEN_CELL_UNITS * givens + PREFUNDED_BOUNTY_UNITS;
    if (name === "createBountyToken") units += PREFUNDED_VAULT_UNITS;
    if (scheme === PLONK_SCHEME) units += PLONK_CREATE_EXTRA_UNITS;
  }
  if (name === "submitProofSol" || name === "submitProofToken") {
    units += PREFUNDED_RECORD_UNITS;
    if (scheme === PLONK_SCHEME && boxSide !== 4) units += PLONK_EXTRA_UNITS[boxSide];
    if (scheme === STARK_SCHEME) units += STARK_EXTRA_UNITS;
  }
  return units;
}

/**
 * The compute limit of a transaction: the measured cost of its instructions at
 * bump 255, plus the candidates of each searched address beyond the first at
 * its measured price, the token account creations and the compute budget
 * instructions, plus 10%, rounded up (spec 7.2). Instructions that depend on
 * the winners list are sized for a list of `max_winners` entries (the worst
 * of 32).
 */
export function computeUnitLimit(work: ComputeWork): number {
  let units = COMPUTE_BUDGET_UNITS;
  for (const { name, boxSide, token, givens, scheme } of work.instructions) {
    units += measuredUnits(name, boxSide, token, givens, scheme);
  }
  for (const bump of work.searchBumps) {
    units += Math.max(0, FIRST_BUMP - bump) * PROGRAM_SEARCH_TRY_UNITS;
  }
  for (const bump of work.associatedSearchBumps ?? []) {
    units += Math.max(0, FIRST_BUMP - bump) * ASSOCIATED_SEARCH_TRY_UNITS;
  }
  for (const variant of work.tokenAccountsCreated) units += TOKEN_ACCOUNT_CREATE_UNITS[variant];
  return Math.min(MAX_COMPUTE_UNIT_LIMIT, Math.ceil((units * 11) / 10));
}

/**
 * The first price of an action, in micro-lamports per compute unit: 10% above
 * the 75th percentile of recent fees, at least 1,000 (spec 7.2).
 */
export function startingPrice(percentile75: bigint): bigint {
  const raised = (percentile75 * 11n + 9n) / 10n;
  return raised > MIN_PRIORITY_PRICE ? raised : MIN_PRIORITY_PRICE;
}

/**
 * The price of the `signing`th signature (0 for the first): the start
 * doubled once per earlier signature, then cut so that the priority fee in
 * lamports stays within `capLamports`. The cap applies to the total in
 * lamports, not to the price per unit: the price is limited to
 * `floor(cap * 1,000,000 / limit)`. When the cap binds, the price is the cap's.
 */
export function priceForSigning(
  start: bigint,
  signing: number,
  computeUnits: number,
  capLamports: bigint,
): bigint {
  const wanted = start * 2n ** BigInt(signing);
  const ceiling = (capLamports * 1_000_000n) / BigInt(computeUnits);
  return wanted < ceiling ? wanted : ceiling;
}

/** The priority fee in lamports for a price and limit: `ceil(price * limit / 1,000,000)`. */
export function priorityFeeLamports(price: bigint, computeUnits: number): bigint {
  return (price * BigInt(computeUnits) + 999_999n) / 1_000_000n;
}

/** The fee a transaction pays: the base fee for its signatures plus the priority fee. */
export function totalFeeLamports(
  signatureCount: number,
  price: bigint,
  computeUnits: number,
): bigint {
  return BigInt(signatureCount) * LAMPORTS_PER_SIGNATURE + priorityFeeLamports(price, computeUnits);
}

/**
 * The default cap on the priority fee in lamports (spec 7.2):
 * `min(max(prize_per_winner / 100, 5,000), 10,000,000)` on a SOL bounty and
 * 10,000,000 on a token bounty, since the SDK knows no token price.
 */
export function defaultFeeCap(asset: "sol" | "token", prizePerWinner: bigint): bigint {
  if (asset === "token") return MAX_FEE_CAP;
  const wanted = prizePerWinner / 100n;
  const floored = wanted > MIN_FEE_CAP_SOL ? wanted : MIN_FEE_CAP_SOL;
  return floored < MAX_FEE_CAP ? floored : MAX_FEE_CAP;
}

/** The cap for `recoverRent`: a tenth of the rent the call returns (spec 7.2). */
export function recoverRentFeeCap(returnedRent: bigint): bigint {
  return returnedRent / 10n;
}
