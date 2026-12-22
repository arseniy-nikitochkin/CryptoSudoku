# Test coverage map

Method: 2026-12-21. Each item of `REVIEW.md` section 2 and each row of the threat model (spec 6) is mapped to the tests that attempt it. Test files are in `program/tests/` (`instructions.rs` and `token_instructions.rs` run single instructions in Mollusk; `flows.rs`, `token_flows.rs`, `attacks.rs` and `token_attacks.rs` run transactions in LiteSVM with the real token programs) and `crates/sudoku-core/tests/board_properties.rs`. A name ending in `*` stands for a group of tests with that prefix.

## REVIEW.md section 2

| Item | Tests |
| --- | --- |
| Signer | `instructions.rs`: `create_without_the_creator_signature_fails`, `commit_without_the_solver_signature_fails`, `reveal_without_the_solver_signature_fails`, `close_without_the_creator_signature_fails`, `close_by_someone_other_than_the_creator_fails`, `close_submission_without_the_solver_signature_fails`, `close_submission_by_someone_else_fails`. `token_instructions.rs`: `create_token_without_the_creator_signature_fails`, `close_token_without_the_creator_signature_fails`, `close_token_by_someone_other_than_the_creator_fails`, `claim_token_unsigned_to_an_account_that_is_not_the_associated_one_fails`. `claim_*` needs no signature by design: `claim_needs_no_signature_and_any_fee_payer_may_send_it` |
| Owner | `instructions.rs`: `*_rejects_a_bad_bounty_account`, `*_rejects_a_bad_submission_account`, `commit_over_an_address_with_data_not_owned_by_the_program_fails`, `close_submission_treats_a_bounty_address_owned_by_another_program_as_absent`. `token_instructions.rs`: `create_token_with_a_mint_not_owned_by_the_token_program_fails`, `claim_token_with_a_mint_not_owned_by_the_token_program_fails`, `close_token_with_a_mint_not_owned_by_the_token_program_fails`, `claim_token_with_a_destination_not_owned_by_the_token_program_fails`, `create_token_with_a_source_not_owned_by_the_creator_fails`. `attacks.rs`: `attack_row_10_fake_bounty_owned_by_another_program`, `attack_row_10_fake_submission_owned_by_another_program_or_the_system_program` |
| Writable | `instructions.rs`: `create_with_a_read_only_creator_fails`, `create_with_a_read_only_bounty_fails`, `commit_with_a_read_only_account_fails`, `reveal_with_a_read_only_bounty_or_submission_fails`, `claim_with_a_read_only_account_fails`, `close_with_a_read_only_account_fails`, `close_submission_with_a_read_only_solver_or_submission_fails`. `token_instructions.rs`: `create_token_with_a_read_only_account_fails`, `claim_token_with_a_read_only_account_fails`, `close_token_with_a_read_only_account_fails` |
| PDA | `instructions.rs`: `create_at_a_pda_for_another_id_fails`, `create_at_a_pda_for_another_creator_fails`, `create_at_an_arbitrary_address_fails`, `commit_at_a_submission_address_of_another_solver_fails`, `commit_at_a_submission_address_of_another_bounty_fails`, `reveal_with_a_submission_of_another_solver_fails`, `reveal_takes_the_solver_seed_from_the_signer_not_from_the_stored_field`, `claim_takes_the_solver_seed_from_the_payee_not_from_the_stored_field`, `claim_with_a_payee_other_than_the_submissions_solver_fails`, `close_submission_takes_the_solver_seed_from_the_signer_not_from_the_stored_field`. `token_instructions.rs`: `create_token_at_a_pda_for_another_id_fails`, `claim_token_takes_the_solver_seed_from_the_payee_account`, `create_token_with_a_wrong_vault_fails`. The stored bump is exercised by every success path |
| Account type | `instructions.rs`: `*_rejects_a_bad_bounty_account`, `*_rejects_a_bad_submission_account`, `commit_over_an_existing_account_of_the_wrong_type_fails`, `reveal_with_the_bounty_passed_as_the_submission_fails`, `commit_with_the_bounty_passed_as_the_submission_fails`, `close_submission_with_the_submission_passed_as_the_bounty_fails`, `claim_with_the_payee_passed_as_the_bounty_or_submission_fails`. Wrong version: `create_over_a_bounty_of_another_version_fails` (`AccountAlreadyInitialized`), `commit_over_an_existing_submission_of_another_version_fails`. `attacks.rs`: `attack_row_13_submission_where_a_bounty_is_expected_and_the_reverse` |
| Re-initialization | `instructions.rs`: `create_over_a_live_bounty_fails`, `create_over_a_bounty_of_another_version_fails`, `commit_over_an_existing_account_of_the_wrong_type_fails`, `commit_over_an_existing_submission_of_another_version_fails`. `token_instructions.rs`: `create_token_over_a_live_bounty_fails`. Tolerating a pre-funded address: `create_tolerates_lamports_already_at_the_address_*`, `commit_tolerates_lamports_already_at_the_submission_address`, `create_token_over_lamports_already_at_the_bounty_address_succeeds`. `attacks.rs`: `attack_row_14_reinitialize_a_live_bounty` |
| Duplicate accounts | `token_instructions.rs`: `create_token_with_the_source_passed_as_the_vault_fails`, `claim_token_with_the_vault_as_the_destination_fails`, `close_token_with_the_vault_as_the_destination_fails`. `token_attacks.rs`: `attack_row_11_a_different_token_account_as_the_vault*` |
| Program ids | `instructions.rs`: `create_with_a_wrong_system_program_fails`, `commit_with_a_wrong_system_program_fails`. `token_instructions.rs`: `create_token_with_a_wrong_token_program_fails`, `create_token_with_the_other_token_program_than_the_mints_fails`, `create_token_with_a_wrong_associated_token_program_fails`, `create_token_with_a_wrong_system_program_fails`, `claim_token_with_a_wrong_token_program_fails`, `claim_token_with_the_other_token_program_than_the_bounties_fails`, `close_token_with_a_wrong_token_program_fails`, `close_token_with_the_other_token_program_than_the_bounties_fails`. `attacks.rs`: `attack_row_10_fake_system_program`. `token_attacks.rs`: `attack_row_10_fake_token_program_*`, `attack_row_10_fake_associated_token_program` |
| Arithmetic | `instructions.rs`: `create_with_an_overflowing_total_fails`, `commit_counter_overflow_fails`, `commit_accepts_the_last_counter_value`, `claim_with_a_solver_balance_that_would_overflow_fails`, `create_with_deadlines_at_the_end_of_time_fails`. `attacks.rs`: `attack_row_18_overflow_the_total_the_counter_and_the_winners_list` |
| Closing | `flows.rs`: `flow_the_claim_cannot_be_sent_twice_and_the_closed_bounty_cannot_be_used`, `flow_one_winner_from_creation_to_close`, `flow_close_submission_*`. `instructions.rs`: `claim_with_a_closed_submission_account_fails`, `claim_success_pays_the_prize_and_closes_the_submission`, `close_with_all_winners_paid_after_the_deadline_closes_and_returns_the_rest`. `token_instructions.rs`: `claim_token_with_a_closed_submission_fails`, `close_token_with_no_winner_returns_every_token_and_both_rents`. `token_flows.rs`: `token_flow_the_final_close_works_after_the_mint_is_closed`, `token_flow_no_winner_returns_every_token_and_every_lamport` |
| Mode | `instructions.rs`: `create_with_a_nonzero_mode_fails`, `create_with_nonzero_schemes_fails`, `create_with_mode_and_schemes_both_set_fails`, `commit_on_a_bounty_in_another_mode_fails`, `reveal_on_a_bounty_in_another_mode_fails`, `claim_on_a_bounty_in_another_mode_fails`, `close_submission_of_a_verified_submission_on_a_bounty_in_another_mode_fails`. `token_instructions.rs`: `claim_token_on_a_bounty_in_another_mode_fails`. `attacks.rs`: `attack_row_27_*` |
| Asset | `instructions.rs`: `claim_on_a_bounty_of_another_asset_fails`, `close_on_a_bounty_of_another_asset_fails`. `token_instructions.rs`: `claim_token_on_a_sol_bounty_fails`, `close_token_on_a_sol_bounty_fails`, `*_with_the_other_token_program_than_the_bounties_fails`. `attacks.rs`: `attack_row_12_sol_instructions_on_a_bounty_of_another_asset`. `token_attacks.rs`: `attack_row_12_*` |
| `unsafe` | `instructions.rs`: `unsafe_bounty_length_boundary_{commit,reveal,claim,close_bounty,close_submission}`, `unsafe_submission_length_boundary_{commit,reveal,claim,close_submission}`, `bounty_and_submission_sizes_match_the_spec_and_the_rent_helper`: 535, 536 and 537 bytes for a Bounty, 111, 112 and 113 for a Submission |

