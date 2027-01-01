import { type SchemeInfo, schemeById } from "../../chain/index.ts";
import { cn } from "../../lib/cn.ts";
import { formatInteger } from "../../lib/format.ts";
import { Badge, PROOF_SYSTEM_LABELS } from "../../ui/Badge.tsx";
import { Meter } from "../../ui/Meter.tsx";
import {
  type ChunkView,
  currentTx,
  type OperationView,
  operationTxs,
  type ProofView,
  proofSteps,
  type StepView,
} from "../activity/model.ts";
import { secondsText, stepText } from "../activity/narrator.ts";
import { StageDots } from "../activity/StageTrack.tsx";
import { LabLink } from "../hood/LabLink.tsx";
import { msText } from "./figures.ts";

/** The stub prover's local stages, in order (spec 8: placeholders of a stub). */
const LOCAL = ["load-prover", "compute-witness", "prove", "serialise"] as const;

/** Props of {@link ProofPipeline}. */
export type ProofPipelineProps = {
  op: OperationView;
  className?: string;
};

/**
 * The compact view of one "prove and submit": the prover's local stages,
 * then how the proof reaches the program. On the simulation the prover is a
 * stub with placeholder timings, and so marked; on devnet a real prover
 * reports only its start and its end (7.5). Inline, the proof is one
 * transaction. Uploaded (7.5), it is a grid of the proof's parts lighting up
 * through queued, sending, written and confirmed, then the one transaction
 * that checks the proof, pays and closes the upload.
 */
export function ProofPipeline({ op, className }: ProofPipelineProps) {
  const proof = op.proof;
  if (!proof) return null;
  const scheme = proof.scheme !== null ? schemeById(proof.scheme) : null;
  const steps = proofSteps(op);
  const chunked = proof.generated?.delivery === "chunked" || scheme?.delivery === "chunked";
  const parts = proof.chunkTotal || proof.generated?.chunks || 0;
  const txs = operationTxs(op);
  const finalTx = txs.find((t) => t.label === "submit-proof");
  const openTx = txs.find((t) => t.label === "open-proof-upload");
  return (
    <section
      aria-label={op.simulated ? "Proof pipeline, stub prover" : "Proof pipeline"}
      data-scheme={scheme?.key ?? "unknown"}
      className={cn(
        "@container/proof flex flex-col gap-5 rounded-lg border border-line border-dashed bg-surface p-4",
        className,
      )}
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-2">
          {scheme ? (
            <Badge tone={scheme.system} dot>
              {PROOF_SYSTEM_LABELS[scheme.system]}
            </Badge>
          ) : null}
          <span className="truncate font-medium text-ink text-sm">{scheme?.label ?? "Proof"}</span>
        </span>
        <span className="flex items-center gap-1.5">
          {op.simulated ? (
            <Badge appearance="outline" className="h-5 px-2 text-2xs">
              Stub prover
            </Badge>
          ) : (
            <Badge appearance="outline" className="h-5 px-2 text-2xs">
              Real proof
            </Badge>
          )}
        </span>
      </header>
      <p className="text-ink-muted text-xs">
        {op.simulated
          ? "On the simulation a stub stands in for the prover and the verifier: it checks the solution, waits through placeholder times and writes random bytes."
          : "The proof is made in this browser and checked by the program. The prover reports only when it starts and when it ends."}
      </p>

      {op.simulated ? (
        <ol
          aria-label="Prover stages"
          className="grid grid-cols-2 gap-3 @[28rem]/proof:grid-cols-4"
        >
          {LOCAL.map((kind, i) => (
            <LocalStep
              key={kind}
              index={i}
              label={stepText(kind)}
              step={steps[kind] ?? null}
              scheme={scheme}
            />
          ))}
        </ol>
      ) : (
        <RealProver step={steps.prove ?? null} system={scheme?.system ?? null} />
      )}

      {proof.generated ? (
        <p className="flex flex-wrap items-baseline gap-x-2 text-sm animate-enter">
          <span className="tabular font-mono text-ink">
            {formatInteger(proof.generated.bytes)} B
          </span>
          <span className="text-ink-muted">
            {`of ${proof.generated.stub ? "stub bytes" : "proof"}${
              proof.generated.provingMs !== null && !proof.generated.stub
                ? `, made in ${msText(proof.generated.provingMs)}`
                : ""
            }: ${
              proof.generated.delivery === "inline"
                ? "it fits one transaction next to the accounts."
                : `one transaction holds 1,232, so it is uploaded in ${
                    parts > 0 ? `${parts} parts` : "parts"
                  }.`
            }`}
          </span>
        </p>
      ) : null}

      {chunked ? (
        <>
          {openTx ? <MiniStage label="Open the upload and pay its deposit" tx={openTx} /> : null}
          <ChunkGrid proof={proof} scheme={scheme} />
        </>
      ) : null}

      <MiniStage
        label={
          chunked
            ? "Check the proof, pay one prize and return the deposit"
            : "Submit the proof and pay one prize"
        }
        tx={finalTx ?? null}
        pendingText={op.status === "running" ? "waiting for the proof" : "not sent"}
      />
      {op.status === "running" && !finalTx && currentTx(op) === null && !proof.generated ? (
        <span className="sr-only">Proving</span>
      ) : null}
      {scheme ? <LabLink system={scheme.system} /> : null}
    </section>
  );
}

