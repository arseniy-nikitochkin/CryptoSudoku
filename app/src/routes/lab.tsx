import { createFileRoute, redirect, useHydrated, useNavigate } from "@tanstack/react-router";
import { Suspense, useState } from "react";
import type { BoardCheckDetail } from "../chain/events.ts";
import { BoardFigure } from "../features/activity/BoardFigure.tsx";
import { BeingBuilt } from "../features/hood/BeingBuilt.tsx";
import { LabTheatre, warmTheatre } from "../features/hood/lazy.ts";
import { HOOD_SYSTEMS, type HoodSystem, type HoodVariation } from "../features/hood/model.ts";
import { hasHoodTrack } from "../features/hood/registry.ts";
import {
  SAMPLE_GIVENS,
  SAMPLE_SOLUTION,
  SAMPLE_WALLET_A,
  SAMPLE_WALLET_B,
  SAMPLE_WRONG_SOLUTION,
  WRONG_CELL,
} from "../features/hood/sample.ts";
import { TheatreSkeleton } from "../features/hood/TheatreSkeleton.tsx";
import { Page, PageHeader } from "../layout/Page.tsx";
import { cn } from "../lib/cn.ts";
import { pageHead } from "../lib/head.ts";
import { usePreloadOnIdle } from "../lib/preload.ts";
import { Badge, Dot, PROOF_SYSTEM_LABELS, toneClasses } from "../ui/Badge.tsx";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";

const isSystem = (value: unknown): value is HoodSystem =>
  typeof value === "string" && (HOOD_SYSTEMS as readonly string[]).includes(value);

/** The lab's address: a valid proof system, or nothing for the default, Groth16. */
function labSearch(search: Record<string, unknown>): { system?: HoodSystem } {
  return isSystem(search.system) ? { system: search.system } : {};
}

/** The system a search names, Groth16 for anything else. */
const systemOf = (search: { system?: unknown }): HoodSystem =>
  isSystem(search.system) ? search.system : "groth16";

export const Route = createFileRoute("/lab")({
  // The address carries the proof system and nothing else (spec 8, "Proof lab").
  validateSearch: labSearch,
  // The router merges unvalidated parameters into the match, so an unknown system or an extra
  // parameter typed into the address is rewritten to the lab's own address before the page loads.
  beforeLoad: ({ location }) => {
    const raw = location.search as Record<string, unknown>;
    const want = labSearch(raw);
    const keys = Object.keys(raw);
    const clean = want.system ? keys.length === 1 : keys.length === 0;
    if (!clean) throw redirect({ to: "/lab", search: want, replace: true });
  },
  head: () => pageHead({ title: "Proof lab", path: "/lab" }),
  // Warms the theatre and the track when the route is preloaded: on intent, and while idle from the shell.
  loaderDeps: ({ search }) => ({ system: systemOf(search) }),
  loader: ({ deps }) => {
    if (typeof window === "undefined") return;
    warmTheatre("lab", deps.system)().catch(() => {
      // The page retries when it renders the theatre.
    });
  },
  component: Lab,
});

const VARIATIONS: ReadonlyArray<{ value: HoodVariation; label: string; reason: string }> = [
  {
    value: "valid",
    label: "Valid",
    reason: "The sample solution, proved for wallet A and sent by it.",
  },
  {
    value: "wrong-solution",
    label: "Wrong solution",
    reason:
      "One cell changed: 4 appears twice in row 2. The prover stops at the first broken constraint.",
  },
  {
    value: "copied-proof",
    label: "Copied proof",
    reason: "A valid proof made for wallet A, copied and sent from wallet B.",
  },
];

/** The wrong solution's repeat, for the board drawing: row 2 holds 4 at columns 2 and 4. */
const WRONG_DETAIL: BoardCheckDetail = {
  kind: "board",
  boxSide: 2,
  reason: "repeat",
  cell: 7,
  firstCell: WRONG_CELL,
  value: 4,
  given: null,
  unit: { kind: "row", index: 1 },
};

/**
 * The Proof lab (spec 8): the stages of each proof system, played on a fixed
 * 4x4 sample with toy parameters. No wallet, no simulated world and no RPC
 * request. The server renders the header, the sample and the theatre's
 * skeleton; the theatre loads after hydration, and is warmed while idle and
 * on intent before that.
 */
