# @sudoku-bounty/sdk

TypeScript SDK of Sudoku Bounty (spec 7). Built on Solana Kit and the generated
client `@sudoku-bounty/client`. Runs in browsers and Node 24 or newer.

## Install

The package is private to this workspace. In another workspace package:

```json
{
  "dependencies": { "@sudoku-bounty/sdk": "workspace:*" },
  "peerDependencies": { "@solana/kit": "^8.6.0" }
}
```

`litesvm` (^1.6.5) is an optional peer, needed only for `@sudoku-bounty/sdk/litesvm`.

Export paths:

- `@sudoku-bounty/sdk`: client, actions, reads, errors, transport types, memory and browser stores.
- `@sudoku-bounty/sdk/node`: `createFileSolutionStore(directory)`. Node only.
- `@sudoku-bounty/sdk/litesvm`: `createLiteSvmTransport(svm)` and `createLiteSvmScheduler(svm)`.
- `@sudoku-bounty/sdk/provers/arkworks`: `arkworksGroth16()`, the prover of scheme 1. An app that
  does not import it does not ship it.
- `@sudoku-bounty/sdk/provers/gnark`: `gnarkGroth16()`, the prover of scheme 2, in the same way.
- `@sudoku-bounty/sdk/provers/gnark-plonk`: `gnarkPlonk()`, the prover of scheme 4, for 4x4 and 9x9
  boards.
- `@sudoku-bounty/sdk/provers/plonky3`: `plonky3Stark()`, the prover of scheme 5, for 4x4 boards.
- `@sudoku-bounty/sdk/provers/shared`: what a prover in a package of its own is built from (worker,
  pinned files). The prover of scheme 3, `circomGroth16()`, is such a package,
  [`@sudoku-bounty/prover-circom`](../ts-prover-circom), because snarkjs is under the GPL.

## Example: create to payout

```ts
import { generateKeyPairSigner } from "@solana/kit";
import { Board, createSudokuBountyClient, hours, minutes } from "@sudoku-bounty/sdk";
import { createFileSolutionStore } from "@sudoku-bounty/sdk/node";

const wallet = await generateKeyPairSigner(); // any Kit transaction signer
// In Node the solution must survive a restart: use the file store, not the default memory store.
const store = createFileSolutionStore("./solutions");
const client = await createSudokuBountyClient({ wallet, store, cluster: "devnet" });
const sdk = client.sudokuBounty;

const board = Board.parse("1200340021430321");
const { bounty } = await sdk.createBounty({
  board,
  prize: { asset: "SOL", perWinner: 1_000_000_000n },
  winners: 1,
  schedule: { commitFor: minutes(30), revealFor: hours(48) },
});

// A solver commits; the solution is stored before the commit is signed.
await sdk.commit({
  bounty,
  solution: Uint8Array.from([1, 2, 3, 4, 3, 4, 1, 2, 2, 1, 4, 3, 4, 3, 2, 1]),
});

// Waits until the finalized clock allows reveals, then reveals and claims in one transaction.
await sdk.reveal({ bounty });

// The creator can close as soon as all prizes are paid (here the one winner was paid by the
// reveal), or from the reveal deadline. A close refunds the unwon prizes; the accounts are closed
// only once every winner is paid, so with unpaid winners they stay open until they are claimed.
await sdk.closeBounty({ bounty });
```

`createSudokuBountyClient` takes `wallet` (the actor: creator or solver, deposits the prize and
pays the rent of the program's accounts) and, optionally, `feePayer` (fees, and the rent of a token
account that a claim or close creates). A fee payer alone never acts: every action then throws
`WalletRequiredError`. `readTimeoutMs` bounds how long a failed read is repeated (default two
minutes; `commit` and `reveal` repeat until their deadline).

`reveal` resolves with `sent: false` and `notSent` set when an earlier reveal of this solver had
already landed; `claimDue` says whether a claim is still to be sent.

