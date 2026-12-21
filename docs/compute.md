# Compute units and transaction size

Measured 2026-12-21 with Mollusk 0.16.4 and its bencher, on the program built with
`cargo build-sbf --tools-version v1.57` (Agave 4.4.2). Each row runs one instruction
on a success-path fixture; the token rows load the real SPL Token and Token-2022
programs and the Associated Token Account program. Addresses are fixed across board
sizes, because the cost of the PDA bump search depends on the address. Reproduce with
`cargo bench -p sudoku-bounty --bench compute` (the table is written to
`target/benches/compute_units.md`) and
`cargo test -p sudoku-bounty --test tx_size -- --nocapture` (the sizes).

## Compute units per instruction and board size

| Instruction | 4x4 | 9x9 | 16x16 |
| --- | ---: | ---: | ---: |
| create_bounty_sol | 4,980 | 11,155 | 27,460 |
| create_bounty_token | 20,811 | 26,986 | 43,291 |
| commit | 2,722 | 2,722 | 2,722 |
| reveal | 3,672 | 14,016 | 41,870 |
| claim_sol | 869 | 869 | 869 |
| claim_token (unsigned, to the solver's ATA) | 4,551 | 4,551 | 4,551 |
| close_bounty_sol | 640 | 640 | 640 |
| close_bounty_token (refund and close) | 5,189 | 5,189 | 5,189 |
| close_submission | 416 | 416 | 416 |

The largest single instruction is `create_bounty_token` on a 16x16 board at 43,291,
below the 200,000 default per-instruction limit.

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