function Lab() {
  const search = Route.useSearch();
  const system = systemOf(search);
  const navigate = useNavigate({ from: "/lab" });
  const hydrated = useHydrated();
  const [variation, setVariation] = useState<HoodVariation>("valid");
  usePreloadOnIdle(warmTheatre("lab", system));
  const built = hasHoodTrack(system);

  return (
    <Page>
      <PageHeader
        eyebrow="Proof lab"
        title="Under the hood of a proof"
        description="How a zero-knowledge proof of a sudoku solution is made in the browser and checked on-chain, stage by stage, on a small sample board. Nothing here touches a wallet or the chain."
        className="mb-6! @3xl/main:mb-8!"
      />
      <div className="flex flex-col gap-10">
        <div className="flex flex-col gap-8">
          <div className="flex flex-col gap-x-10 gap-y-5 @3xl/main:flex-row @3xl/main:items-end">
            <div className="flex flex-col gap-2">
              <span id="lab-system" className="eyebrow">
                Proof system
              </span>
              <SegmentedControl
                aria-labelledby="lab-system"
                options={HOOD_SYSTEMS.map((s) => ({
                  value: s,
                  label: PROOF_SYSTEM_LABELS[s],
                  leading: <Dot className={toneClasses[s].dot} />,
                  ...(hasHoodTrack(s) ? {} : { reason: "This track is being built." }),
                }))}
                value={system}
                onChange={(next) =>
                  navigate({
                    search: next === "groth16" ? {} : { system: next },
                    replace: true,
                    resetScroll: false,
                  })
                }
              />
            </div>
            <div className="flex flex-col gap-2">
              <span id="lab-variation" className="eyebrow">
                Variation
              </span>
              <SegmentedControl
                aria-labelledby="lab-variation"
                options={VARIATIONS.map((v) => ({
                  value: v.value,
                  label: v.label,
                  reason: v.reason,
                  disabled: !built,
                }))}
                value={variation}
                onChange={setVariation}
              />
            </div>
          </div>

          <SampleBench variation={variation} />
        </div>

        <section aria-label="Stages" className="min-h-[28rem]">
          {!built ? (
            <BeingBuilt system={system} />
          ) : hydrated ? (
            <Suspense fallback={<TheatreSkeleton />}>
              <LabTheatre system={system} variation={variation} />
            </Suspense>
          ) : (
            <TheatreSkeleton />
          )}
        </section>

        <p className="measure text-ink-faint text-xs leading-relaxed">
          Nothing in the lab is phase 2 code. Where it computes a value it uses toy parameters and
          says so; elliptic-curve points and pairings are drawn, not computed. Every size, time and
          compute figure is a spec estimate, with its section, or a placeholder marked as such.
        </p>
      </div>
    </Page>
  );
}

/** The sample: the puzzle, the solution the prover starts from, and the two sample wallets. */
function SampleBench({ variation }: { variation: HoodVariation }) {
  const wrong = variation === "wrong-solution";
  const copied = variation === "copied-proof";
  return (
    <section
      aria-label="The sample"
      className="grid gap-x-10 gap-y-8 border-line border-y py-8 @2xl/main:grid-cols-[auto_auto_minmax(0,1fr)]"
    >
      <figure className="flex items-center gap-5 @2xl/main:flex-col @2xl/main:items-start @2xl/main:gap-3">
        <div className="w-24 shrink-0 @2xl/main:w-28">
          <BoardFigure
            boxSide={2}
            cells={SAMPLE_GIVENS}
            givens={SAMPLE_GIVENS}
            label="The sample puzzle: six givens on a 4 by 4 board"
          />
        </div>
        <figcaption className="flex flex-col gap-1">
          <span className="font-medium text-ink text-sm">Puzzle</span>
          <span className="text-ink-muted text-xs">Public: on-chain with the bounty</span>
        </figcaption>
      </figure>
      <figure className="flex items-center gap-5 @2xl/main:flex-col @2xl/main:items-start @2xl/main:gap-3">
        <div className="w-24 shrink-0 @2xl/main:w-28">
          <BoardFigure
            boxSide={2}
            cells={wrong ? SAMPLE_WRONG_SOLUTION : SAMPLE_SOLUTION}
            givens={SAMPLE_GIVENS}
            failure={wrong ? WRONG_DETAIL : null}
            label={
              wrong
                ? "A wrong solution: 4 appears twice in row 2"
                : "The sample solution, the only one"
            }
          />
        </div>
        <figcaption className="flex flex-col gap-1">
          <span className={cn("font-medium text-sm", wrong ? "text-danger" : "text-ink")}>
            {wrong ? "Wrong solution" : "Solution"}
          </span>
          <span className="text-ink-muted text-xs">Private: stays in the browser</span>
        </figcaption>
      </figure>
      <div className="flex min-w-0 flex-col justify-center gap-5">
        <Wallet name="Wallet A" purpose="The proof is made for" address={SAMPLE_WALLET_A} />
        <Wallet
          name={copied ? "Wallet B" : "Wallet A"}
          purpose="It is sent from"
          address={copied ? SAMPLE_WALLET_B : SAMPLE_WALLET_A}
          alert={copied}
        />
      </div>
    </section>
  );
}

function Wallet({
  name,
  purpose,
  address,
  alert = false,
}: {
  name: string;
  purpose: string;
  address: string;
  alert?: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-sample-wallet={name}>
      <span className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-ink-muted">{purpose}</span>
        <span className={cn("font-medium", alert ? "text-danger" : "text-ink")}>{name}</span>
        <Badge appearance="outline" className="h-5 px-2 text-2xs">
          sample
        </Badge>
      </span>
      <code className="break-all font-mono text-ink-muted text-xs">{address}</code>
    </div>
  );
}
