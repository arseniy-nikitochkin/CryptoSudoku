import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { Page, PageHeader, Section, Split } from "../layout/Page.tsx";
import { cn } from "../lib/cn.ts";
import { pageHead } from "../lib/head.ts";
import { Badge, PROOF_SYSTEM_LABELS, type ProofSystem } from "../ui/Badge.tsx";
import { BOARD_FIT, type BoardSide, BoardSkeleton } from "../ui/BoardSkeleton.tsx";
import { Button } from "../ui/Button.tsx";
import { CheckboxChip } from "../ui/CheckboxChip.tsx";
import { Field, Input, Select } from "../ui/Field.tsx";
import { IconShuffle } from "../ui/icons.tsx";
import { SegmentedControl, type SegmentedOption } from "../ui/SegmentedControl.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";

export const Route = createFileRoute("/create")({
  head: () => pageHead({ title: "Create a bounty", path: "/create" }),
  component: CreateBounty,
});

type Size = "4" | "9" | "16";
type Mode = "commit-reveal" | "proof";

const SIZE_OPTIONS: ReadonlyArray<SegmentedOption<Size>> = [
  { value: "4", label: "4×4" },
  { value: "9", label: "9×9" },
  { value: "16", label: "16×16" },
];

const MODE_OPTIONS: ReadonlyArray<SegmentedOption<Mode>> = [
  { value: "commit-reveal", label: "Commit-reveal" },
  { value: "proof", label: "Zero-knowledge" },
];

/** Verification cost estimates of spec 15.4, shown on the scheme chips. */
const SCHEMES: Array<[ProofSystem, string]> = [
  ["groth16", "78k–109k CU"],
  ["plonk", "≈968k CU · devnet"],
  ["stark", "chunked · several tx"],
];

const NOT_YET = "Arrives with the board engine.";

/**
 * The creator form's layout (spec 8, creator mode): the board as the focal
 * element, and the admission mode, prize and schedule in the quiet column. The
 * board editor, the generator and the submission replace the placeholders.
 */
function CreateBounty() {
  const [size, setSize] = useState<Size>("9");
  const [mode, setMode] = useState<Mode>("commit-reveal");
  const [schemes, setSchemes] = useState<ReadonlySet<ProofSystem>>(() => new Set(["groth16"]));

  const toggleScheme = (system: ProofSystem, on: boolean) =>
    setSchemes((current) => {
      const next = new Set(current);
      if (on) next.add(system);
      else next.delete(system);
      return next;
    });

  return (
    <Page>
      <PageHeader
        eyebrow="Create"
        title="New bounty"
        description="Enter a puzzle, fund the prize and set the schedule. The prize is deposited when the bounty is created, and only the program pays it out."
      />
      <Split
        main={
          <Section
            title="Puzzle"
            description="Type the givens, paste a board, or generate one with a single solution."
            className={BOARD_FIT}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <SegmentedControl
                aria-label="Board size"
                size="sm"
                options={SIZE_OPTIONS}
                value={size}
                onChange={setSize}
              />
              <Tooltip content={NOT_YET}>
                <Button variant="quiet" size="sm" disabled icon={<IconShuffle size={16} />}>
                  Generate puzzle
                </Button>
              </Tooltip>
            </div>
            <BoardSkeleton side={Number(size) as BoardSide} label="Board editor" />
            <div className="flex flex-wrap items-center gap-2">
              <Tooltip content={NOT_YET}>
                <Button variant="ghost" size="sm" disabled>
                  Paste
                </Button>
              </Tooltip>
              <Tooltip content={NOT_YET}>
                <Button variant="ghost" size="sm" disabled>
                  Clear
                </Button>
              </Tooltip>
            </div>
          </Section>
        }
        aside={
          <>
            <Section title="Admission">
              <SegmentedControl
                aria-label="Admission mode"
                block
                options={MODE_OPTIONS}
                value={mode}
                onChange={setMode}
              />
              {mode === "commit-reveal" ? (
                <p className="text-ink-muted text-sm">
                  Solvers commit a hash first and reveal after the commit deadline. The earliest
                  valid commits win.
                </p>
              ) : (
                <div className="flex flex-col gap-4">
                  <p className="flex flex-wrap items-center gap-2 text-ink-muted text-sm">
                    <Badge appearance="outline">Preview</Badge>
                    Simulated chain only. Accepted proof schemes:
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {SCHEMES.map(([system, detail]) => (
                      <CheckboxChip
                        key={system}
                        tint={system}
                        label={PROOF_SYSTEM_LABELS[system]}
                        detail={detail}
                        checked={schemes.has(system)}
                        onCheckedChange={(on) => toggleScheme(system, on)}
                      />
                    ))}
                  </div>
                  <p className="text-ink-faint text-xs">
                    Costs are published estimates. A bounty is as safe as the weakest scheme it
                    accepts.
                  </p>
                </div>
              )}
            </Section>

            <Section title="Prize">
              <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] gap-3">
                <Field label="Asset">
                  <Select defaultValue="sol">
                    <option value="sol">SOL</option>
                    <option value="spl">SPL token</option>
                    <option value="token-2022">Token-2022</option>
                  </Select>
                </Field>
                <Field label="Per winner">
                  <Input mono inputMode="decimal" placeholder="0.5" suffix="SOL" />
                </Field>
              </div>
              <Field label="Winners" hint="1 to 32. The deposit is the prize times the winners.">
                <Input mono type="number" min={1} max={32} defaultValue={3} />
              </Field>
            </Section>

            <Section title="Schedule">
              {mode === "commit-reveal" ? (
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Commits close">
                    <Select defaultValue="1h">
                      <option value="10m">in 10 minutes</option>
                      <option value="1h">in 1 hour</option>
                      <option value="1d">in 1 day</option>
                      <option value="7d">in 7 days</option>
                    </Select>
                  </Field>
                  <Field label="Reveals close">
                    <Select defaultValue="1d">
                      <option value="1h">1 hour later</option>
                      <option value="1d">1 day later</option>
                      <option value="7d">7 days later</option>
                    </Select>
                  </Field>
                </div>
              ) : (
                <Field label="Expires">
                  <Select defaultValue="1d">
                    <option value="1h">in 1 hour</option>
                    <option value="1d">in 1 day</option>
                    <option value="7d">in 7 days</option>
                  </Select>
                </Field>
              )}
              <p className={cn("text-ink-faint text-xs", mode === "proof" && "hidden")}>
                Reveals open 60 seconds after commits close and stay open at least an hour.
              </p>
            </Section>

            <div className="flex flex-col gap-3 border-line border-t pt-6">
              <Tooltip content="Arrives with the chain simulation." anchorClassName="w-full">
                <Button variant="primary" block disabled>
                  Create bounty
                </Button>
              </Tooltip>
            </div>
          </>
        }
      />
    </Page>
  );
}
