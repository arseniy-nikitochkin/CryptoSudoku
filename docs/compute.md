# Compute units and transaction size

Measured 2026-12-29 with Mollusk 0.16.4 and its bencher, on `target/deploy/sudoku_bounty.so`
(sha256 `0971ced5...74555073`, built with `cargo build-sbf --tools-version v1.57`, Agave 4.4.2).
Every row is one instruction run on a success-path fixture; the bench asserts that it
succeeds. The token rows load the real SPL Token, Token-2022 and Associated Token
Account programs. Reproduce with `cargo bench -p sudoku-bounty --bench compute`
(`target/benches/compute_units.md` has every row; `target/benches/compute_analysis.md` has the
scans, the stage breakdown, the search slopes and the LiteSVM cross-check) and
`cargo test -p sudoku-bounty --test tx_size -- --nocapture` (the sizes).

## How to read the figures

- **Units of the instruction.** A transaction also pays 150 units for each compute-budget
  instruction. SetComputeUnitLimit plus SetComputeUnitPrice add 300 (a reveal measured at
  4,293 is 4,593 in a transaction that carries the pair; checked in LiteSVM).
- **Address searches.** Every figure is given with each searched address at bump 255, the
  first candidate. Each lower bump adds one candidate per step (section "Address
  searches"). A client that derives the address knows its bump and can add the exact
  amount.
- **Token accounts.** The Token-2022 vaults and token accounts in the rows carry
  `ImmutableOwner`, as the accounts Token-2022 and the associated token account program
  create do. "All extensions" is a Token-2022 mint with the nine extensions of spec 5.6 that are
  allowed, each with a zero-filled value.
- **Runtimes.** The same operations run in LiteSVM with the real programs give the same
  units: reveal 4,293 and 4,771, claim_sol 904 and 1,183, close_bounty_token
  (refund and close) 3,573 for SPL Token. The Token-2022 closes are 127 lower there (6,850
  and 9,391) because that fixture's creator token account has no `ImmutableOwner`; the
  Mollusk rows below are the higher figures.

## Summary: the worst case of each instruction

Largest figure of the sections below, per instruction. The SDK's limit for an instruction
is its worst case plus the searches (section "Address searches") plus 10%.

| Instruction | Worst case measured | Where |
| --- | ---: | --- |
| create_bounty_sol | 27,480 | 16x16 |
| create_bounty_token | 53,549 | 16x16, Token-2022 with all extensions |
| commit | 4,623 | first commit, lamports at the address below the rent |
| reveal | 43,023 | 16x16, list of 32, the costliest position found |
| claim_sol | 1,183 | last of 32 |
| claim_token | 7,646 | last of 32, sent by another, Token-2022 with all extensions |
| close_bounty_sol | 683 | refund and close |
| close_bounty_token | 15,427 | refund, sweep a leftover and close, Token-2022 with all extensions |
| close_submission | 1,027 | Verified, list of 32 |
| ATA create idempotent | 19,436 | new, Token-2022 with all extensions |

All of them are far below the 200,000 default limit. A whole transaction adds its parts:
reveal (16x16, full list, 43,023), claim_token (7,646) and a new associated token account
(19,436) for a Token-2022 mint with all extensions is 70,105, plus 300 for the
compute-budget pair.

## create_bounty_sol and create_bounty_token

Bounty address and vault at bump 255. The board size matters; the list is empty.

| Instruction | 4x4 | 9x9 | 16x16 |
| --- | ---: | ---: | ---: |
| create_bounty_sol | 5,000 | 11,175 | 27,480 |
| create_bounty_token, SPL Token | 20,490 | 26,665 | 42,970 |
| create_bounty_token, Token-2022 | 25,288 | 31,463 | 47,768 |
| create_bounty_token, Token-2022 with all extensions | 31,069 | 37,244 | 53,549 |

The vault already at its address (4x4): SPL Token 11,402, Token-2022 13,391, Token-2022
with all extensions 16,089. The program still derives the vault address, checks it and
calls the idempotent create instruction.

## commit and close_submission

| Case | Units |
| --- | ---: |
| commit, first, nothing at the submission address | 2,348 |
| commit, first, lamports at the address cover the rent | 3,459 |
| commit, first, lamports at the address below the rent | 4,623 |
| commit, replacement | 1,057 |
| close_submission, Committed | 448 |
| close_submission, no Bounty at the address | 452 |
| close_submission, Bounty of another instance (`created_slot` differs) | 719 |
| close_submission, Verified, seq not in a list of 32 (reads the list) | 1,027 |

`commit` does not depend on the board size. The last case of `close_submission` costs the
same for every gap in a list of 32 (all 32 gaps measured: 1,027 each).

## reveal with a list of 32

`max_winners = 32`; "before" is the number of entries already in the list. The solver's
`seq` is the one named. The submission and bounty addresses are checked with the stored
bump, so `reveal` makes no search.

| Position | 4x4 | 9x9 | 16x16 |
| --- | ---: | ---: | ---: |
| empty list | 3,694 | 14,038 | 41,892 |
| 31 before, inserted at the front | 4,293 | 14,637 | 42,491 |
| 31 before, in the middle | 4,548 | 14,892 | 42,746 |
| 31 before, at the end | 4,771 | 15,115 | 42,969 |
| 31 before, costliest position found | 4,786 | 15,130 | 42,984 |
| 32 before (full), at the front, drops the last | 4,315 | 14,659 | 42,513 |
| 32 before (full), in the middle, drops the last | 4,570 | 14,914 | 42,768 |
| 32 before (full), costliest position found | 4,825 | 15,169 | 43,023 |

On a token bounty the same reveal costs the same (4x4, 31 before, front: 4,293).

**How the worst case was found.** The cost depends on the position in a way that is not
monotonic. The bench ran every position of a 4x4 and of a 16x16 board: the 31 gaps of a
list of 31 entries (the new seq is 2k+1 between the entries 2k and 2k+2, and the end) and
the 31 gaps of a full list. The costliest is gap 28 for a list of 31 (4,786 on 4x4) and gap 29 for a
full list (4,825); the cheapest is 4,310 and 4,332. The spread is under 500 units on any
board, and the rows above carry the maximum.

**Which check costs the most.** From runs that fail on purpose, after each stage (these are
diagnostics, not rows):

| Board | Fails at the length | Fails at the commitment | Fails at the board check | Succeeds, empty list |
| --- | ---: | ---: | ---: | ---: |
| 4x4 | 829 | 996 | 3,568 | 3,694 |
| 9x9 | 829 | 1,026 | 13,808 | 14,038 |
| 16x16 | 829 | 1,114 | 41,766 | 41,892 |

The hash of the solution costs 167, 197 and 285. The check of the board is the cost: 2,698,
13,012 and 40,778 of the total. The list insertion adds at most 1,131 on any board. A
successful reveal must run the whole board check, so it is the dearest run of the
instruction.

## claim_sol and claim_token

A full list of 32 (`max_winners = 32`); the position is that of the claimed `seq`. The board
size does not matter. `claim_sol` takes no signer, so "by the solver" and "by someone else"
are the same transaction as far as the program goes; all 32 positions measured, the cost
grows by about 9 units per position.

| Instruction | First of 32 | Last of 32 |
| --- | ---: | ---: |
| claim_sol | 904 | 1,183 |

`claim_token`: "signs" is a solver that signs (any token account of the solver), "other"
is a claim sent by someone else, so the destination must be the solver's associated token
account and the program derives it (a search, here at bump 255).

| Mint | First, signs | First, other | Last, signs | Last, other |
| --- | ---: | ---: | ---: | ---: |
| SPL Token | 2,486 | 2,892 | 2,765 | 3,171 |
| Token-2022 | 4,420 | 4,826 | 4,699 | 5,105 |
| Token-2022 with all extensions | 6,961 | 7,367 | 7,240 | 7,646 |

## close_bounty_sol and close_bounty_token

The four forms: "refund and close" is a bounty whose last payout was claimed and whose vault
holds exactly the unwon prizes; "sweep" is the same with another prize's worth left in the
vault (a donation), which makes a second transfer; "refund only" leaves a winner unpaid, so
only the refund moves and the accounts stay open; "close only" has nothing to refund (and
transfers nothing, so the mint is not read). A list of 31 winners of 32 costs the same as
a list of one: the instruction reads the length only.

| Form | SOL | SPL Token | Token-2022 | Token-2022, all extensions |
| --- | ---: | ---: | ---: | ---: |
| refund and close | 683 | 3,573 | 6,977 | 9,518 |
| refund, sweep a leftover and close | - | 5,005 | 10,345 | 15,427 |
| refund only | 637 | 2,219 | 4,153 | 6,694 |
| close only | 667 | 2,148 | 3,616 | 3,616 |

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
| the Bounty address, in the program | 351 (create_bounty_sol, create_bounty_token) |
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

| Instruction | 4x4 | 9x9 | 16x16 | 2026-12-21 |
| --- | ---: | ---: | ---: | --- |
| create_bounty_sol | 5,000 | 11,175 | 27,480 | 4,980 / 11,155 / 27,460 |
| create_bounty_token | 20,490 | 26,665 | 42,970 | 20,811 / 26,986 / 43,291 |
| commit | 2,348 | 2,348 | 2,348 | 2,722 |
| reveal | 3,694 | 14,038 | 41,892 | 3,672 / 14,016 / 41,870 |
| claim_sol | 903 | 903 | 903 | 869 |
| claim_token (unsigned, solver's token account, bump 251) | 4,340 | 4,340 | 4,340 | 4,551 |
| close_bounty_sol | 683 | 683 | 683 | 640 |
| close_bounty_token (refund, sweep and close) | 5,005 | 5,005 | 5,005 | 5,189 |
| close_submission | 448 | 448 | 448 | 416 |

`create_bounty_token` is 321 lower and `commit` 374 lower than on 2026-12-21: the addresses
searched in those fixtures now have bump 255, where the earlier figures imply 254 (one
candidate). The other differences come from the checked account handles (below).
The bump of every searched address of a legacy row is listed in the analysis file. The
old "close_bounty_token (refund and close)" row was a refund plus the sweep of a leftover
prize, so it is the "sweep" row above; the plain refund and close is 3,573 for SPL Token.

New in this report: lists of 32 (reveal, claim_sol, claim_token, close_submission), the two
Token-2022 kinds, every form of the closes, the first commit with lamports at the address and
the replacement, the associated token account create, and the search slopes. Rows that
earlier figures understated: reveal with a full list (up to 43,023 on 16x16, not 41,892),
claim_sol at the end of the list (1,183, not 903), claim_token with Token-2022
(5,105 and 7,646, not 4,340) and the refund and close with Token-2022 (6,977 and 9,518,
not 5,005).

## Change from the checked account handles

The program was refactored on 2026-12-29 so that accounts are read through checked handles
(`program/src/state/account.rs`). The same fixtures, measured on the build before it
(sha256 `0b834ec9...f156c36d`, 2026-12-28) and after:

| Row | Before | After | Change |
| --- | ---: | ---: | ---: |
| create_bounty_sol 4x4 | 4,980 | 5,000 | +20 |
| create_bounty_token 4x4, SPL Token | 20,454 | 20,481 | +27 |
| commit, first | 2,366 | 2,348 | -18 |
| commit, replacement | 1,041 | 1,057 | +16 |
| reveal 4x4, empty list | 3,672 | 3,694 | +22 |
| reveal 16x16, costliest | 43,001 | 43,023 | +22 |
| claim_sol | 870 | 904 | +34 |
| claim_token, SPL Token, first, sent by another | 3,103 | 2,904 | -199 |
| claim_token, Token-2022 with all extensions, last, sent by another | 7,861 | 7,661 | -200 |
| close_bounty_sol, refund and close | 640 | 683 | +43 |
| close_bounty_token, SPL Token, refund and close | 3,769 | 3,587 | -182 |
| close_bounty_token, Token-2022 with all extensions, sweep | 15,616 | 15,444 | -172 |
| close_submission, Committed | 416 | 448 | +32 |
| close_submission, Verified, list of 32 | 987 | 1,027 | +40 |
| associated token account create (all rows) | unchanged | unchanged | 0 |

The token claims and closes are 170 to 200 units cheaper, the SOL instructions and `reveal`
20 to 45 dearer. The worst case of every instruction stays far below 200,000.

## Change from the token program handle

`token::borrow_owned` and the `TokenMint` constructors take a checked `TokenProgram` handle
instead of a raw account, and `TokenMint::for_closing_bounty` no longer compares the token
program id a second time. Same fixtures, measured on the build of the section above
(figures as in that section's "After" column) and on the build named at the top:

| Row | Before | After | Change |
| --- | ---: | ---: | ---: |
| create_bounty_token 4x4, SPL Token | 20,481 | 20,490 | +9 |
| create_bounty_token 4x4, Token-2022 (and with all extensions) | 25,280 | 25,288 | +8 |
| claim_token, SPL Token, first, sent by another | 2,904 | 2,892 | -12 |
| claim_token, SPL Token, first, solver signs | 2,497 | 2,486 | -11 |
| claim_token, Token-2022 (all four columns, both mints) | 4,434 / 6,975 | 4,420 / 6,961 | -14 (-15 sent by another) |
| close_bounty_token, SPL Token, refund and close | 3,587 | 3,573 | -14 |
| close_bounty_token, Token-2022, refund and close | 6,994 | 6,977 | -17 |
| close_bounty_token, Token-2022 with all extensions, sweep | 15,444 | 15,427 | -17 |
| create_bounty_sol, commit, reveal, claim_sol, close_bounty_sol, close_submission, associated token account create | | | 0 |

Every row of the token claims and closes moved by 11 to 17 units down, every
`create_bounty_token` row by 8 or 9 up. Nothing else moved. The transaction sizes are unchanged.

## Proof mode (spec 15)

Measured 2026-12-31 with the same Mollusk bencher. `submit_proof_*` and the mode 1 rows run on
`target/deploy-devnet/sudoku_bounty.so`, the build with `devnet-test-keys` (sha256 `5e63255b...`,
`cargo build-sbf --manifest-path program/Cargo.toml --tools-version v1.57 --features devnet-test-keys
--sbf-out-dir target/deploy-devnet`), the only build that has a key. The default build refuses
every `submit_proof_*` with `UnsupportedScheme` before it reaches the proof. The proofs are
real: made by the prover of `circuits/arkworks` under the keys of spec 15.6, and the bench asserts
that every row succeeds. This build is the one with the PLONK verifier (scheme 4, below). Its
Groth16 rows are 22 units above those of the build of 2026-12-30 (the curve operations moved to a
module of their own); the three tables of this section that carry them are the new figures. The solver's winner record address is at bump 255 in the rows unless
a row says otherwise. Reproduce with `cargo bench -p sudoku-bounty --bench compute` (second pass:
`target/benches/proof/compute_units.md`).

### submit_proof_sol and submit_proof_token

A bounty with `max_winners` 2 and no winner yet, unless stated; the "last of 32 slots" row is a
bounty of 32 with 31 won. The winner record is created in the instruction.

| Instruction | 4x4 | 9x9 | 16x16 |
| --- | ---: | ---: | ---: |
| submit_proof_sol | 90,191 | 100,437 | 131,050 |
| submit_proof_token, SPL Token | 91,766 | 102,012 | 132,625 |
| submit_proof_token, Token-2022 | 93,700 | 103,946 | 134,559 |
| submit_proof_token, Token-2022 with all extensions | 96,241 | 106,487 | 137,100 |

The cost is the verifier: the instruction without it is about 3,000 units on SOL, and the
number of public inputs (3, 5 and 11 for the three boards) sets the rest. Measured alone, in the
test program of `program/tests/verifier-harness` (the same source file, called with a ready key,
inputs and proof), the verifier costs 87,207 units for 4x4, 97,019 for 9x9 and 126,455 for
16x16. The worst case of the instruction, 137,100, is under the 200,000 default limit by 63,000.
A transaction that carries the compute-budget pair adds 300.

The rows above use proofs of scheme 1. The three schemes share the verifier and the number of
public inputs. The same instruction with the committed proofs of schemes 2 and 3
(`circuits/vectors/proofs-scheme-2.json` and `-3.json`), measured by the same bench
(`cargo bench -p sudoku-bounty --bench compute`, rows "submit_proof_sol ..., scheme N"), with the
creator found by a counting search so that the winner record's address, which depends on the fixed
solver of the vector and on the bounty's address, is at bump 255 like every other row:

| submit_proof_sol | 4x4 | 9x9 | 16x16 |
| --- | ---: | ---: | ---: |
| scheme 1 (arkworks) | 90,191 | 100,437 | 131,050 |
| scheme 2 (gnark) | 90,192 | 100,438 | 131,051 |
| scheme 3 (Circom) | 90,190 | 100,436 | 131,049 |
| scheme 4 (PLONK, gnark) | 382,487 | 409,138 | none |

Schemes 1 to 3 differ by 2 units at most. Scheme 4 is the subject of the next section.

| Case (submit_proof_sol, 4x4) | Units |
| --- | ---: |
| first winner, nothing at the record address | 90,191 |
| last of 32 slots | 90,191 |
| lamports already at the record address, covering the rent | 91,302 |
| lamports already at the record address, below the rent | 92,466 |

### The PLONK scheme (scheme 4)

The same instructions with the committed proofs of `circuits/vectors/proofs-scheme-4.json` (624
bytes, spec 15.16), on the same build, by the same bench (rows "..., scheme 4"). The winner record
is at bump 255, found by a counting search as for schemes 2 and 3. There is no 16x16 row: the
scheme has no key for that board.

| Instruction | 4x4 | 9x9 |
| --- | ---: | ---: |
| submit_proof_sol | 382,487 | 409,138 |
| submit_proof_token, SPL Token | 384,062 | 410,713 |
| submit_proof_token, Token-2022 | 385,996 | 412,647 |
| submit_proof_token, Token-2022 with all extensions | 388,537 | 415,188 |

The instruction is 4.2 and 4.1 times the cost of Groth16's, above the default limit of
200,000 units by about 182,000 and 209,000, and under the 1,400,000 of a transaction by about a million.
The cost varies with the proof, because of the inversions of the field arithmetic: in the harness
the three 4x4 proofs cost 376,182, 376,859 and 379,521 and the three 9x9 proofs 405,565, 405,738 and
407,440. The rows of the table are for the `valid` proof of each size, which is not the cheapest: it is the dearest
of the three 4x4 proofs (379,521), and the middle one of the 9x9 (405,738). The dearest instruction measured is
therefore Token-2022 with all extensions on the 4x4 `valid` proof, 388,537, and, for 9x9, the `valid_b` proof
with the same extensions, about 416,890 (the harness's 407,440 plus the 9,450 the instruction adds around the
verifier for that row). Six proofs are all that were measured.
The SDK sets the limit per scheme (spec 15.16). The verifier alone, in `program/tests/verifier-harness`
with the real syscalls and a ready key, costs 379,521 units for the 4x4 `valid` proof and 405,738 for the 9x9 one
(`cargo test -p sudoku-bounty --test plonk_verifier -- --nocapture`, "compute units" lines), within 1 percent of
the 378,000 and 405,000 that the first steps of 15.16 give. The difference between the instruction and the
verifier for the same proof is 2,966 on SOL 4x4 (382,487 against 379,521) and 3,400 on SOL 9x9 (409,138 against
405,738): the instruction around the verifier (about 3,000 on Groth16) and the harness's own reading of key and
inputs, not split further.

A proof refused early costs what has run by then. Measured in the same harness for the 4x4 key:

| Refused at | Units |
| --- | ---: |
| step 2, any wrong length | 4,725 |
| step 3, a point at infinity: the flags are read before any decompression | 4,751 |
| step 3, the first point does not decompress | 7,080 |
| step 4, a value not below the prime, `l` first to `zw` last, after nine decompressions | 24,766 to 32,303 |
| step 5, `zeta` equal to a point of the public inputs | under half of a valid proof (tested) |
| step 5, a public input not below the prime | 141,631 (4x4), under half of a valid proof (tested) |
| step 9, a proof that does not hold | the cost of a valid proof, 376,000 to 380,000 |

### create_bounty with mode 1

The same instruction as in the first table, with `mode = 1` and `commit_deadline = 0`. The Bounty address,
and the vault for token bounties, are at bump 255. Schemes 1 to 3 cost the same; scheme 4 adds the
reading of its key.

| Instruction | 4x4 | 9x9 | 16x16 |
| --- | ---: | ---: | ---: |
| create_bounty_sol, mode 1 | 5,027 | 11,204 | 27,510 |
| create_bounty_token, mode 1, SPL Token | 20,518 | - | 43,001 |
| create_bounty_token, mode 1, Token-2022 | 25,316 | - | 47,799 |
| create_bounty_token, mode 1, Token-2022 with all extensions | 31,097 | - | 53,580 |

Scheme 4 (PLONK), which has no 16x16 key (measured 2026-12-31 by the same bench, rows "..., scheme 4"):

| Instruction | 4x4 | 9x9 |
| --- | ---: | ---: |
| create_bounty_sol, mode 1, scheme 4 | 9,603 | 15,778 |
| create_bounty_token, mode 1, scheme 4, SPL Token | 25,094 | 31,269 |
| create_bounty_token, mode 1, scheme 4, Token-2022 | 29,892 | 36,067 |
| create_bounty_token, mode 1, scheme 4, Token-2022 with all extensions | 35,673 | 41,848 |

A create of scheme 4 costs 4,574 to 4,576 units more than one of scheme 1 on the same board and
asset, because the program reads the scheme's key and converts its numbers. The SDKs add 4,700. The
rows of scheme 1 are 28 to 31 units above those of the earlier build (4,999, 11,174 and 27,479 for
SOL); the build with the PLONK verifier is larger. The 9x9 token rows of scheme 1 were not run.

### close_winner_record and close_bounty with mode 1

| Instruction | Units |
| --- | ---: |
| close_winner_record, no Bounty at the address | 431 |
| close_winner_record, Bounty of another instance at the address | 699 |
| close_bounty_sol, mode 1, 2 of 3 won, refund and close | 684 |
| close_bounty_sol, mode 1, 2 of 2 won, close at once | 671 |
| close_bounty_token, mode 1, SPL Token, 2 of 3 won, refund and close | 3,574 |
| close_bounty_token, mode 1, Token-2022, refund and close | 6,978 |
| close_bounty_token, mode 1, Token-2022 with all extensions, refund and close | 9,519 |

The close of a mode 1 bounty costs what the close of a mode 0 bounty does (684, 3,574,
6,978 and 9,519 in the table above).

### The largest proof transactions

Legacy transactions with the compute-budget pair, as in "Serialized transaction size" below. Limit
1,232 bytes. The proof is 192 bytes.

| Transaction | Accounts | Bytes | Margin |
| --- | ---: | ---: | ---: |
| submit_proof_sol | 6 | 519 | 713 |
| submit_proof_token + create solver ATA (SPL Token, Token-2022, Token-2022 with all extensions) | 11 | 693 | 539 |
| the same with a separate fee payer | 12 | 789 | 443 |
| submit_proof_sol, PLONK (624 bytes) | 6 | 951 | 281 |
| submit_proof_token + create solver ATA, PLONK | 11 | 1,125 | 107 |
| the same with a separate fee payer | 12 | 1,221 | 11 |
| close_winner_record | 5 | 289 | 943 |
| create_bounty_sol, 16x16, mode 1 | 5 | 587 | 645 |
| create_bounty_token, 16x16, mode 1 (all three kinds) | 10 | 752 | 480 |

A transaction with the proof, the solver's token account creation and the compute-budget pair fits
with 443 bytes to spare. With a PLONK proof, 432 bytes longer, the largest transaction leaves 11:
a proof 12 bytes longer would not fit (`tx_size`, "the largest PLONK transactions"). A key does not travel in a transaction: it is compiled into the program.

### Phase 1 rows on the build of this report

The program changed for proof mode, and the phase 1 rows were measured again on the default build
(sha256 `f7a2a63b...`). Every row is 0 to 3 units above the figure of 2026-12-29, and the 0 to
1 unit steps of the tables above come from that. The tables above keep the figures of 2026-12-29.
Re-measured: create_bounty_sol 4,999 / 11,174 / 27,479, create_bounty_token (SPL Token) 20,490 /
26,665 / 42,970, commit 2,349, reveal 3,694 / 14,038 / 41,892, claim_sol 905,
claim_token (SPL Token, first, solver signs) 2,489, close_bounty_sol 684, close_bounty_token (SPL
Token, refund, sweep and close) 5,006, close_submission 449. The worst case of every phase 1
instruction is unchanged within 3 units.

## The proof upload (spec 15.17)

Measured 2027-01-01 with the same Mollusk bencher, on the build with `devnet-test-keys`
(`target/deploy-devnet/sudoku_bounty.so`, 199,064 bytes, sha256 `29a06a93...`) that carries the STARK
scheme and the five upload instructions. The default build (`target/deploy/sudoku_bounty.so`) is
174,608 bytes (sha256 `498c629c...`). The compute limit of the runs is 1,400,000. The
upload's address, searched by `resize_proof_upload`, and the winner record's address, searched by
`submit_uploaded_*`, are at bump 255 in every row; `write_proof_upload` and `close_proof_upload`
read the bump the account stores and search nothing. Rows are named as in
`target/benches/proof/compute_units.md`. The proofs of schemes 1 to 4 are those of the earlier
sections, and the STARK proof is a real 4x4 proof of about 47 KB, made by `sudoku-circuit-plonky3`.

| Instruction | Case | Units |
| --- | --- | ---: |
| resize_proof_upload | create, 0 bytes of proof | 1,910 |
| resize_proof_upload | create, 10,240 bytes in all | 1,911 |
| resize_proof_upload | grow by 10,240 bytes | 2,025 |
| resize_proof_upload | last growth, to 48,660 bytes of proof | 2,138 |
| resize_proof_upload | cut from 48,660 to 100 bytes | 625 |
| resize_proof_upload | same length | 613 |
| write_proof_upload | 100 bytes into 10,240 | 373 |
| write_proof_upload | 967 bytes into 10,240 | 373 |
| write_proof_upload | 967 bytes at the end of 48,660 | 373 |
| close_proof_upload | no proof | 374 |
| close_proof_upload | 48,660 bytes of proof | 374 |

The cost of a write and a close does not depend on the length. A creation costs about 1,300
units more than a cut or a repeat of the same length: the address search at bump 255 and the
account creation.

| Instruction | 4x4 | 9x9 | 16x16 |
| --- | ---: | ---: | ---: |
| submit_uploaded_proof_sol, scheme 1 | 90,491 | 100,737 | 131,349 |
| submit_uploaded_proof_sol, scheme 2 | 90,491 | 100,737 | 131,351 |
| submit_uploaded_proof_sol, scheme 3 | 90,491 | 100,737 | 131,350 |
| submit_uploaded_proof_sol, scheme 4 (PLONK) | 382,788 | 409,439 | none |
| submit_uploaded_proof_sol, scheme 5 (STARK) | 508,802 | none | none |

| Instruction | Scheme 1, 4x4 | Scheme 5, 4x4 |
| --- | ---: | ---: |
| submit_uploaded_proof_token, SPL Token | 92,100 | 510,411 |
| submit_uploaded_proof_token, Token-2022 | 94,034 | 512,345 |
| submit_uploaded_proof_token, Token-2022 with all extensions | 96,575 | 514,886 |

The scheme 5 rows are of one proof. The bench makes a new one each time, and the cost depends on it: four
runs gave 508,802 to 520,183 for SOL, and up to 526,267 for Token-2022 with all extensions. On devnet
`submit_uploaded_proof_sol` took 515,370 and 518,502 for two proofs (`docs/devnet.md`). So two
runs cannot be compared to see what a change of the program costs for this scheme, and a compute limit
needs that margin.

A submit through an upload costs about 280 units more than the same submit with the proof in
the instruction data (90,215 against 90,491 for SOL 4x4): the upload's address is derived and
checked, and the proof is read from the account. A STARK submit leaves about 870,000 of the
1,400,000 units of a transaction. The SDK sets the limit for it (spec 15.17).

The STARK verifier alone, in the test program of spec 15.13 (`program/tests/stark_harness.rs`), takes
491,995 to 519,443 units over 20 proofs. Its field multiplications are not checked for overflow (spec
15.17). With the check, `submit_uploaded_proof_sol` ran out of the 1,400,000 units; in an
experimental build without any overflow check it took 359,120.

Every row of the earlier sections was measured again on the same build. Each is a few units
above the figure of its section, because the program grew: on the default build 3 to 15 units
(create_bounty_sol 4x4 5,005, reveal 16x16 41,898, claim_sol last of 32 1,190, claim_token
last of 32 7,662 at the worst case, close_bounty_sol 687, close_submission 1,033), and on the
devnet build 3 to 13 units for the creates and closes, 24 units for `submit_proof_sol` (4x4
90,215, 9x9 100,461, 16x16 131,073; scheme 4, 4x4 382,512) and 57 for `submit_proof_token` (SPL
Token 4x4 91,823; scheme 4 4x4 384,120). The worst cases of the summary table move by the
same amounts (create_bounty_sol 27,485, create_bounty_token 53,564, commit 4,631, reveal 43,029,
claim_token 7,662, close_bounty_sol 687, close_bounty_token 15,438). The tables above keep the
figures of their dates. No test asserts a compute figure (the tests print them), so no pinned
figure in a test changed.

### The largest upload transactions

Legacy transactions, as in "Serialized transaction size". Limit 1,232 bytes
(`cargo test -p sudoku-bounty --test tx_size -- --nocapture`, lines `TXSIZE`).

| Transaction | Accounts | Bytes | Margin |
| --- | ---: | ---: | ---: |
| resize_proof_upload, five in one transaction (to 48,660 bytes of proof), with the budget pair | 6 | 374 | 858 |
| the same with a separate fee payer | 7 | 470 | 762 |
| close_proof_upload | 4 | 256 | 976 |
| submit_uploaded_proof_sol | 7 | 355 | 877 |
| submit_uploaded_proof_token + create solver ATA (all three accepted kinds) | 12 | 529 | 703 |
| the same with a separate fee payer | 13 | 625 | 607 |

The longest chunk of one `write_proof_upload`, found by search against the serialized size:

| Write transaction | Longest chunk |
| --- | ---: |
| the solver pays, no budget pair | 1,019 |
| the solver pays, with the budget pair | 967 |
| a separate fee payer, no budget pair | 923 |
| a separate fee payer, with the budget pair | 871 |

A chunk one byte longer does not fit, in each of the four. The largest proof, 48,660 bytes (an account of 48,728 with the header), takes
51 writes of 967 bytes (or 56 of 871) and five resizes, which can share transactions with the
writes.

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