function LocalStep({
  index,
  label,
  step,
  scheme,
}: {
  index: number;
  label: string;
  step: StepView | null;
  scheme: SchemeInfo | null;
}) {
  const fraction = step ? step.fraction : 0;
  const failed = step?.finished?.ok === false;
  const done = step?.finished?.ok === true;
  const running = step !== null && step.finished === null;
  const placeholder = placeholderMs(scheme, index);
  return (
    <li
      data-step={LOCAL[index]}
      data-state={failed ? "failed" : done ? "done" : running ? "running" : "waiting"}
      className="flex flex-col gap-1.5"
    >
      <span className="flex items-baseline justify-between gap-2">
        <span
          className={cn(
            "text-xs",
            failed ? "font-medium text-danger" : step ? "text-ink" : "text-ink-faint",
          )}
        >
          {label}
        </span>
        <span className="tabular font-mono text-[0.625rem] text-ink-faint">
          {placeholder !== null ? secondsText(placeholder / 1000) : ""}
        </span>
      </span>
      <Meter
        value={failed ? 1 : fraction}
        max={1}
        role="progressbar"
        label={`${label}, placeholder duration`}
        valueText={failed ? "failed" : `${Math.round(fraction * 100)} percent`}
        tone={failed ? "danger" : (scheme?.system ?? "accent")}
      />
    </li>
  );
}

/** A real prover's one stage: running until the proof is there; the time measured for the board size beside it. */
function RealProver({
  step,
  system,
}: {
  step: StepView | null;
  system: SchemeInfo["system"] | null;
}) {
  const failed = step?.finished?.ok === false;
  const done = step?.finished?.ok === true;
  const measured = typeof step?.detail.measuredMs === "number" ? step.detail.measuredMs : null;
  return (
    <div
      data-step="prove"
      data-state={failed ? "failed" : done ? "done" : step ? "running" : "waiting"}
      className="flex flex-col gap-1.5"
    >
      <span className="flex items-baseline justify-between gap-2">
        <span className={cn("text-xs", failed ? "font-medium text-danger" : "text-ink")}>
          Prove, in this browser
        </span>
        <span className="tabular font-mono text-[0.625rem] text-ink-faint">
          {measured !== null ? `measured ${msText(measured)}` : ""}
        </span>
      </span>
      <Meter
        value={failed || done ? 1 : 0}
        max={1}
        role="progressbar"
        label="Prove, in this browser"
        valueText={failed ? "failed" : done ? "done" : step ? "running" : "not started"}
        tone={failed ? "danger" : (system ?? "accent")}
      />
    </div>
  );
}

function placeholderMs(scheme: SchemeInfo | null, index: number): number | null {
  if (!scheme) return null;
  const s = scheme.stub;
  return [s.loadProverMs, s.witnessMs, s.proveMs, s.serialiseMs][index] ?? null;
}

const CELL: Record<ChunkView["stage"], string> = {
  queued: "border-line-strong border-dashed text-ink-faint",
  sending: "border-accent text-accent",
  written: "border-proof-stark/50 bg-proof-stark-soft text-proof-stark",
  confirmed: "border-proof-stark bg-proof-stark text-canvas",
  failed: "border-danger bg-danger-soft text-danger",
};

