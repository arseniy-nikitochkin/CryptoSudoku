import { createFileRoute } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Page } from "../layout/Page.tsx";
import { cn } from "../lib/cn.ts";
import { pageHead } from "../lib/head.ts";
import { Badge, PROOF_SYSTEM_LABELS, type ProofSystem, toneClasses } from "../ui/Badge.tsx";
import { ButtonLink } from "../ui/Button.tsx";
import { IconArrowRight } from "../ui/icons.tsx";
import { HeroBoard } from "./-components/HeroBoard.tsx";
import { Lifecycle } from "./-components/Lifecycle.tsx";

export const Route = createFileRoute("/")({
  head: () => pageHead({ path: "/" }),
  component: Landing,
});

const FACTS: Array<[string, string]> = [
  ["Boards", "4×4 · 9×9 · 16×16"],
  ["Winners", "1 to 32"],
  ["Prize", "SOL or a token"],
];

const COMMIT_REVEAL_STEPS: Array<[string, string]> = [
  ["Commit", "Send a hash of your solution, bound to your wallet. It gives nothing away."],
  ["Wait out the gap", "Commits close at the deadline. Reveals open 60 seconds later."],
  [
    "Reveal and claim",
    "The program checks the hash and the rules. The earliest valid commits win.",
  ],
];

const PROOF_STEPS: Array<[string, string]> = [
  [
    "Prove in the browser",
    "The solution never leaves the page. Only a proof made for your wallet does.",
  ],
  ["Send the proof", "The program verifies it and gives you the next free winner slot."],
  ["Paid at once", "No commit, no reveal, no waiting. One slot per wallet."],
];

/** Schedule bounds of spec 5.2. */
const SCHEDULE: Array<[string, string]> = [
  ["Gap", "60 s"],
  ["Reveal window", "≥ 1 h"],
  ["Schedule", "≤ 365 days"],
];

/**
 * Verification cost on Solana: Groth16's and PLONK's measured, the whole
 * instruction that checks a proof and pays, from the smallest board to the largest each has
 * (docs/compute.md). The STARK's 4x4 proof is uploaded in about 50 transactions first.
 */
const PROOF_SYSTEMS: Array<[ProofSystem, string]> = [
  ["groth16", "90k–131k CU"],
  ["plonk", "382k–409k CU"],
  ["stark", "509k–520k CU, after an upload"],
];