Reads need no wallet: `createSudokuBountyClient({ cluster: "devnet" })` then
`getStatus`, `listBounties`, `listSubmissions`, `listWinnerRecords`, `describeAsset`.

## Proof mode (spec 7.5)

A schedule that names a scheme makes a proof-mode bounty. A solver then proves, submits and is paid
in one call, `solve`.

```ts
import { arkworksGroth16 } from "@sudoku-bounty/sdk/provers/arkworks";

const client = await createSudokuBountyClient({
  wallet,
  cluster: "devnet",
  provers: [arkworksGroth16()],
});
const sdk = client.sudokuBounty;

const { bounty } = await sdk.createBounty({
  board,
  prize: { asset: "SOL", perWinner: 100_000_000n },
  winners: 2,
  schedule: { scheme: 1, expiresIn: hours(2) }, // or { scheme: 1, expiresAt: unixSeconds }
});

const result = await sdk.solve({ bounty, solution });
if (result.mode === "proof") {
  // result.prize, result.scheme, result.provingMs, result.proofBytes, result.signature
}
```

- `expiresIn` is at least `MIN_EXPIRES_IN` (`MIN_PROOF_WINDOW`, one hour, plus 30 seconds to land).
  The expiry is stored as `revealDeadline`; `commitDeadline` is 0.
- `PROOF_SCHEMES` is the table of the schemes this SDK knows: id, name, board sizes, and whether the
  keys come from a one-party setup. Schemes 1, 2 and 3 are Groth16 over BLS12-381 with arkworks,
  gnark and Circom, for box sides 2, 3 and 4, each with keys from a one-party setup. Scheme 4 is
  PLONK over BLS12-381 with gnark, for box sides 2 and 3, with keys from Ethereum's public ceremony;
  its verification costs about four times the compute of the others. Scheme 5 is a STARK with
  Plonky3, for box side 2 only. It has no keys and no setup; its proof is uploaded (below). A scheme
  not in the table, or not for the board size, fails with `UnsupportedSchemeError` before anything is sent. Whether the deployed program accepts
  it is the program's answer: `UnsupportedScheme`.
- `provers` in `sudokuBounty({ provers })` or `createSudokuBountyClient({ provers })` registers the
  provers. Without one, everything but proving works. A prover implements `SolutionProver`
  (`scheme`, `supports(boxSide)`, `prove(input)`); it rejects with `AbortedError` on an abort and
  with a plain `Error` otherwise, which `solve` reports as `ProverError` with the original as `cause`.
- `solve` reads the mode. On a commit-reveal bounty it is `commit` (`mode: "commit-reveal"`); go on
  with `reveal`. In proof mode, one read of the clock, the Bounty and the caller's winner record
  refuses, before proving: a wallet that has won this instance (`InvalidStateError` `already-won`,
  also once the bounty is closed), an expired bounty (`WrongPhaseError`, `BountyExpired`), a full one
  (`InvalidStateError` `bounty-full`), a wrong
  solution (`InvalidBoardError`), no registered prover for the scheme and board size
  (`ProverRequiredError`), and for a token prize a token account that cannot be paid
  (`TokenAccountError`). Progress reports `proving`, then `proved` with `provingMs` and
  `proofBytes`; an abort while proving ends the call at once with nothing sent.
- The transaction is signed again until the expiry, each time with the same proof. Before each
  signature after the first, the Bounty and the winner record are read again: a win of this
  instance already there ends the call with success and `alreadyWon: true`, as does one found
  after a failure with `AlreadyWon` or `BountyFull`. A full or closed bounty ends it with a typed error.
- A proof of scheme 5 has about 47,000 bytes, more than a transaction holds. `solve` opens an upload
  account, writes the proof to it in parts, about 50 transactions, and then sends one that verifies,
  pays and closes the upload. Progress reports `uploaded` with `written` and `parts`. The account
  holds a deposit of about 0.13 SOL, which comes back with the prize. A call that ends without a win
  closes the upload too, unless a transaction may still land, the call was aborted, the network or
  the signer failed, or another client of the wallet changed the upload; the next `solve` on the
  bounty goes on with it, and `recoverRent` closes it. After an `OutcomeUnknownError`, wait until
  its signatures can no longer land, about a minute, before either: both change the upload, and a
  submission that is still on its way then fails.