## Threat model (spec 6)

| Row | Tests |
| --- | --- |
| 1 | `attacks.rs`: `attack_row_01_copy_a_solution_from_a_landed_reveal`, `attack_row_01_reveal_without_any_commit`; `instructions.rs`: `commit_is_open_up_to_the_commit_deadline_and_closed_from_it`, `reveal_opens_after_the_gap_and_closes_at_the_reveal_deadline` |
| 2 | `attacks.rs`: `attack_row_02_front_run_a_reveal_that_is_still_in_flight` |
| 3 | Not testable in the program: the clock check by the SDK is client-side (SDK tests) |
| 4 | `attacks.rs`: `attack_row_04_reuse_another_solvers_commitment`; `instructions.rs`: `reveal_with_a_commitment_over_another_solver_fails` |
| 5 | `attacks.rs`: `attack_row_05_reuse_a_commitment_on_another_bounty`; `instructions.rs`: `reveal_with_a_commitment_over_another_bounty_fails` |
| 6 | `attacks.rs`: `attack_row_06_junk_commits_to_take_low_sequence_numbers`; `flows.rs`: `flow_junk_commits_take_low_numbers_but_the_honest_winner_is_paid` |
| 7 | `attacks.rs`: `attack_row_07_outbid_others_at_reveal_time` |
| 8 | `attacks.rs`: `attack_row_08_claim_twice`; `flows.rs`: `flow_the_claim_cannot_be_sent_twice_and_the_closed_bounty_cannot_be_used` |
| 9 | `attacks.rs`: `attack_row_09_close_another_solvers_submission` |
| 10 | `attacks.rs`: `attack_row_10_fake_bounty_at_an_address_that_is_not_the_pda`, `attack_row_10_fake_bounty_owned_by_another_program`, `attack_row_10_someone_elses_submission`, `attack_row_10_fake_submission_owned_by_another_program_or_the_system_program`, `attack_row_10_fake_system_program`; `token_attacks.rs`: `attack_row_10_fake_mint_at_creation`, `attack_row_10_fake_mint_after_creation`, `attack_row_10_fake_token_program_at_creation`, `attack_row_10_fake_token_program_after_creation`, `attack_row_10_fake_associated_token_program` |
| 11 | `token_attacks.rs`: `attack_row_11_a_different_token_account_as_the_vault`, `attack_row_11_a_different_token_account_as_the_vault_at_creation` |
| 12 | `attacks.rs`: `attack_row_12_sol_instructions_on_a_bounty_of_another_asset`; `token_attacks.rs`: `attack_row_12_token_instructions_on_a_sol_bounty`, `attack_row_12_sol_instructions_on_a_token_bounty`, `attack_row_12_token_instructions_with_the_other_token_program` |
| 13 | `attacks.rs`: `attack_row_13_submission_where_a_bounty_is_expected_and_the_reverse` |
| 14 | `attacks.rs`: `attack_row_14_reinitialize_a_live_bounty` |
| 15 | `attacks.rs`: `attack_row_15_use_a_leftover_submission_after_the_bounty_is_recreated`; `instructions.rs`: `reveal_of_a_submission_from_an_earlier_bounty_instance_fails`, `claim_of_a_submission_from_an_earlier_bounty_instance_fails` |
| 16 | `attacks.rs`: `attack_row_16_prefund_the_bounty_address_before_creation`, `attack_row_16_prefund_the_submission_address_before_commit`; `token_attacks.rs`: `attack_row_16_pre_create_the_vault_empty_or_holding_tokens`, `attack_row_16_pre_create_the_vault_with_a_stale_account_extension`; `token_instructions.rs`: `create_token_over_a_vault_with_a_stale_account_extension_fails`, `create_token_over_a_vault_with_a_hidden_entry_after_its_list_fails` |
| 17 | `token_attacks.rs`: `attack_row_17_mints_that_tax_hook_seize_or_block`, `attack_row_17_a_mint_that_turns_hostile_extensions_is_judged_by_presence`; `token_flows.rs`: `token_matrix_*`. The deposit-delta check (`DepositMismatch`) cannot be triggered by any accepted mint, so it has no test |
| 18 | `attacks.rs`: `attack_row_18_overflow_the_total_the_counter_and_the_winners_list` |
| 19 | `attacks.rs`: `attack_row_19_creator_withdraws_early_or_takes_back_won_prizes` |
| 20 | Not testable in the test runtimes: the per-account compute cap is a property of the validator's block production. Covered by the compute measurements (`docs/compute.md`) and the SDK's compute limit |
| 21 | `token_attacks.rs`: `attack_row_21_redirect_a_prize_or_a_refund`; `token_instructions.rs`: `claim_token_to_an_account_of_someone_else_fails`, `close_token_to_an_account_not_owned_by_the_creator_fails`. The malicious front end itself is client-side |
| 22 | `attacks.rs`: `attack_row_22_drain_a_sol_bounty_below_its_rent_deposit`; `flows.rs`: `flow_the_bounty_never_falls_below_its_rent_before_the_final_close` |
| 23 | Not testable: the upgrade authority is a deployment property (spec 14.2) |
| 24 | `attacks.rs`: `attack_row_24_take_the_refund_twice`; `instructions.rs`: `close_does_not_refund_twice`; `token_instructions.rs`: `close_token_does_not_refund_twice` |
| 25 | `attacks.rs`: `attack_row_25_take_the_refund_before_the_winners_list_is_final` |
| 26 | `token_attacks.rs`: `attack_row_26_a_third_party_claim_into_an_account_the_solver_does_not_watch`; `token_instructions.rs`: `claim_token_unsigned_to_an_account_that_is_not_the_associated_one_fails` |
| 27 | `attacks.rs`: `attack_row_27_create_a_bounty_in_another_mode`, `attack_row_27_use_commit_reveal_instructions_on_a_bounty_in_another_mode`, `attack_row_27_only_the_last_case_of_close_submission_reads_the_mode` |
| 28 | `token_attacks.rs`: `attack_row_28_a_winner_makes_their_associated_account_unpayable_by_others` (SPL owner change); `token_flows.rs`: `token_flow_a_winner_who_requires_memos_still_claims_with_their_signature`, `token_flow_a_signed_claim_into_an_account_requiring_memos_fails_like_an_unsigned_one`, `token_flow_a_refund_into_an_account_requiring_memos_fails_and_another_account_works`, `token_flow_a_memo_in_the_same_transaction_does_not_let_a_third_party_pay_the_memo_account` |

