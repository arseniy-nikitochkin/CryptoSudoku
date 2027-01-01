# Review checklist

Every review of this repository uses this list, whether a person or an AI agent does it.

## How a review runs

- The reviewer receives the diff, [docs/spec.md](docs/spec.md) and [docs/plan.md](docs/plan.md). The reviewer does not receive the author's summary.
- The reviewer does not edit the code under review.
- Each finding states where it is, the concrete input or state that goes wrong and what happens, and a suggested fix. Findings are ranked critical, high, medium or low.
- A finding is fixed, listed in the spec as a known limitation, or rejected with a stated reason. It is never dropped silently.
- The reviewer ends with what was checked and found correct, and what was not checked.

Section numbers below refer to `docs/spec.md`.

## 1. Conformance to the spec

- Every check listed for the instruction in 5.3, or in 15.10 for proof mode, is present. Where the spec gives an order, the order matches.
- The accounts, arguments, effects and error codes match 5.3, 15.10 and 5.7.
- Timing matches the table in 5.4, or the lifecycle in 15.10.
- Nothing exists that the spec does not describe: no admin, no cancel, no fee, no extra instruction.

## 2. Account checks

Each item needs a test that makes it fail, asserting the specific error (9, "Coverage rule").

- **Signer.** Every account that must sign is checked.
- **Owner.** Every program account is owned by this program before its data is read. Every mint and token account is owned by the expected token program before its data is read.
- **Writable.** Every account that is written is checked as writable.
- **PDA.** The address is derived from the expected seeds. The solver seed comes from the signer, or from the payee account in `claim`, never from a field stored in the account. The bump is the canonical one, stored at creation, and never taken from the client.
- **Account type.** The discriminator and the `version` byte are checked. A wrong version is an error, never treated as absent.
- **Re-initialization.** Creation fails when the account already exists. Creation still succeeds when someone has sent lamports to the address first (threat row 16).
- **Duplicate accounts.** Two accounts of the same kind must differ. A destination is never the vault.
- **Program ids.** The System, token and Associated Token Account program ids are checked before every cross-program call.
- **Arithmetic.** All arithmetic is checked, except the field arithmetic that spec 5.3 names.
- **Closing.** A closed account cannot be reused or claimed against again, and its lamports go to the right party.
- **Mode.** Creation rejects an unknown `mode`, and a non-zero `scheme` with `mode` 0. `commit`, `reveal`, `claim_*` and the last case of `close_submission` require `mode == 0`. `submit_proof_*` and `submit_uploaded_proof_*` require `mode == 1`.
- **Asset.** The `*_sol` instructions require `asset == 0`. The `*_token` instructions require the token program to match `asset`.
- **`unsafe`.** Each block has a written soundness argument, a length check before any cast, and a test at the length boundary.

## 3. Money

- Prize money leaves a bounty only to a verified winner, or back to the creator for prizes nobody won.
- A prize is paid once. The refund of unwon prizes is paid once, and only when the winners list can no longer change.
- A SOL bounty never falls below its rent deposit before the final close.
- Rent returns to whoever paid it.

## 4. Tokens (5.6)

- The token program matches the bounty's asset and owns the mint. The mint equals `bounty.mint` and the vault equals `bounty.vault`.
- The vault is created with the idempotent create instruction, so pre-creating it cannot block creation.
- Every transfer is `TransferChecked`.
- The account-type byte of a Token-2022 mint is checked, and its extension list is read to the end.
- A Token-2022 mint with any extension outside the allowlist is rejected, including an extension the program does not recognize. An extension is judged by its presence, not its settings.
- After the deposit the vault has grown by exactly the total.
- A prize goes only to a token account whose authority is the solver. A claim not signed by the solver pays only the solver's associated token account. A refund goes only to an account whose authority is the creator.

## 5. Threat model (6)

- Every row of the table in section 6 that the change touches has a test that attempts the attack, except the rows that are checked otherwise or accepted (29 to 32, 37 and 38).
- The change opens no path that the table does not list. If it does, the row is added to the spec first.

## 6. Tests

- Tests were written from the spec by a different author than the code.
- Each test would fail if the check it covers were removed, and asserts the specific error.
- No test was skipped, ignored, deleted or loosened to make the suite pass.
- Flows move the clock across both deadlines.
- Token flows run on the mints listed in section 9, "Token matrix".

## 7. Compute and size (5.8)

- The compute report is updated when an instruction changes.
- The largest transactions still fit in 1,232 bytes.

## 8. SDKs, clients and app (7, 8)

- Callers work in task terms and never name a PDA, a token account or a token program.
- Generated clients are regenerated, not edited, and CI's drift check passes.
- Program errors map to typed errors.
- Phase and countdowns come from the chain's clock, not the local one. A reveal is sent only after the chain's clock, read at finalized commitment, has passed the opening time (threat row 3).
- The SDK warns about a mint with a freeze authority, and detects a source token account with `CpiGuard` enabled before sending.
- A bounty whose `mode` the client does not know is left out of listings and refused with a typed error.
- The web app's devnet demo key is non-extractable, offered only on devnet, and never leaves the browser; stored solutions follow spec 8 (Stored solutions).

## 9. Proof mode (15)

- **Circuit.** Every rule of 15.12 is a constraint, for every board size. A value the honest prover computes, such as an inverse, is constrained and never trusted. Every public input is in a constraint. For the STARK the constraints are those of 15.17, and every public input is absorbed before the first challenge.
- **Public inputs.** The program builds them from the signer and the Bounty, never from instruction data, by the encoding of 15.3.
- **Verifier.** The steps and errors match 15.11, and 15.16 for PLONK, where each challenge also hashes exactly what 15.16 lists, and 15.17 for the STARK, whose transcript absorbs exactly what is listed there. The result of every syscall is checked. The proof has exactly one accepted length and encoding, and no point at infinity. The STARK's proofs differ in length, but the queries of each allow exactly one: not one digest more or less.
- **Proof upload.** Its address comes from the signer in every instruction that takes one. It grows by at most 10,240 bytes per instruction, with the rent paid before it grows. A write cannot leave the proof's bytes. Closing returns all lamports to the solver. The instruction that verifies an uploaded proof also pays.
- **Keys.** Each compiled-in key is the one its scheme id and board size name. No key of any scheme is in a build without `devnet-test-keys`.
- **One win per wallet.** The winner record is checked and written before the prize is paid, and cannot be closed while its bounty instance exists.
- **No proof is identified by its bytes.**

## 10. Hygiene

- No keypair, secret or `.env` file is committed.
- No personal details, and no tutorial text, in any repository file.
- Dependencies are pinned, and a new one has a stated reason.
- Claims of "passes" come with pasted output.