- `listProofUploads({ solver })` gives a solver's uploads that are still open.
- The SDK keeps no reference to the solution after the call, and never stores, sends or reports it.
  A prover's WebAssembly memory is not wiped, so copies can stay there until the page closes. In
  Node a proof runs on to its end after an abort.
- `commit`, `reveal`, `claim` and `listSubmissions` refuse a proof-mode bounty, and
  `listWinnerRecords({ bounty })` a commit-reveal one, with `InvalidAccountError`
  (`unsupported-mode`), before anything is sent.
- `getStatus` and `listBounties` return a status with `mode`. A proof-mode status has the phase
  `open` until the expiry or the last slot, then `settlement`, and `closed` once all N are won; it
  carries `scheme`, `schemeInfo` and `expiry`. Its `commits` is 0 and its `winners` is empty. Its
  `solver` carries `winnerRecord`, and `nextAction` is `solve` while the bounty is open and the
  wallet has not won.
- `listBounties` lists both modes; `{ mode: "commit-reveal" }` or `{ mode: "proof" }` lists one, with
  the result typed for that mode. A bounty is listed whether or not a prover for its scheme is
  registered. `solver` finds bounties by Submission and by winner record.
- `listWinnerRecords({ bounty })` gives the winners of that instance. `listWinnerRecords({ solver })`
  gives the records whose rent can be recovered: no Bounty of their instance exists any more.
- `recoverRent` closes the caller's proof upload on a bounty first, if there is one, at any time
  unless a `solve` of this client is using it. Without one, it closes the caller's Submission when it will never be paid, or else the
  winner record once the bounty it was won on is closed, and says which in `closed`. It refuses a
  record whose bounty instance still exists (`InvalidStateError` `not-recoverable`). When the address
  holds one of each, one call closes the Submission and the next the record.
- `instructions.solve(input, { signal })` builds the same transaction without sending it: in proof
  mode it runs the prover. `instructions.recoverRent` says in `closes` which account it closes.

## Solution store

The store holds the solution between commit and reveal.

- Default: browser storage where `localStorage` exists, else memory (lost when the process ends).
- Node: `createFileSolutionStore(directory)` from `/node`.
- Browser: `createBrowserSolutionStore({ storage?, prefix? })`.
- Memory: `createMemorySolutionStore()`.
- Own store: implement `SolutionStore` (`put` never overwrites, `get`, `list`, `addPending`, `clearPending`, `delete`).

A store that refuses the solution stops the commit, unless `allowMemoryOnly: true` is given.

Give each cluster a store of its own, because the SDK does not check it: `pruneSolutions` reads the
cluster the client is connected to, where a bounty of another cluster does not exist, and would
delete its entries. The default browser store is the same one for every cluster, so on more than
one, pass each client its own `createBrowserSolutionStore({ prefix })`. No prefix may begin with
another one, the default `sudoku-bounty/solution/` included: the shorter one would list both.

The file store creates its directories with mode 0700 and its files with mode 0600. A stored
solution is used only when it gives the Submission's commitment.

The RPC endpoint is trusted (spec 14.1): one that lies about the clock or the bounty can have a
solution revealed while commits are open. Use an endpoint you trust.

`pruneSolutions()` deletes entries only under the finalized-state conditions of spec 8.

## Errors

All errors extend `SudokuBountyError` and carry a `kind`. Check with `isSudokuBountyError(error, kind)`.
The main ones: `InvalidInputError`, `InvalidBoardError`, `InvalidScheduleError`, `UnsupportedSchemeError`, `UnsupportedMintError`,
`TokenAccountError`, `WalletRequiredError`, `WalletChangedBlockhashError`, `WalletChangedTransactionError`, `InvalidAccountError`,
`WrongPhaseError`, `CommitPendingError`, `ReplaceRequiredError`, `SolutionStoreError`,
`SolutionNotFoundError`, `SolutionMismatchError`, `InvalidStateError`, `ProverRequiredError`, `ProverError`, `TransactionFailedError`
(with `stage`, `failure` and the program error name), `OutcomeUnknownError`, `AbortedError`, `NetworkError`.

