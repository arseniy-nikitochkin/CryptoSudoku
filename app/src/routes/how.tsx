import { createFileRoute } from "@tanstack/react-router";
import { Suspense, useState } from "react";
import { HowFrame } from "../features/how/HowFrame.tsx";
import { Page, PageHeader, Section } from "../layout/Page.tsx";
import { pageHead } from "../lib/head.ts";
import { intentHandlers, lazyWithPreload, preloadable, usePreloadOnIdle } from "../lib/preload.ts";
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
