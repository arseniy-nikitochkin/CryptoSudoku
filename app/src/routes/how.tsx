import { createFileRoute, Link } from "@tanstack/react-router";
import { Suspense, useState } from "react";
import { HowFrame } from "../features/how/HowFrame.tsx";
import { Page, PageHeader, Section } from "../layout/Page.tsx";
import { pageHead } from "../lib/head.ts";
import { intentHandlers, lazyWithPreload, preloadable, usePreloadOnIdle } from "../lib/preload.ts";
import { PROOF_SYSTEM_LABELS, type ProofSystem, toneClasses } from "../ui/Badge.tsx";
import { IconArrowRight } from "../ui/icons.tsx";
import { Lifecycle } from "./-components/Lifecycle.tsx";

/** The interactive part, in its own chunk: warmed while idle, loaded at once on intent. */
const Walkthrough = lazyWithPreload(() => import("../features/how/Walkthrough.tsx"));
/** The walkthrough and the simulation it creates on start. */
const warmWalkthrough = preloadable(() =>
  Promise.all([Walkthrough.preload(), import("../chain/simulated/simulated-gateway.ts")]),
);

export const Route = createFileRoute("/how")({
  head: () => pageHead({ title: "How it works", path: "/how" }),
  component: HowItWorks,
});

/** Where each part runs (spec 8, "What runs where"). */
const WHERE: Array<{ place: string; parts: string[] }> = [
  {
    place: "This browser",
    parts: [
      "Reads the chain, builds and sends transactions",
      "Checks the board, generates and solves puzzles",
      "Keeps your solution and its commitment until reveal",
      "Makes zero-knowledge proofs, in phase 2",
    ],
  },
  { place: "Your wallet", parts: ["Signs. Keys never leave it"] },
  {
    place: "The Worker",
    parts: ["Renders each page and serves files", "Holds no key, no state and no chain data"],
  },
  {
    place: "The program",
    parts: ["Holds the prize, checks every submission", "Pays the winners and refunds the rest"],
  },
];

/** The Proof lab's systems (spec 15.4), each in a line. */
const LAB_SYSTEMS: Array<{ system: ProofSystem; line: string }> = [
  {
    system: "groth16",
    line: "Constraints, polynomials and three curve points, checked with one pairing check.",
  },
  {
    system: "plonk",
    line: "A gate table, five prover rounds and a transcript, checked with two pairings.",
  },
  {
    system: "stark",
    line: "An execution trace, Merkle commitments and FRI folding. Uploaded in parts, then checked in one transaction.",
  },
];

/**
 * The presentation of the on-chain flow. The walkthrough runs real
 * operations on a private simulated chain once the reader starts it; until
 * then, and on the server, its frame holds the space.
 */
function HowItWorks() {
  usePreloadOnIdle(warmWalkthrough);
  const [started, setStarted] = useState(false);
  return (
    <Page className="flex flex-col gap-20">
      <PageHeader
        eyebrow="How it works"
        title="From a puzzle to a payout"
        description="A bounty is a program account that holds the prize. Solvers prove they solved the puzzle, the program checks, and the first N are paid."
        className="mb-0 @3xl/main:mb-0"
      />

      <section aria-label="Walkthrough of the on-chain flow">
        {started ? (
          <Suspense fallback={<HowFrame state="loading" />}>
            <Walkthrough />
          </Suspense>
        ) : (
          <HowFrame
            state="idle"
            intent={intentHandlers(warmWalkthrough)}
            onStart={() => setStarted(true)}
          />
        )}
      </section>

      <Section
        title="Inside a zero-knowledge proof"
        description="The Proof lab plays the stages of each proof system on a small sample board: what the prover computes in the browser and what the program checks."
      >
        <ul className="grid gap-px overflow-hidden rounded-lg border border-line bg-line @3xl/main:grid-cols-3">
          {LAB_SYSTEMS.map(({ system, line }) => (
            <li key={system} className="flex bg-canvas">
              <Link
                to="/lab"
                search={system === "groth16" ? {} : { system }}
                className="group flex flex-1 flex-col gap-3 p-6 transition-quiet hover:bg-surface"
              >
                <span className="flex items-center gap-2 font-medium text-ink text-sm">
                  <span
                    aria-hidden="true"
                    className={`size-1.5 rounded-full ${toneClasses[system].dot}`}
                  />
                  How {PROOF_SYSTEM_LABELS[system]} works
                  <IconArrowRight
                    size={14}
                    className="ml-auto text-ink-faint transition-transform duration-(--dur-base) group-hover:translate-x-0.5 group-hover:text-ink"
                  />
                </span>
                <span className="text-ink-muted text-sm">{line}</span>
              </Link>
            </li>
          ))}
        </ul>
      </Section>

      <Section
        title="The life of a commit-reveal bounty"
        description="Phases follow from the clock and two deadlines. No instruction moves a bounty from one to the next."
      >
        <div className="pt-6">
          <Lifecycle />
        </div>
      </Section>

      <Section
        title="What runs where"
        description="There is no backend that sees a solution or holds money."
      >
        <dl className="grid gap-px overflow-hidden rounded-lg border border-line bg-line @3xl/main:grid-cols-2 @5xl/main:grid-cols-4">
          {WHERE.map(({ place, parts }) => (
            <div key={place} className="flex flex-col gap-3 bg-canvas p-6">
              <dt className="font-medium text-ink text-sm">{place}</dt>
              {parts.map((part) => (
                <dd key={part} className="text-ink-muted text-sm">
                  {part}
                </dd>
              ))}
            </div>
          ))}
        </dl>
      </Section>
    </Page>
  );
}
