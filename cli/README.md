# sudoku-bounty (CLI)

Command line of Sudoku Bounty, on the Rust SDK (`../sdk/rust`). The design is `docs/spec.md` 7.4.
It signs with the key file given by `--keypair` and never reads the Solana CLI's configuration.

## Build

```bash
cargo build --release -p sudoku-bounty-cli      # target/release/sudoku-bounty
```

## Endpoint, store, output

- `--url URL|devnet|localhost` (devnet is the default; localhost is `http://127.0.0.1:8899`).
  Without `--url`, `SUDOKU_BOUNTY_RPC_URL` is read, which keeps an endpoint with an access key out
  of the shell history. Only an endpoint's host is ever printed.
- Before a subcommand signs or deletes anything it reads the genesis hash, and stops on
  mainnet-beta's, or when it cannot be read.
- Stored solutions are in `~/.sudoku-bounty/<genesis hash>/solutions`, or in
  `DIR/<genesis hash>/solutions` with `--store DIR`: one directory for each cluster, and one store
  belongs to one cluster only. A lost store loses the prize only when the solution is not kept
  elsewhere.
- The RPC endpoint is trusted (spec 14.1): one that lies about the clock or the bounty can have a
  solution revealed too early or committed first by another. Use an endpoint you trust.
- Control characters in any text from outside, such as a node's error message, are shown as
  visible stand-ins.
- Results are `name: value` lines on standard output; progress and errors go to standard error.
  `create` and `e2e` print the bounty's address with its `id` before the create is signed.
- Exit codes: 0 success, 1 failure (nothing signed can still land), 2 wrong usage (this includes a
  value the SDK refuses before it reads the chain), 3 outcome unknown. When standard output cannot
  be written, for a reason other than a closed pipe, a command that would have ended with 0 ends
  with 3 if it signed something and with 1 if it did not.

## Subcommands

```bash
K=~/keys/me.json     # a key file, as `solana-keygen new -o` writes it

sudoku-bounty create --keypair $K --board 1200340021430321 --prize 0.01 --winners 2 \
  --commit-for 30m --reveal-for 48h                       # add --mint ADDRESS for a token prize
sudoku-bounty create --keypair $K --board 1200340021430321 --prize 0.01 --winners 2 \
  --scheme 1 --expires-in 2h                              # proof mode
sudoku-bounty commit BOUNTY --keypair $K --solution solution.txt   # or --solution - from stdin
sudoku-bounty solve BOUNTY --keypair $K --solution solution.txt    # by the bounty's mode
sudoku-bounty reveal BOUNTY --keypair $K                  # waits, reveals and claims
sudoku-bounty claim BOUNTY --keypair $K [--solver ADDRESS]
sudoku-bounty close BOUNTY --keypair $K
sudoku-bounty recover-rent BOUNTY --keypair $K
sudoku-bounty status BOUNTY [--keypair $K | --solver ADDRESS]
sudoku-bounty list --phase commit [--mode commit-reveal|proof] [--creator ADDRESS] [--solver ADDRESS]
sudoku-bounty prune
```

`list --solver` also prints a line for each proof upload of the address, with the bounty's address
first, which is what `recover-rent` takes. The other filters do not apply to these lines.

`--max-priority-fee LAMPORTS` caps the priority fee of a transaction. `commit --replace HEX`
names the commitment (as `status` prints it) to replace. `reveal --no-claim` and `--no-wait` stop
the claim and the wait. `create` picks the bounty's `id` and prints it to standard error before it
signs.

## Proof mode

- `create --scheme N --expires-in D` makes a proof-mode bounty, in place of `--commit-for` and
  `--reveal-for`. `--expires-in` is at least 3630s (an hour and 30 seconds). A scheme the CLI does
  not know, or one without the board size, is wrong usage (exit 2); whether the program accepts a
  known one is the program's answer.
- Scheme 1 is Groth16 over BLS12-381 with arkworks; the CLI proves it, with the proving keys
  compiled in. Schemes 2 and 3 are the same with gnark and with Circom, and scheme 4 is PLONK over
  BLS12-381 with gnark, for 4x4 and 9x9 boards. Only a browser or the TypeScript SDK proves these
  three: `create` says so, and `solve` on such a bounty fails (exit 1). Scheme 5 is a STARK with
  Plonky3, for 4x4 boards; the CLI proves it.
- All five are for devnet only. The keys of schemes 1 to 3 come from a one-party test setup, so
  whoever ran it could forge proofs and take the prizes. Those of scheme 4 come from Ethereum's
  public ceremony, but its verifier is unaudited. Scheme 5 needs no setup at all; its security is 81
  proven bits and its verifier is unaudited too.
- A proof of scheme 5 is about 47,000 bytes, too large for one transaction. `solve` opens an upload account,
  writes the proof to it in about 50 transactions, then submits it and closes the upload in one. The
  wallet needs about 0.126 SOL for the upload's rent, which comes back with the prize, and pays about
  0.00025 SOL in fees. Standard error shows the signature of each part and how many are written.
- When such a `solve` is stopped, or its outcome is unknown, the upload can stay open, and standard
  error says so. First wait until every signature the command printed has landed or can no longer
  land: closing or rewriting the upload before that makes a submission that is on its way fail, and
  a prize can be lost. Then run `solve` again, which uses the same account, or `recover-rent` to
  close it.