const STAGE_WORD: Record<ChunkView["stage"], string> = {
  queued: "queued",
  sending: "sending",
  written: "written",
  confirmed: "confirmed",
  failed: "failed",
};

/** A cell per part of the proof, lighting up as its transaction moves: queued, sending, written, confirmed. */
export function ChunkGrid({ proof, scheme }: { proof: ProofView; scheme: SchemeInfo | null }) {
  const total = proof.chunkTotal || proof.generated?.chunks || 0;
  const counts = proof.chunkCounts;
  const cells: ChunkView[] =
    proof.chunks.length > 0
      ? proof.chunks.slice()
      : Array.from({ length: total }, (_, index) => ({
          index,
          stage: "queued" as const,
          txId: null,
          offset: 0,
          bytes: 0,
        }));
  const done = counts.confirmed === total && total > 0;
  return (
    <section aria-label="Upload in parts" className="flex flex-col gap-3">
      <header className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h4 className="font-medium text-ink text-sm">
          Upload in {total || "…"} parts
          {scheme?.stub.chunkBytes ? (
            <span className="ml-2 font-normal text-ink-faint text-xs">
              up to {formatInteger(scheme.stub.chunkBytes)} B each
            </span>
          ) : null}
        </h4>
        <span className="tabular font-mono text-ink-faint text-xs">
          {counts.confirmed}/{total} confirmed
        </span>
      </header>
      <ol
        aria-label={`${counts.confirmed} of ${total} parts confirmed, ${counts.sending} sending`}
        className="grid grid-cols-[repeat(auto-fill,minmax(1.75rem,1fr))] gap-1"
      >
        {cells.map((c) => (
          <li
            key={c.index}
            data-chunk={c.index}
            data-stage={c.stage}
            aria-label={`Part ${c.index + 1}: ${STAGE_WORD[c.stage]}`}
            className={cn(
              "relative grid aspect-square place-items-center rounded-xs border font-mono text-[0.5625rem] tabular",
              "transition-[background-color,border-color,color] duration-(--dur-base) ease-out",
              CELL[c.stage],
            )}
          >
            {c.stage === "sending" ? (
              <span
                aria-hidden="true"
                className="absolute inset-0 animate-[sb-chunk-live_1.2s_var(--ease-in-out)_infinite] rounded-xs bg-accent-soft"
              />
            ) : null}
            <span className="relative">{c.index + 1}</span>
          </li>
        ))}
      </ol>
      <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {(["queued", "sending", "written", "confirmed"] as const).map((stage) => (
          <div key={stage} className="flex items-center gap-1.5">
            <span aria-hidden="true" className={cn("size-2.5 rounded-[2px] border", CELL[stage])} />
            <dt className="text-ink-muted">{STAGE_WORD[stage]}</dt>
            <dd className="tabular font-mono text-ink">{counts[stage]}</dd>
          </div>
        ))}
        {counts.failed > 0 ? (
          <div className="flex items-center gap-1.5">
            <span aria-hidden="true" className={cn("size-2.5 rounded-[2px] border", CELL.failed)} />
            <dt className="text-danger">failed</dt>
            <dd className="tabular font-mono text-danger">{counts.failed}</dd>
          </div>
        ) : null}
      </dl>
      {done ? (
        <p className="text-ink-muted text-xs animate-enter">
          Every part is written. One more transaction checks the whole proof.
        </p>
      ) : null}
    </section>
  );
}

function MiniStage({
  label,
  tx,
  pendingText = "waiting",
}: {
  label: string;
  tx: ReturnType<typeof currentTx>;
  pendingText?: string;
}) {
  return (
    <div
      className={cn(
        "flex items-center justify-between gap-3 rounded-md border px-3 py-2 text-xs",
        tx?.status === "failed"
          ? "border-danger/35 bg-danger-soft"
          : tx?.status === "succeeded"
            ? "border-line bg-sunken"
            : "border-line border-dashed",
      )}
    >
      <span className={cn("min-w-0", tx ? "text-ink" : "text-ink-faint")}>{label}</span>
      {tx ? <StageDots tx={tx} /> : <span className="text-ink-faint">{pendingText}</span>}
    </div>
  );
}