## Other changes of the security reviews

| Change | Tests |
| --- | --- |
| `reveal` refuses a refunded bounty (5.3) | `instructions.rs`: `reveal_on_a_refunded_bounty_fails_with_reveal_closed_inside_the_window`; `flows.rs`: `flow_reveal_fails_after_a_refund_even_if_the_clock_is_inside_the_window` |
| `InvalidVault` (5.6, 5.7) | `token_instructions.rs`: `create_token_over_a_vault_with_a_stale_account_extension_fails`, `..._with_a_hidden_entry_after_its_list_fails`, `..._with_a_malformed_extension_list_fails`, `create_token_over_a_fresh_looking_vault_succeeds`, `create_token_makes_a_vault_that_passes_its_own_check`. A vault longer than 165 bytes under SPL Token, or with a wrong account-type byte, is refused earlier by the Associated Token Account program's idempotent create (`IllegalOwner`): `create_token_over_a_spl_vault_longer_than_the_base_layout_fails`, `create_token_over_a_vault_whose_account_type_byte_is_not_a_token_account_fails` |
| Final close reads the mint only when it transfers (5.3) | `token_flows.rs`: `token_flow_the_final_close_works_after_the_mint_is_closed`, `token_flow_a_close_that_must_transfer_still_reads_the_mint` |
| The creator token account of `close_bounty_token` is never the vault (by address, always); it is read, as a token account of the bounty's token program with the creator as authority, only when a transfer is made (5.3, 5.6) | `token_instructions.rs`: `close_token_sweeping_a_leftover_balance_checks_the_creator_token_account` (`DestinationNotOwned`, `DuplicateAccounts`), `close_token_with_nothing_to_transfer_still_refuses_the_vault_as_the_creator_account`, `close_token_with_nothing_to_transfer_succeeds_with_the_creator_account_and_the_mint_gone`, `close_token_with_nothing_to_transfer_ignores_someone_elses_token_account`; refund stage: `close_token_to_an_account_not_owned_by_the_creator_fails`, `close_token_with_a_destination_of_the_wrong_owner_or_layout_fails` |
| `sudoku-core` single-axis errors | `board_properties.rs`: `swap_within_a_column_and_box_breaks_only_the_rows`, `swap_within_a_row_and_box_breaks_only_the_columns`, `a_cyclic_latin_square_breaks_only_the_boxes` |

