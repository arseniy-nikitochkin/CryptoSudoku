/**
 * The proof systems' costs on the front page (spec 8 "Figures", 15.4, 15.16, `docs/compute.md`):
 * Groth16's and PLONK's are measured, for the whole proof instruction, STARK's is an estimate. PLONK
 * is a built scheme (15.2), so the page no longer says that it is planned or not measured.
 */

import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountApp } from "../helpers/app.tsx";

vi.setConfig({ testTimeout: 60_000 });

afterEach(() => {
  cleanup();
});

/**
 * `docs/compute.md`, scheme 4: the whole `submit_proof_sol`
 * for 4x4 and 9x9 in thousands (also in `tests/chain/scheme-figures.test.ts`).
 */
const DOCS_PLONK_THOUSANDS = [382, 409] as const;

async function costs() {
  await mountApp("/");
  const list = await waitFor(() => screen.getByRole("list", { name: "Proof systems" }));
  return [...within(list).getAllByRole("listitem")].map((li) => li.textContent ?? "");
}

describe("the front page's costs of the proof systems", () => {
  it("lists Groth16, PLONK and STARK, in that order", async () => {
    const rows = await costs();
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatch(/Groth16/);
    expect(rows[1]).toMatch(/PLONK/);
    expect(rows[2]).toMatch(/STARK/);
  });

  it("Groth16's cost is its measured range, 90k to 131k, as docs/compute.md has it", async () => {
    const rows = await costs();
    expect(rows[0]).toContain("90k");
    expect(rows[0]).toContain("131k");
    expect(rows[0]).toMatch(/CU/);
  });

  it("PLONK's cost is a measured range of hundreds of thousands of units above its verifier alone (spec 15.16), not 'not measured'", async () => {
    const rows = await costs();
    expect(rows[1]).not.toMatch(/not measured|planned/i);
    const [low, high] = DOCS_PLONK_THOUSANDS;
    expect(rows[1]).toContain(`${low}k`);
    expect(rows[1]).toContain(`${high}k`);
    // The verifier alone is 378,000 for 4x4 and 405,000 for 9x9.
    expect(low).toBeGreaterThan(378);
    expect(high).toBeGreaterThan(405);
  });

  it("STARK's is the range that docs/compute.md measured for the transaction that checks, said to come after an upload, and the note says which are measured", async () => {
    const rows = await costs();
    // docs/compute.md: 508,802 (SOL, 4x4) in one run, 515,920 and 520,183 in others; the token rows
    // move by the same amount.
    expect(rows[2]).toContain("509k");
    expect(rows[2]).toContain("520k");
    expect(rows[2]).toMatch(/CU/);
    expect(rows[2]).toMatch(/after an upload/);
    await waitFor(() => expect(document.body.textContent).toMatch(/Groth16's and PLONK's costs/));
    expect(document.body.textContent).not.toMatch(/PLONK is planned/);
  });
});