- `solve` reads the bounty's mode. In proof mode it proves, submits and is paid in one command, and
  prints `outcome`, `signature`, `prize`, `scheme`, `proving_time`, `proof_size` and
  `winner_record`. It refuses before proving a bounty that has expired or is full, a wallet that
  has won it and a wrong solution. When a win of this wallet landed that the command did not land
  itself, it says so and names no signature. The solution is never stored. In commit-reveal it is
  `commit`, with the same output and the same stored solution; go on with `reveal`.
- `commit`, `reveal` and `claim` on a proof-mode bounty fail (exit 1) and point to `solve`.
- `status` prints `mode: proof`, the scheme and the `expiry` in place of the three deadlines, and
  the solver's `winner_record`. `list` shows both modes, `--mode` keeps one, `--phase open` the
  proof-mode bounties that take proofs, and `--solver` finds the bounties on which the address has
  a submission or a winner record.
- `recover-rent` closes one account of the wallet on the bounty: its proof upload, at any time; else
  its Submission; else, once the bounty is closed, its winner record. It prints
  `closed: proof upload` or `closed: winner record`, and nothing of the kind for a Submission. When
  the wallet holds more than one, run it once for each. Closing an upload that a `solve` on another
  device is still writing ends that `solve` without a win.

## After exit code 3

A transaction may still land. The message lists each signature: look each up with
`solana confirm -v SIGNATURE --url devnet` (the same `--url` as the run; never leave it out, or the
Solana CLI uses its own configuration) or in an explorer before sending anything again. For a
create it also gives the bounty's address and `id`: run the same `create` again with `--id ID`.
While that bounty exists nothing is sent: the command fails (exit 1) and says that a bounty with
that id exists, which may be the earlier create that landed, and that its terms may differ from the
ones given now. Without `--id` a new bounty is funded. A commit of the same solution sends nothing
when the first one landed.

## `e2e` on devnet

`e2e --asset sol|spl-token|token-2022` runs create, two commits at once, two reveals at once, close,
and the return of the solvers' SOL. With `--scheme 1` it runs proof mode instead: create (expiry in
an hour and 30 seconds), two solves at once, close, the recovery of both winner records' rent, and
the return of the solvers' SOL. `--scheme 5` does the same with proofs that are uploaded; the creator
then lends each solver wallet about 0.13 SOL more, and gets it back at the end. It runs only on devnet or on this computer.

1. Make a key file for the creator, outside the repository:
   `solana-keygen new -o ~/keys/e2e-creator.json`, and note its address
   (`solana-keygen pubkey ~/keys/e2e-creator.json`).
2. Fund it with devnet SOL, from https://faucet.solana.com or by a transfer. If it holds too little,
   `e2e` sends nothing and says how much is missing.
3. Run it once per asset:

   ```bash
   sudoku-bounty e2e --asset sol        --keypair ~/keys/e2e-creator.json
   sudoku-bounty e2e --asset spl-token  --keypair ~/keys/e2e-creator.json
   sudoku-bounty e2e --asset token-2022 --keypair ~/keys/e2e-creator.json
   ```

   `--commit-for` (at least 90s, the default) lengthens the commit window; `--dir DIR` sets the
   parent of the run's new directory (default `~/.sudoku-bounty/e2e`). Reveals stay open one hour.
   Add `--scheme 1` or `--scheme 5` to each for proof mode.

It prints the run's directory (solver key files, `solution.txt` and the stored solutions, all
private), the bounty's `id` and address, and each transaction as a `step`, its `signature` and an
explorer `link`, then `result: passed`. A run takes a few minutes: commits close after the commit
window, and reveals open a minute later. A proof-mode run takes seconds and also prints each
solver's `proving_time`. With `--scheme 5` it sends about 50 more transactions for each solver, which
took under two minutes on devnet.

The id and the bounty's address are printed before the create is signed. When a step fails, it
prints the signatures so far and the `sudoku-bounty` commands that finish the run (real paths and
addresses, comments and times on lines of their own; an endpoint that came from `--url` is not
printed, only named), and a `solana transfer --url ... ALL` for the SOL in each solver wallet. When
the outcome of the create is unknown, `status` comes first. If someone else's
commit took a place before a solver's, the run stops after the reveals and says from when the
claims and the close are open. In proof mode the commands are `solve`, `close` and `recover-rent`,
with the expiry until which the bounty takes proofs. With `--scheme 5` there is also a `recover-rent`
for each solver that has not won, in case its proof upload is still open.

On chain, a SOL run leaves only its transactions: the bounty is closed and the solver wallets are
emptied. A token run also leaves the test mint, the creator's token account and the solvers' token
accounts (each solver holds its 1 token), whose rent is not returned.

Cost, measured on LiteSVM with the program built from this repository (a devnet run can differ
with the priority fees and the cluster's rent):

| Asset | Spent by the creator |
| --- | --- |
| `sol` | 0.000050037 SOL |
| `spl-token` | 0.002864276 SOL |
| `token-2022` | 0.002902934 SOL |

With `--scheme 1`, measured on a local validator (`solana-test-validator`) with the devnet build of
the program:

| Asset | Spent by the creator |
| --- | --- |
| `sol` | 0.000050254 SOL |
| `spl-token` | 0.007639839 SOL |
| `token-2022` | 0.007744388 SOL |

With `--scheme 5`, measured on LiteSVM with the devnet build of the program. The fees of a run vary a
little with the size of its two proofs:

| Asset | Spent by the creator |
| --- | --- |
| `sol` | 0.000546336 SOL |
| `spl-token` | 0.003360583 SOL |
| `token-2022` | 0.003394226 SOL |

A token run's figure includes the rent of the test mint and of the creator's and the solvers'
token accounts, which stay open.
