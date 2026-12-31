import {
  MAX_COMPUTE_UNITS_PER_TRANSACTION,
  type SchemeInfo,
  schemeById,
  VERIFY_STEP_COMPUTE_LIMIT,
} from "../../chain/index.ts";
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
  type VerifyStepView,
} from "../activity/model.ts";
import { secondsText, stepText } from "../activity/narrator.ts";
import { StageDots } from "../activity/StageTrack.tsx";
import { LabLink } from "../hood/LabLink.tsx";
import { msText, verifyStepTopic } from "./figures.ts";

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
 * transaction. Chunked (the simulation's STARK preview), it is a grid of
 * chunk cells lighting up through queued, sending, written and confirmed,
 * four in flight, then the verification steps with their compute units, then
 * the final submission.
 */
export function ProofPipeline({ op, className }: ProofPipelineProps) {
  const proof = op.proof;
  if (!proof) return null;
  const scheme = proof.scheme !== null ? schemeById(proof.scheme) : null;
  const steps = proofSteps(op);
  const chunked = proof.generated?.delivery === "chunked" || scheme?.delivery === "chunked";
  const txs = operationTxs(op);
  const finalTx = txs.find(
    (t) => t.label === "submit-proof" || t.label === "submit-buffered-proof",
  );
  const openTx = txs.find((t) => t.label === "open-proof-buffer");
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
            <>
              {scheme?.built === false ? (
                <Badge appearance="outline" className="h-5 px-2 text-2xs">
                  Preview
                </Badge>
              ) : null}
              <Badge appearance="outline" className="h-5 px-2 text-2xs">
                Stub prover
              </Badge>
            </>
          ) : (
            <Badge appearance="outline" className="h-5 px-2 text-2xs">
              Real proof
            </Badge>
          )}
        </span>
      </header>
      <p className="text-ink-muted text-xs">
        {op.simulated
          ? `On the simulation a stub stands in for the prover and the verifier: it checks the solution, waits through placeholder times and writes random bytes.${scheme?.built === false ? " This scheme is a preview: it is not built, and its delivery below illustrates the design of spec 15.2." : ""}`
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
            {!proof.generated.stub
              ? `of proof${proof.generated.provingMs !== null ? `, made in ${msText(proof.generated.provingMs)}` : ""}: it fits one transaction next to the accounts.`
              : proof.generated.delivery === "inline"
                ? "of stub bytes: it fits one transaction next to the accounts."
                : `of stub bytes: over the 1,232-byte limit, so ${proof.generated.chunks} chunks.`}
          </span>
        </p>
      ) : null}

      {chunked ? (
        <>
          {openTx ? (
            <MiniStage label="Open a proof buffer bound to the solver" tx={openTx} />
          ) : null}
          <ChunkGrid proof={proof} scheme={scheme} />
          <VerifySteps proof={proof} scheme={scheme} />
        </>
      ) : null}

      <MiniStage
        label={
          chunked
            ? "Finish: checks again, then pay one prize"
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

/** A cell per chunk, lighting up as its transaction moves: queued, sending, written, confirmed. */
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
    <section aria-label="Chunked upload" className="flex flex-col gap-3">
      <header className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h4 className="font-medium text-ink text-sm">
          Upload in {total || "…"} chunks
          {scheme?.stub.chunkBytes ? (
            <span className="ml-2 font-normal text-ink-faint text-xs">
              {formatInteger(scheme.stub.chunkBytes)} B each, 4 in flight
            </span>
          ) : null}
        </h4>
        <span className="tabular font-mono text-ink-faint text-xs">
          {counts.confirmed}/{total} confirmed
        </span>
      </header>
      <ol
        aria-label={`${counts.confirmed} of ${total} chunks confirmed, ${counts.sending} sending`}
        className="grid grid-cols-[repeat(auto-fill,minmax(1.75rem,1fr))] gap-1"
      >
        {cells.map((c) => (
          <li
            key={c.index}
            data-chunk={c.index}
            data-stage={c.stage}
            aria-label={`Chunk ${c.index + 1}: ${STAGE_WORD[c.stage]}`}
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
          Every chunk is in the buffer. Spec 15.7 puts a full-size proof at about a hundred upload
          transactions; the stub keeps it to {total}.
        </p>
      ) : null}
    </section>
  );
}

const STEP_CELL: Record<VerifyStepView["stage"] | "waiting", string> = {
  waiting: "border-line-strong border-dashed text-ink-faint",
  sending: "border-accent text-ink",
  passed: "border-proof-stark/50 bg-proof-stark-soft text-ink",
  confirmed: "border-proof-stark bg-proof-stark text-canvas",
  failed: "border-danger bg-danger-soft text-danger",
};

/** The verification transactions, each with its compute units. */
export function VerifySteps({ proof, scheme }: { proof: ProofView; scheme: SchemeInfo | null }) {
  const total = proof.verifyTotal || scheme?.stub.verifyTransactions || 0;
  if (total <= 1) return null;
  const per = scheme ? Math.ceil(scheme.stub.verifyComputeUnits / total) : 0;
  const steps = Array.from({ length: total }, (_, i) => proof.verifySteps[i] ?? null);
  const units = steps.reduce((sum, s) => sum + (s?.stage === "confirmed" ? s.computeUnits : 0), 0);
  return (
    <section aria-label="Verification steps" className="flex flex-col gap-3">
      <header className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h4 className="font-medium text-ink text-sm">
          Verify over {total} transactions
          <span className="ml-2 font-normal text-ink-faint text-xs">
            placeholder compute, at most {formatInteger(VERIFY_STEP_COMPUTE_LIMIT)} each
          </span>
        </h4>
        <span className="tabular font-mono text-ink-faint text-xs">
          {formatInteger(units)} / {formatInteger(per * total)} CU
        </span>
      </header>
      <ol className="grid grid-cols-2 gap-2 @[28rem]/proof:grid-cols-4">
        {steps.map((s, i) => {
          const stage = s?.stage ?? "waiting";
          return (
            <li
              // Steps are numbered positions of one verification.
              // biome-ignore lint/suspicious/noArrayIndexKey: positional steps
              key={i}
              data-verify={i}
              data-stage={stage}
              className={cn(
                "flex flex-col gap-1 rounded-md border px-2.5 py-2 transition-[background-color,border-color,color] duration-(--dur-base)",
                STEP_CELL[stage],
              )}
            >
              <span className="text-xs">Step {i + 1}</span>
              <span className="text-[0.625rem] leading-tight">{verifyStepTopic(i, total)}</span>
              <span className="tabular font-mono text-[0.625rem] opacity-80">
                {formatInteger(s?.computeUnits ?? per)} CU
              </span>
              <span className="text-[0.625rem] opacity-80">{stage}</span>
            </li>
          );
        })}
      </ol>
      <p className="text-ink-muted text-xs">
        The chunks were for the proof's size; these steps assume its verification needs more compute
        than the {formatInteger(MAX_COMPUTE_UNITS_PER_TRANSACTION)} one transaction allows. The
        placeholder total is spec 15.7's 9.4 million, the target of Mosaic's unfinished FRI-STARK
        verifier, not a Plonky3 figure. Two verifiers of other statements in 15.4 fit one
        transaction after their upload. No reusable verifier exists; these steps are illustrative.
      </p>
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