## Mutation record

Method: 2026-12-21. Checks in `program/src/` and `crates/sudoku-core/src/lib.rs` were mutated one at a time in scratch copies (a `return Err` removed, a check call removed, a comparison or `&&`/`||` flipped, a `!` dropped). After each mutation the program was rebuilt with `cargo build-sbf` and the test binaries were run until one failed. Two passes were made: a generated one (278 mutants of the current code, from a script kept outside the repository) and an independent red-team pass of 97 hand-written mutants made before the `close_bounty_token` patch. The generated mutants of files the patch did not touch were run once, before it. Those of `token.rs`, `state.rs`, `settlement/mod.rs`, `close_bounty.rs` and `sudoku-core` were run on the patched code, with the one slow test (`create_token_rejects_every_extension_type_outside_the_allowlist`) skipped; it stays in the normal suite.

| Pass | Mutants | Killed | Not compilable | Survived | Not run |
| --- | ---: | ---: | ---: | ---: | ---: |
| Generated, files the patch did not touch | 140 | 130 | 7 | 3 | 0 |
| Generated, patched files and `sudoku-core` | 138 | 106 | 9 | 23 | 0 |
| Red team | 97 | 81 | 0 | 16 | 0 |

The 3 survivors of the first row were killed by tests added for them (below). The red team's 16 and the 23 of the second row are listed here.

