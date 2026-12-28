# Compute units and transaction size

Measured 2026-12-28 with Mollusk 0.16.4 and its bencher, on `target/deploy/sudoku_bounty.so`
(sha256 `0b834ec9...f156c36d`, built with `cargo build-sbf --tools-version v1.57`, Agave 4.4.2).
Every row is one instruction run on a success-path fixture; the bench asserts that it
succeeds. The token rows load the real SPL Token, Token-2022 and Associated Token
Account programs. Reproduce with `cargo bench -p sudoku-bounty --bench compute`
(`target/benches/compute_units.md` has every row; `target/benches/compute_analysis.md` has the
scans, the stage breakdown, the search slopes and the LiteSVM cross-check) and
`cargo test -p sudoku-bounty --test tx_size -- --nocapture` (the sizes).

## How to read the figures

- **Units of the instruction.** A transaction also pays 150 units for each compute-budget
  instruction. SetComputeUnitLimit plus SetComputeUnitPrice add 300 (a reveal measured at
  4,271 is 4,571 in a transaction that carries the pair; checked in LiteSVM).
- **Address searches.** Every figure is given with each searched address at bump 255, the
  first candidate. Each lower bump adds one candidate per step (section "Address
  searches"). A client that derives the address knows its bump and can add the exact
  amount.
- **Token accounts.** The Token-2022 vaults and token accounts in the rows carry
  `ImmutableOwner`, as the accounts Token-2022 and the associated token account program
  create do. "All extensions" is a Token-2022 mint with the nine extensions of spec 5.6 that are
  allowed, each with a zero-filled value.
- **Runtimes.** The same operations run in LiteSVM with the real programs give the same
  units: reveal 4,271 and 4,749, claim_sol 870 and 1,149, close_bounty_token
  (refund and close) 3,769 for SPL Token. The Token-2022 closes are 127 lower there (7,050
  and 9,591) because that fixture's creator token account has no `ImmutableOwner`; the
  Mollusk rows below are the higher figures.

## Summary: the worst case of each instruction

Largest figure of the sections below, per instruction. The SDK's limit for an instruction
is its worst case plus the searches (section "Address searches") plus 10%.

| Instruction | Worst case measured | Where |
| --- | ---: | --- |
| create_bounty_sol | 27,460 | 16x16 |
| create_bounty_token | 53,514 | 16x16, Token-2022 with all extensions |
| commit | 4,641 | first commit, lamports at the address below the rent |
| reveal | 43,001 | 16x16, list of 32, the costliest position found |
| claim_sol | 1,149 | last of 32 |
| claim_token | 7,861 | last of 32, sent by another, Token-2022 with all extensions |
| close_bounty_sol | 640 | refund and close |
| close_bounty_token | 15,616 | refund, sweep a leftover and close, Token-2022 with all extensions |
| close_submission | 987 | Verified, list of 32 |
| ATA create idempotent | 19,436 | new, Token-2022 with all extensions |

All of them are far below the 200,000 default limit. A whole transaction adds its parts:
reveal (16x16, full list, 43,001), claim_token (7,861) and a new associated token account
(19,436) for a Token-2022 mint with all extensions is 70,298, plus 300 for the
compute-budget pair.

## create_bounty_sol and create_bounty_token

Bounty address and vault at bump 255. The board size matters; the list is empty.

| Instruction | 4x4 | 9x9 | 16x16 |
| --- | ---: | ---: | ---: |
| create_bounty_sol | 4,980 | 11,155 | 27,460 |
| create_bounty_token, SPL Token | 20,454 | 26,629 | 42,934 |
| create_bounty_token, Token-2022 | 25,253 | 31,428 | 47,733 |
| create_bounty_token, Token-2022 with all extensions | 31,034 | 37,209 | 53,514 |

The vault already at its address (4x4): SPL Token 11,366, Token-2022 13,356, Token-2022
with all extensions 16,054. The program still derives the vault address, checks it and
calls the idempotent create instruction.

## commit and close_submission

| Case | Units |
| --- | ---: |
| commit, first, nothing at the submission address | 2,366 |
| commit, first, lamports at the address cover the rent | 3,478 |
| commit, first, lamports at the address below the rent | 4,641 |
| commit, replacement | 1,041 |
| close_submission, Committed | 416 |
| close_submission, no Bounty at the address | 419 |
| close_submission, Bounty of another instance (`created_slot` differs) | 681 |
| close_submission, Verified, seq not in a list of 32 (reads the list) | 987 |

`commit` does not depend on the board size. The last case of `close_submission` costs the
same for every gap in a list of 32 (all 32 gaps measured: 987 each).

## reveal with a list of 32

`max_winners = 32`; "before" is the number of entries already in the list. The solver's
`seq` is the one named. The submission and bounty addresses are checked with the stored
bump, so `reveal` makes no search.

| Position | 4x4 | 9x9 | 16x16 |
| --- | ---: | ---: | ---: |
| empty list | 3,672 | 14,016 | 41,870 |
| 31 before, inserted at the front | 4,271 | 14,615 | 42,469 |
| 31 before, in the middle | 4,526 | 14,870 | 42,724 |
| 31 before, at the end | 4,749 | 15,093 | 42,947 |
| 31 before, costliest position found | 4,764 | 15,108 | 42,962 |
| 32 before (full), at the front, drops the last | 4,293 | 14,637 | 42,491 |
| 32 before (full), in the middle, drops the last | 4,548 | 14,892 | 42,746 |
| 32 before (full), costliest position found | 4,803 | 15,147 | 43,001 |

On a token bounty the same reveal costs the same (4x4, 31 before, front: 4,271).

**How the worst case was found.** The cost depends on the position in a way that is not
monotonic. The bench ran every position of a 4x4 and of a 16x16 board: the 31 gaps of a
list of 31 entries (the new seq is 2k+1 between the entries 2k and 2k+2, and the end) and
the 31 gaps of a full list. The costliest is gap 28 for a list of 31 (4,764 on 4x4) and gap 29 for a
full list (4,803); the cheapest is 4,288 and 4,310. The spread is under 500 units on any
board, and the rows above carry the maximum.

**Which check costs the most.** From runs that fail on purpose, after each stage (these are
diagnostics, not rows):

| Board | Fails at the length | Fails at the commitment | Fails at the board check | Succeeds, empty list |
| --- | ---: | ---: | ---: | ---: |
| 4x4 | 807 | 971 | 3,546 | 3,672 |
| 9x9 | 807 | 1,001 | 13,786 | 14,016 |
| 16x16 | 807 | 1,089 | 41,744 | 41,870 |

The hash of the solution costs 164, 194 and 282. The check of the board is the cost: 2,701,
13,015 and 40,781 of the total. The list insertion adds at most 1,131 on any board. A
successful reveal must run the whole board check, so it is the dearest run of the
instruction.

## claim_sol and claim_token

A full list of 32 (`max_winners = 32`); the position is that of the claimed `seq`. The board
size does not matter. `claim_sol` takes no signer, so "by the solver" and "by someone else"
are the same transaction as far as the program goes; all 32 positions measured, the cost
grows by about 9 units per position.

| Instruction | First of 32 | Last of 32 |
| --- | ---: | ---: |
| claim_sol | 870 | 1,149 |

`claim_token`: "signs" is a solver that signs (any token account of the solver), "other"
is a claim sent by someone else, so the destination must be the solver's associated token
account and the program derives it (a search, here at bump 255).

| Mint | First, signs | First, other | Last, signs | Last, other |
| --- | ---: | ---: | ---: | ---: |
| SPL Token | 2,696 | 3,103 | 2,975 | 3,382 |
| Token-2022 | 4,634 | 5,041 | 4,913 | 5,320 |
| Token-2022 with all extensions | 7,175 | 7,582 | 7,454 | 7,861 |

## close_bounty_sol and close_bounty_token

The four forms: "refund and close" is a bounty whose last payout was claimed and whose vault
holds exactly the unwon prizes; "sweep" is the same with another prize's worth left in the
vault (a donation), which makes a second transfer; "refund only" leaves a winner unpaid, so
only the refund moves and the accounts stay open; "close only" has nothing to refund (and
transfers nothing, so the mint is not read). A list of 31 winners of 32 costs the same as
a list of one: the instruction reads the length only.

| Form | SOL | SPL Token | Token-2022 | Token-2022, all extensions |
| --- | ---: | ---: | ---: | ---: |
| refund and close | 640 | 3,769 | 7,177 | 9,718 |
| refund, sweep a leftover and close | - | 5,189 | 10,534 | 15,616 |
| refund only | 592 | 2,413 | 4,351 | 6,892 |
| close only | 625 | 2,360 | 3,831 | 3,831 |

## Associated token account, idempotent create

The instruction a client adds before a claim or a refund. Wallet address at bump 255.

| Mint | New | Already there |
| --- | ---: | ---: |
| SPL Token | 13,525 | 4,437 |
| Token-2022 | 16,353 | 4,456 |
| Token-2022 with all extensions | 19,436 | 4,456 |

## Address searches

Where a bump is searched for, the cost is the base of the row (bump 255) plus the cost of
each candidate before it. The program searches when it creates an account (it stores the
canonical bump) or must compute the associated token account of someone. Every other
check uses the stored bump and costs a fixed hash, already in the row.

| Instruction | Searches | Which addresses |
| --- | ---: | --- |
| create_bounty_sol | 1 | the Bounty |
| create_bounty_token | 3 | the Bounty; the vault, in the program; the vault, in the associated token account program |
| commit | 1 | the Submission |
| claim_token | 1, or 0 when the solver signs | the solver's associated token account |
| associated token account create | 1 | the account, in the associated token account program |
| reveal, claim_sol, close_bounty_sol, close_bounty_token, close_submission | 0 | |

One extra candidate (bump N means `255 - N` extra candidates; measured at 250, and at 253
for the first row):

| Search | Units per candidate |
| --- | ---: |
| the Bounty address, in the program | 352 (create_bounty_sol, create_bounty_token) |
| the Submission address, in the program | 356 (commit) |
| the solver's associated token account, in the program | 362 (claim_token) |
| an address, in the associated token account program | 1,500 |
| the vault in create_bounty_token (program and associated token account program) | 1,862 |

The probability of bump 255 - k is 2^-(k+1), so one address in two has bump 255, one in
four 254. The units to add to a row are `(255 - bump) x` the figure above, for each
searched address. The vault of `create_bounty_token` at bump 250 costs 9,311 more than at 255.
The associated token account create costs 7,500 more at bump 250, new or existing.

## What changed from the report of 2026-12-21

The rows named by instruction and board size alone (the "legacy" rows of the bench) are the
fixtures of the first report, unchanged: 0 or 1 entries in the winners list, SPL Token only.
Their figures now:

| Instruction | 4x4 | 9x9 | 16x16 | Before |
| --- | ---: | ---: | ---: | --- |
| create_bounty_sol | 4,980 | 11,155 | 27,460 | same |
| create_bounty_token | 20,454 | 26,629 | 42,934 | 20,811 / 26,986 / 43,291 |
| commit | 2,366 | 2,366 | 2,366 | 2,722 |
| reveal | 3,672 | 14,016 | 41,870 | same |
| claim_sol | 869 | 869 | 869 | same |
| claim_token (unsigned, solver's token account, bump 251) | 4,551 | 4,551 | 4,551 | same |
| close_bounty_sol | 640 | 640 | 640 | same |
| close_bounty_token (refund, sweep and close) | 5,189 | 5,189 | 5,189 | same |
| close_submission | 416 | 416 | 416 | same |

`create_bounty_token` is 357 lower and `commit` 356 lower: the addresses searched in
those fixtures now have bump 255, where the earlier figures imply 254 (one candidate).
The bump of every searched address of a legacy row is listed in the analysis file. The
old "close_bounty_token (refund and close)" row was a refund plus the sweep of a leftover
prize, so it is the "sweep" row above; the plain refund and close is 3,769 for SPL Token.

New in this report: lists of 32 (reveal, claim_sol, claim_token, close_submission), the two
Token-2022 kinds, every form of the closes, the first commit with lamports at the address and
the replacement, the associated token account create, and the search slopes. Rows that
earlier figures understated: reveal with a full list (up to 43,001 on 16x16, not 41,870),
claim_sol at the end of the list (1,149, not 869), claim_token with Token-2022
(5,320 and 7,861, not 4,551) and the refund and close with Token-2022 (7,177 and 9,718,
not 5,189).

## Not measured

- Mints whose extension data is not zero: the rows use zero-filled values of the right
  length. A `TokenMetadata` with long strings makes the mint larger, and the token programs
  read it on every transfer; no row has one.
- Token-2022 accounts with account extensions beyond `ImmutableOwner` (the program accepts
  none on a vault; a solver's or the creator's account may carry others).
- Instructions that fail. The rows are success paths, and the stage breakdown of `reveal`
  is the only data from failing runs.
- Units of anything outside the instruction: the loaded-accounts data size and the
  priority fee have their own limits.

## Serialized transaction size

Legacy transactions, one signature (two with a separate fee payer), preceded by the
compute-budget pair (SetComputeUnitLimit, SetComputeUnitPrice). Limit: 1,232 bytes.

| Transaction | Accounts | Bytes | Margin |
| --- | ---: | ---: | ---: |
| create_bounty_sol, 16x16, 32 winners | 5 | 587 | 645 |
| reveal + claim_sol, 16x16 | 5 | 557 | 675 |
| create_bounty_token, 16x16, 32 winners (SPL, Token-2022, Token-2022 with extensions) | 10 | 752 | 480 |
| reveal + claim_token + create solver ATA, 16x16 | 11 | 763 | 469 |
| the same with a separate fee payer | 12 | 859 | 373 |

Every listed transaction fits.