`OutcomeUnknownError` means the SDK could not read the chain after signing. Nothing is signed again.
Check the bounty with `getStatus` before retrying.

## Testing

`Transport` and `Scheduler` are exported with their contracts. Pass your own through
`sudokuBounty({ transport, scheduler, programAddress })`. `createLiteSvmTransport(svm)` moves the
clock through LiteSVM (`svm.setClock`); `createLiteSvmScheduler(svm)` advances the slot by one per sleep.

## Unknown outcome of a create

When `createBounty` ends with `OutcomeUnknownError`, the error carries `bounty` (the address) and
`id`. Read the bounty with `getStatus`. To try again, call `createBounty` with the same `id`: while
that bounty exists, the call sends nothing and fails with `BountyExistsError` (which carries the
address), so it cannot fund a second bounty. Calling again without the `id` picks a new one and can
fund a second bounty.

## Resending and background tabs

Resending and polling use timers. A browser throttles the timers of a background tab (to about
once a second, and to once a minute after a few minutes), so a call in a hidden tab resends and
polls less often. Nothing is signed again in that time: a transaction is signed again only after
it can no longer land. A call that must land before a deadline should run in a visible tab, or in
Node.

## What costs SOL

- Every transaction: the base fee (5000 lamports per signature) plus a priority fee, capped per spec 7.2.
- `createBounty`: the prize, rent for the Bounty account (and for the vault token account for a token prize).
- `commit`: rent for the Submission account (112 bytes), returned by `recoverRent` or at payout.
- `reveal` and `claim` for a token prize: rent for the winner's associated token account when it is missing.
- `solve` in proof mode: rent for the winner record (75 bytes), returned by `recoverRent` once the
  bounty is closed; for a token prize, rent for the solver's associated token account when it is missing.
- `solve` with scheme 5: also the deposit for the upload, returned in the same call, and the fees of about 50 transactions.
- `closeBounty` for a token prize: rent for the creator's associated token account when it is missing and tokens are returned.

## Limitations a caller must know (spec 14.1)

- One person with several wallets can take several prizes. A creator who knows the solution can win.
- Prizes are paid once reveals open, not when the puzzle is solved. A solver who misses the reveal phase or loses the solution gets nothing.
- Someone willing to pay can crowd a reveal phase. Re-committing from one wallet can delay every winner until `reveal_deadline`.
- The program does not check that a puzzle is solvable or unique.
- A frozen or memo-required associated token account blocks payouts through this SDK, which always pays the associated token account. A frozen vault or an issuer freeze can lock a token prize.
- Token-2022 mints with fee, hook, delegate, pause, non-transferable, default-state or confidential extensions are rejected.
- A commit first sent within about 90 seconds of `commit_deadline` gets one signature; its fee cannot be raised.
- A wallet that can only sign and send by itself cannot be used. A wallet that replaces the blockhash gives `WalletChangedBlockhashError` and nothing is sent.
- Stored solutions live in one browser or one directory. Losing them loses the prize.
- `listBounties` and `listWinnerRecords` rely on `getProgramAccounts`.
- Schemes 1, 2 and 3 use keys from one-party setups: whoever made them could forge a proof and take the prizes. They are for devnet only.
- Schemes 4 and 5 have no such setup, but their verifiers are unaudited. They are for devnet only too.
- In proof mode, one solution gives one person with N wallets all N prizes within seconds.
- In proof mode, anyone who can crowd the Bounty account until the expiry keeps proofs from landing, and the creator gains from it.
- Bounty accounts stay open, with their rent, until every winner is paid.