### Survivors killed by added tests

| Mutant | Killed by |
| --- | --- |
| `is_unused` with `&&` flipped to `\|\|` (`accounts.rs:55`) | `create_over_an_empty_account_of_another_owner_or_a_system_account_with_data_fails`, `commit_over_an_empty_account_of_another_owner_or_a_system_account_with_data_fails` |
| the winners-list guard in `insert_winner` (`commit_reveal/mod.rs:86-87`, two mutants) | `reveal_on_a_bounty_with_an_impossible_winners_list_fails` |
| red team m18: `claimed >= winners_len` guard | `claim_when_every_listed_prize_is_already_paid_fails_with_not_a_winner` |
| red team m25: `check_fresh_vault` call | the `InvalidVault` tests in `token_instructions.rs` and `attack_row_16_pre_create_the_vault_with_a_stale_account_extension` |
| red team m35: `for_closing_bounty` replaced by `for_bounty` | `token_flow_the_final_close_works_after_the_mint_is_closed` |
| red team m74: multisig length excluded from mints | `create_token_with_a_token_2022_mint_of_the_wrong_layout_fails` |
| red team m80: trailing data on `claim_token` | `claim_token_with_instruction_data_fails` |
| red team m81: `close` ignores the mode | `close_on_a_bounty_in_another_mode_fails`, `close_token_on_a_bounty_in_another_mode_fails` |
| the two new check sites of `close_bounty_token`: the address comparison with the vault, and `check_refund_destination` before a transfer (generated 26, 39, 51, 53) | the four tests of the "creator token account" row above |