function Landing() {
  return (
    <Page className="flex flex-col gap-24 @4xl/main:gap-32">
      <section
        aria-labelledby="hero-title"
        className="grid items-center gap-14 @4xl/main:grid-cols-[minmax(0,1fr)_minmax(0,25rem)] @6xl/main:grid-cols-[minmax(0,1fr)_minmax(0,28rem)] @6xl/main:gap-24"
      >
        <div className="flex flex-col gap-8">
          <p className="eyebrow">Sudoku bounties on Solana</p>
          <h1
            id="hero-title"
            className="max-w-[16ch] font-light text-4xl text-ink tracking-[-0.03em]"
          >
            Post a sudoku. The first to solve it share the prize.
          </h1>
          <p className="max-w-[34rem] text-ink-muted text-lg leading-relaxed">
            Anyone can fund a puzzle in SOL or a token, and the first N solvers split it equally.
            The program checks every solution and pays the winners itself, with no server and no
            judge in between.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <ButtonLink
              to="/bounties"
              variant="primary"
              size="lg"
              trailingIcon={<IconArrowRight size={16} />}
            >
              Solve a bounty
            </ButtonLink>
            <ButtonLink to="/create" variant="quiet" size="lg">
              Create a bounty
            </ButtonLink>
          </div>
          <dl className="mt-4 grid max-w-[34rem] gap-3 border-line border-t pt-5 @lg/main:grid-cols-3 @lg/main:gap-6">
            {FACTS.map(([label, value]) => (
              <div
                key={label}
                className="flex items-baseline justify-between gap-4 @lg/main:flex-col @lg/main:justify-start @lg/main:gap-1.5"
              >
                <dt className="eyebrow">{label}</dt>
                <dd className="tabular font-mono text-ink text-sm">{value}</dd>
              </div>
            ))}
          </dl>
        </div>
        <HeroBoard className="mx-auto w-full max-w-[22rem] @4xl/main:max-w-none" />
      </section>

      <section aria-labelledby="routes-title" className="flex flex-col gap-10">
        <SectionHeading
          id="routes-title"
          eyebrow="Two ways in"
          title="Prove you solved it without showing the solution."
        />
        <div className="grid gap-px overflow-hidden rounded-lg border border-line bg-line @3xl/main:grid-cols-2">
          <AdmissionRoute
            title="Commit-reveal"
            status={
              <Badge tone="success" dot>
                Available
              </Badge>
            }
            lead="A solution is sealed first and shown later, so nobody can copy it in between."
            steps={COMMIT_REVEAL_STEPS}
            footer={
              <ul className="flex flex-wrap gap-x-6 gap-y-3" aria-label="Schedule bounds">
                {SCHEDULE.map(([label, value]) => (
                  <li key={label} className="flex items-center gap-2 text-sm">
                    <span className="text-ink-muted">{label}</span>
                    <span className="tabular font-mono text-ink text-xs">{value}</span>
                  </li>
                ))}
              </ul>
            }
          />
          <AdmissionRoute
            title="Zero-knowledge proof"
            status={
              <Badge tone="success" dot>
                Available
              </Badge>
            }
            lead="A proof convinces the program the board is solved while the solution stays private."
            steps={PROOF_STEPS}
            footer={
              <ul className="flex flex-wrap gap-x-6 gap-y-3" aria-label="Proof systems">
                {PROOF_SYSTEMS.map(([system, cost]) => (
                  <li key={system} className="flex items-center gap-2 text-sm">
                    <span className={cn("size-2 rounded-full", toneClasses[system].dot)} />
                    <span className={toneClasses[system].text}>{PROOF_SYSTEM_LABELS[system]}</span>
                    <span className="tabular font-mono text-ink-faint text-xs">{cost}</span>
                  </li>
                ))}
              </ul>
            }
          />
        </div>
        <p className="text-ink-faint text-xs">
          Groth16's and PLONK's costs are measured, for the program's whole proof instruction. So is
          STARK's, which changes a little with each proof.
        </p>
      </section>

      <section aria-labelledby="lifecycle-title" className="flex flex-col gap-12">
        <SectionHeading
          id="lifecycle-title"
          eyebrow="The life of a bounty"
          title="Two deadlines and the clock decide every phase."
        />
        <Lifecycle />
      </section>
    </Page>
  );
}

function SectionHeading({ id, eyebrow, title }: { id: string; eyebrow: string; title: string }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="eyebrow">{eyebrow}</p>
      <h2 id={id} className="max-w-[24ch] font-light text-2xl text-ink tracking-tight">
        {title}
      </h2>
    </div>
  );
}

/**
 * One admission route: its name and status, a line on how it works, three numbered steps.
 * Side by side, both routes share five rows (header, three steps, footer), so they line up.
 */
function AdmissionRoute({
  title,
  status,
  lead,
  steps,
  footer,
}: {
  title: string;
  status: ReactNode;
  lead: string;
  steps: Array<[string, string]>;
  footer?: ReactNode;
}) {
  return (
    <article className="flex flex-col gap-8 bg-canvas p-6 sm:p-8 @3xl/main:row-span-5 @3xl/main:grid @3xl/main:grid-rows-subgrid @5xl/main:p-10">
      <header className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-medium text-ink text-lg">{title}</h3>
          {status}
        </div>
        <p className="max-w-[40ch] text-ink-muted text-sm">{lead}</p>
      </header>
      <ol className="flex flex-col gap-6 @3xl/main:row-span-3 @3xl/main:grid @3xl/main:grid-rows-subgrid">
        {steps.map(([name, text], i) => (
          <li key={name} className="grid grid-cols-[3rem_1fr] gap-x-3">
            <span className="tabular font-extralight text-3xl text-ink-faint leading-none">
              {String(i + 1).padStart(2, "0")}
            </span>
            <span className="flex flex-col gap-1">
              <span className="font-medium text-ink text-sm">{name}</span>
              <span className="text-ink-muted text-sm">{text}</span>
            </span>
          </li>
        ))}
      </ol>
      {footer ? (
        <div className="mt-auto border-line border-t pt-5 @3xl/main:mt-0">{footer}</div>
      ) : null}
    </article>
  );
}
