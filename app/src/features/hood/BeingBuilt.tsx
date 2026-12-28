/**
 * The lab's place for a proof system whose track has not plugged in yet: its
 * stages as spec 8 lists them, without drawings, and a plain statement that
 * the track is being built. Removed from view as soon as the registry has the
 * system's track.
 */

import { PROOF_SYSTEM_LABELS } from "../../ui/Badge.tsx";
import { TONE } from "./draw/svg.tsx";
import { type HoodSide, type HoodSystem, SIDE_SHORT } from "./model.ts";

/** Spec 8's stages of the systems still being built, by side. */
const OUTLINES: Readonly<Partial<Record<HoodSystem, ReadonlyArray<readonly [HoodSide, string]>>>> =
  {
    plonk: [
      ["statement", "The statement"],
      ["prover", "Gate table and copy constraints"],
      ["prover", "Round 1: commitments to the wire polynomials"],
      ["prover", "Round 2: the permutation's grand product"],
      ["prover", "Round 3: the quotient"],
      ["prover", "Round 4: evaluations at ζ"],
      ["prover", "Round 5: opening proofs"],
      ["proof", "Commitments and evaluations"],
      ["delivery", "One transaction"],
      ["verifier", "Transcript replayed, public inputs at ζ"],
      ["verifier", "Commitments combined"],
      ["verifier", "Check of two pairings"],
      ["verdict", "Accepted, or the check that failed"],
    ],
    stark: [
      ["statement", "The statement"],
      ["prover", "Execution trace"],
      ["prover", "Low-degree extension"],
      ["prover", "Merkle commitments"],
      ["prover", "Out-of-domain evaluations"],
      ["prover", "FRI folding"],
      ["prover", "Grinding and queries"],
      ["proof", "Commitments, evaluations, final polynomial and openings"],
      ["delivery", "Chunked upload"],
      ["verifier", "Transcript, grinding and out-of-domain check"],
      ["verifier", "Batches of queries"],
      ["verifier", "Final polynomial"],
      ["verifier", "Final transaction"],
      ["verdict", "Accepted, or the check that failed"],
    ],
  };

/** The "being built" state of a system with no track yet. */
export function BeingBuilt({ system }: { system: HoodSystem }) {
  const outline = OUTLINES[system] ?? [];
  const tone = TONE[system];
  const label = PROOF_SYSTEM_LABELS[system];
  return (
    <section
      aria-label={`Under the hood: ${label}`}
      data-hood-system={system}
      data-hood-building=""
      className="flex flex-col gap-8 rounded-xl border border-line border-dashed p-6 sm:p-10"
    >
      <div className="flex flex-col gap-2">
        <p className="eyebrow">{label}</p>
        <h2 className="font-normal text-ink text-xl">This track is being built</h2>
        <p className="measure text-ink-muted text-sm">
          The {label} stages will play here, each with its own drawing. Until then, these are the
          stages it will show, as the spec lists them.
        </p>
      </div>
      {outline.length > 0 ? (
        <ol className="gap-x-10 sm:columns-2">
          {outline.map(([side, title], i) => (
            <li key={title} className="mb-2.5 flex break-inside-avoid items-baseline gap-3 text-sm">
              <span className={`tabular font-mono text-xs ${tone.text}`}>
                {String(i + 1).padStart(2, "0")}
              </span>
              <span className="text-ink">{title}</span>
              <span className="eyebrow ml-auto shrink-0">{SIDE_SHORT[side]}</span>
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}