### Survivors argued equivalent

Every remaining survivor is a check that another check of the same instruction repeats, or one that the token program repeats with the same error, or one that no instruction can reach. Each rerun against the final tests still survives; none of these has a test that can fail.

| Mutants | Reason |
| --- | --- |
| `settlement/mod.rs`: `check_asset` and `check_token_bounty` inside the settlement routines (generated 43, 44, 45, 46, 48, 49, 50, 52, 54, 55, 56, 57; red team m16, m34, m57, m71) | A second layer. Every instruction has already loaded the Bounty (owner, discriminator, version, size), compared its asset, and, for tokens, its mint and vault (`for_bounty`, `for_closing_bounty`, `check_close`) before calling these routines, and nothing changes the Bounty in between. Removing one layer changes nothing; the callers' layer is killed on its own by the `*_with_a_mint_other_than_the_bounties_fails`, `*_with_a_vault_other_than_the_bounties_fails` and `*_on_a_sol_bounty_fails` tests (red team m84 removed both mint and vault comparisons of the first layer and was killed) |
| `settlement/mod.rs:149` owner check in `close_program_account` (generated 41, red team m40) | `load_bounty` has already checked the owner, and the runtime refuses to debit an account the program does not own |
| `token.rs:213` and `token.rs:216`, mint and vault comparisons in `for_closing_bounty` (generated 82, 83; red team m32, m33) | The settlement guard above repeats the same comparisons with the same errors; either layer alone is enough |
| `token.rs:438`, `441`, `434`, `435`, `436` in `read_token_account` (generated 92, 93, 128, 130, 132; red team m76, m77) | The token program reads the same account on the same transfer and refuses a wrong layout with `InvalidAccountData` and an uninitialized one with `UninitializedAccount`, the same errors. A close that transfers nothing no longer reads the creator token account at all (spec 5.3), so there is no path left where this check is the only one |
| `state.rs:73`, length check of `cast_mut` (generated 72) | Unreachable with a wrong length: every instruction views the same account through the shared `cast` first (`load_bounty`, the submission loader), which fails with `InvalidAccountSize` at the same lengths, and the two creation paths hold a freshly created account of exactly the right size. The length boundary of the `unsafe` block itself is tested through the shared cast (535, 536, 537 and 111, 112, 113 bytes) |
| `state.rs:307`, bound in `set_winners` (generated 73) | Unreachable: `insert_winner` rejects a list that would exceed `MAX_WINNERS` before calling it |
| `settlement/mod.rs:198`, `DepositMismatch` (generated 42, red team m26) | Cannot be reached: every accepted mint kind makes the vault grow by exactly the amount sent, and the extensions that could change that (transfer fee, hook, permanent delegate, non-transferable, pausable) are rejected at creation. No test; the check is defence in depth |

### Not tested in the program

- Row 3 (SDK clock), row 20 (per-account compute cap), row 23 (upgrade authority), and the client side of rows 17 and 21 are outside what the test runtimes model.
- The bump seed stored at creation is exercised by the success paths; a stored bump that differs from the canonical one cannot be produced by any instruction.
