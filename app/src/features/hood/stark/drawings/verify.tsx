/**
 * On-chain verification, one drawing per step: eight transaction cards, each
 * with its compute against the transaction limit, and the current step's
 * checks. The grouping and order are illustrative and the compute is the
 * stub's placeholder (spec 8).
 */

import type { ComponentType } from "react";
import { MAX_COMPUTE_UNITS_PER_TRANSACTION } from "../../../../chain/program.ts";
import { VERIFY_STEP_COMPUTE_LIMIT } from "../../../../chain/schemes.ts";
import { formatInteger, shortenAddress } from "../../../../lib/format.ts";
import { verifyStepTopic } from "../../../proof/figures.ts";
import { queryStepsTitle, verifyStepTitle } from "../titles.ts";
import type { StarkCheck, StarkVerifyStep } from "../types.ts";
import { STEP_COMPUTE_UNITS } from "../verifier.ts";
import { easeOut, n2, span } from "./geometry.ts";
import {
  CheckMark,
  CrossMark,
  Eyebrow,
  Label,
  lineCount,
  Para,
  STARK,
  StarkSvg,
  useNarrow,
  X0,
  X1,
} from "./kit.tsx";
import {
  STUB_VERIFY_STEPS,
  type StarkDrawingProps,
  type StarkFrame,
  shownProgress,
} from "./props.ts";

const CARD_Y = 42;
const CARD_H = 42;
const PANEL_Y = 108;
const BAR_Y = 158;
const CHECKS_Y = 204;
const SUB = ["₀", "₁", "₂", "₃"];
const HEIGHT = 306;
/** Narrow: the drawing is this wide, laid out top to bottom, and stacks as one panel. */
const NARROW_W = 290;
const FOOT =
  "The grouping into 8 steps and their order are illustrative; the compute is the stub's placeholder.";

/** The drawing's width, wide or narrow. */
interface Frame {
  readonly narrow: boolean;
  readonly w: number;
  readonly right: number;
}

function useFrame(): Frame {
  const narrow = useNarrow();
  const w = narrow ? NARROW_W : X1 - X0;
  return { narrow, w, right: X0 + w };
}

/** Props of a verification step's drawing: which step, from 0. */
export interface VerifyDrawingProps extends StarkDrawingProps {
  readonly step: number;
}

type CardState = "upcoming" | "active" | "passed" | "failed" | "not-reached";

/** Splits text into lines of at most `max` characters, at spaces. */
export function wrapText(text: string, max: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line && line.length + 1 + word.length > max) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/** A check's row in the step's grid: what it checks, without the query. */
function rowLabel(c: StarkCheck): string {
  switch (c.kind) {
    case "trace-path":
      return "trace row and path";
    case "quotient-path":
      return "quotient row and path";
    case "fri-path":
      return `FRI ${c.round} pair and path`;
    case "deep":
      return "D(x) = FRI 0 value";
    case "fold":
      return `fold ${(c.round ?? 1) - 1} → ${c.round}`;
    case "final-value":
      return "fold 3 → final";
    default:
      return c.label;
  }
}

function cardStates(props: VerifyDrawingProps): { states: CardState[]; cu: (number | null)[] } {
  const { run, live, step, frame } = props;
  if (run?.verification) {
    const steps = run.verification.steps;
    return {
      states: steps.map((s, i) => {
        if (s.outcome === "not-reached") return "not-reached";
        if (i < step) return s.outcome === "fail" ? "failed" : "passed";
        if (i > step) return "upcoming";
        if (frame.status === "done" || frame.status === "failed")
          return s.outcome === "fail" ? "failed" : "passed";
        return "active";
      }),
      cu: steps.map((s) => (s.outcome === "not-reached" ? null : s.computeUnits)),
    };
  }
  if (run)
    return { states: Array.from({ length: STUB_VERIFY_STEPS }, () => "not-reached"), cu: [] };
  const total = live?.verifyTotal ?? STUB_VERIFY_STEPS;
  const steps = live?.verifySteps ?? [];
  return {
    states: Array.from({ length: total }, (_, i) => {
      const s = steps[i]?.stage ?? "pending";
      if (s === "failed") return "failed";
      if (s === "passed" || s === "confirmed") return "passed";
      if (s === "sending") return "active";
      return live?.outcome === "rejected" ? "not-reached" : "upcoming";
    }),
    cu: Array.from({ length: total }, (_, i) => steps[i]?.computeUnits ?? null),
  };
}

export function describeVerifyStep(props: VerifyDrawingProps): string {
  const { run, live, step } = props;
  const total = run ? STUB_VERIFY_STEPS : (live?.verifyTotal ?? STUB_VERIFY_STEPS);
  const topic = verifyStepTopic(step, total);
  const units = run ? STEP_COMPUTE_UNITS : (live?.verifySteps[step]?.computeUnits ?? null);
  const compute = units === null ? "" : `, ${formatInteger(units)} units,`;
  const head = `Verification step ${step + 1} of ${total}: ${topic}. Each step is one transaction; its compute${compute} is the stub's placeholder, under the ${formatInteger(VERIFY_STEP_COMPUTE_LIMIT)} a step may use and the ${formatInteger(MAX_COMPUTE_UNITS_PER_TRANSACTION)} a transaction allows. The grouping and order are illustrative.`;
  const s = run?.verification?.steps[step];
  if (!run)
    return `${head} The stub verifies nothing: the steps are real transactions, the checks are drawn, not computed.`;
  if (!s) return `${head} Not reached: there is no proof to verify.`;
  if (s.outcome === "not-reached")
    return `${head} Not reached: an earlier step failed, so this transaction is never sent.`;
  const checks = s.checks.map((c) => `${c.label}: ${c.pass ? "passes" : "fails"}`).join("; ");
  const div =
    step === 0 && run.divergence
      ? ` The proof was made for ${run.statement.wallet.address} and is checked with ${run.statement.verifierWallet.address}: the transcripts diverge at event ${run.divergence.index}, the ${run.divergence.label}, so ζ is ${run.divergence.challenges.find((c) => c.symbol === "ζ")?.verifier} instead of ${run.divergence.challenges.find((c) => c.symbol === "ζ")?.prover}.`
      : "";
  return `${head} ${s.summary} ${checks}.${div}`;
}

export function VerifyDrawing(props: VerifyDrawingProps) {
  const { run, frame, live, step } = props;
  const p = shownProgress(props);
  const fr = useFrame();
  const total = run ? STUB_VERIFY_STEPS : (live?.verifyTotal ?? STUB_VERIFY_STEPS);
  const { states, cu } = cardStates(props);
  const s = run?.verification?.steps[step] ?? null;
  const reached = run ? s !== null && s.outcome !== "not-reached" : true;
  const mode = run ? (reached ? "computed" : "not-reached") : "drawn";
  const units = run ? (s && reached ? s.computeUnits : 0) : (cu[step] ?? 0);
  const bar = easeOut(span(p, 0.08, 0.45));
  const scale = (n: number) => (n / MAX_COMPUTE_UNITS_PER_TRANSACTION) * fr.w;
  const summary = s
    ? s.summary
    : run
      ? ""
      : "The stub runs this step as a real transaction; it checks nothing of a proof.";
  const lines = fr.narrow ? wrapText(summary, 54).slice(0, 3) : wrapText(summary, 92).slice(0, 2);
  // Wide: fixed rows. Narrow: each part under the one before.
  const barY = fr.narrow ? PANEL_Y + 16 + lines.length * 12 + 26 : BAR_Y;
  const checksY = fr.narrow ? barY + 48 : CHECKS_Y;
  const checksH = run && s && reached ? checksHeight(run, s, fr) : fr.narrow ? 30 : 0;
  const footY = fr.narrow ? checksY + checksH + 14 : HEIGHT - 8;
  const height = fr.narrow ? footY + 30 : HEIGHT;

  const body = (
    <g>
      <Eyebrow x={X0} y={30}>
        {`On-chain verification · step ${step + 1} of ${total}`}
      </Eyebrow>

      {/* The transactions. */}
      <StepCards
        states={states}
        cu={cu}
        current={(i) => i === step}
        bar={(i) => (i === step ? bar : 1)}
        mark={(i) => (i === step ? span(p, 0.85, 1) : 1)}
        pulse={n2(0.4 + 0.6 * Math.abs(Math.sin(p * Math.PI * 3)))}
        w={fr.w}
      />

      {/* The current step. */}
      <Label x={X0} y={PANEL_Y} size={12} className="fill-ink" weight="medium">
        {verifyStepTopic(step, total)}
      </Label>
      {lines.map((line, k) => (
        <Label key={line} x={X0} y={PANEL_Y + 16 + k * 12} size={9.5} className="fill-ink-faint">
          {line}
        </Label>
      ))}

      {/* Compute against the limits. */}
      <g opacity={reached ? undefined : 0.5}>
        <rect x={X0} y={barY} width={fr.w} height={8} rx={4} className="fill-sunken" />
        {units > 0 ? (
          <rect
            x={X0}
            y={barY}
            width={n2(scale(units) * bar)}
            height={8}
            rx={4}
            className={s?.outcome === "fail" ? "fill-danger" : STARK.fill}
          />
        ) : null}
        <path
          d={`M${n2(X0 + scale(VERIFY_STEP_COMPUTE_LIMIT))} ${barY - 4}V${barY + 12}`}
          strokeWidth={1}
          strokeDasharray="2 2"
          className="stroke-ink-muted"
        />
        <Label x={X0} y={barY + 22} size={9} className="fill-ink-muted" mono>
          {units > 0
            ? `${formatInteger(Math.round(units * bar))} CU${fr.narrow ? "" : " · placeholder"}`
            : "compute not reported"}
        </Label>
        <Label
          x={X0 + scale(VERIFY_STEP_COMPUTE_LIMIT) - 5}
          y={barY - 6}
          size={9}
          anchor="end"
          className="fill-ink-faint"
          mono
        >
          1.2M per step
        </Label>
        <Label x={fr.right} y={barY + 22} size={9} anchor="end" className="fill-ink-faint" mono>
          {fr.narrow ? "1.4M per tx" : "1.4M per transaction"}
        </Label>
      </g>

      {run && s && reached ? <Checks run={run} s={s} p={p} y0={checksY} fr={fr} /> : null}
      {!run ? (
        <Para x={X0} y={checksY + 10} width={fr.w}>
          The checks are drawn, not computed: the stub's verifier counts placeholder compute.
        </Para>
      ) : null}
      {fr.narrow ? (
        <Para x={X0} y={footY} width={fr.w} size={9}>
          {FOOT}
        </Para>
      ) : (
        <Label x={X0} y={footY} size={9} className="fill-ink-faint">
          {FOOT}
        </Label>
      )}
    </g>
  );

  return (
    <StarkSvg
      stage={`verify-${step + 1}`}
      status={frame.status}
      title={verifyStepTitle(step, total)}
      desc={describeVerifyStep(props)}
      mode={mode}
      height={height}
      tag={mode === "computed" ? "toy proof · placeholder compute" : undefined}
      reason={
        s ? "Not reached: an earlier step failed." : "Not reached: there is no proof to verify."
      }
      panels={[{ key: "step", box: [16, 18, X0 + NARROW_W + 8, height - 4], node: body }]}
    >
      {body}
    </StarkSvg>
  );
}

/** Height of a step's checks below their first line. */
function checksHeight(
  run: NonNullable<StarkDrawingProps["run"]>,
  s: StarkVerifyStep,
  fr: Frame,
): number {
  if (s.index === 0) {
    const divergence = run.divergence ? (fr.narrow ? 96 : 84) : 0;
    return fr.narrow ? s.checks.length * 30 + divergence - 30 + 20 : 40 + divergence;
  }
  return 18 + gridRows(s, fr).height;
}

/** The row of transaction cards, one per step, each with its compute. */
function StepCards({
  states,
  cu,
  current,
  bar,
  mark,
  pulse,
  w,
}: {
  states: readonly CardState[];
  cu: readonly (number | null)[];
  /** Whether a step is the one, or one of those, this drawing is about. */
  current: (i: number) => boolean;
  /** How much of a step's compute bar is drawn. */
  bar: (i: number) => number;
  /** How much of a failed step's cross is drawn. */
  mark: (i: number) => number;
  /** The opacity of an active step's dot. */
  pulse: number | string;
  /** The row's width. */
  w: number;
}) {
  const pitch = (w + 4) / Math.max(1, states.length);
  const cardW = pitch - 4;
  return (
    <g>
      {states.map((state, i) => {
        const x = X0 + i * pitch;
        const here = current(i);
        const used = cu[i] ?? null;
        const box =
          state === "failed"
            ? "fill-danger-soft stroke-danger"
            : state === "not-reached"
              ? "fill-canvas stroke-line"
              : here
                ? `${STARK.soft} ${STARK.stroke}`
                : state === "passed"
                  ? "fill-surface stroke-line-strong"
                  : "fill-canvas stroke-line";
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: steps are positional
          <g key={i} opacity={state === "not-reached" ? 0.5 : undefined}>
            <rect
              x={n2(x)}
              y={CARD_Y}
              width={n2(cardW)}
              height={CARD_H}
              rx={6}
              strokeWidth={here ? 1.4 : 1}
              strokeDasharray={state === "not-reached" || state === "upcoming" ? "2 3" : undefined}
              className={box}
            />
            <Label
              x={x + 7}
              y={CARD_Y + 15}
              size={10}
              className={here ? "fill-ink" : "fill-ink-muted"}
              mono
              weight={here ? "medium" : undefined}
            >
              {String(i + 1)}
            </Label>
            {state === "passed" ? (
              <CheckMark
                x={x + cardW - 10}
                y={CARD_Y + 11}
                s={8}
                t={1}
                className="stroke-success"
              />
            ) : null}
            {state === "failed" ? (
              <CrossMark
                x={x + cardW - 10}
                y={CARD_Y + 11}
                s={7}
                t={mark(i)}
                className="stroke-danger"
              />
            ) : null}
            {state === "active" && here ? (
              <circle
                cx={n2(x + cardW - 10)}
                cy={CARD_Y + 11}
                r={2.5}
                className={STARK.fill}
                opacity={pulse}
              />
            ) : null}
            <rect
              x={n2(x + 6)}
              y={CARD_Y + CARD_H - 10}
              width={n2(cardW - 12)}
              height={3}
              rx={1.5}
              className="fill-line"
            />
            {used !== null && state !== "upcoming" ? (
              <rect
                x={n2(x + 6)}
                y={CARD_Y + CARD_H - 10}
                width={n2((cardW - 12) * (used / MAX_COMPUTE_UNITS_PER_TRANSACTION) * bar(i))}
                height={3}
                rx={1.5}
                className={state === "failed" ? "fill-danger" : STARK.fill}
              />
            ) : null}
          </g>
        );
      })}
    </g>
  );
}

function Checks({
  run,
  s,
  p,
  y0,
  fr,
}: {
  run: NonNullable<StarkDrawingProps["run"]>;
  s: StarkVerifyStep;
  p: number;
  /** The checks' first line. */
  y0: number;
  fr: Frame;
}) {
  const CHECKS_Y = y0;
  const tick = span(p, 0.2, 0.88);
  const firstFail = s.checks.findIndex((c) => !c.pass);
  const ran = (k: number) => firstFail < 0 || k <= firstFail;
  const at = (k: number, n: number) => span(tick, k / n, (k + 1) / n);

  if (s.index === 0) {
    const zeta = run.divergence?.challenges.find((c) => c.symbol === "ζ");
    return (
      <g>
        {s.checks.map((c, k) => {
          const t = at(k, s.checks.length);
          const y = CHECKS_Y - 4 + k * (fr.narrow ? 30 : 16);
          if (!ran(k)) {
            return fr.narrow ? (
              <Para key={c.id} x={X0 + 18} y={y} width={fr.w - 18} size={9.5}>
                {`${c.label}: not run, the transaction stops at the first failure`}
              </Para>
            ) : (
              <Label key={c.id} x={X0 + 18} y={y} size={9.5} className="fill-ink-faint">
                {`${c.label}: not run, the transaction stops at the first failure`}
              </Label>
            );
          }
          return (
            <g key={c.id} opacity={t > 0 ? undefined : 0.35}>
              {c.pass ? (
                <CheckMark x={X0 + 6} y={y - 3.5} s={9} t={t * 1.4} className="stroke-success" />
              ) : (
                <CrossMark x={X0 + 6} y={y - 3.5} s={8} t={t * 1.4} className="stroke-danger" />
              )}
              <Label
                x={X0 + 18}
                y={y}
                size={10}
                className={c.pass ? "fill-ink" : "fill-danger"}
                weight="medium"
              >
                {c.label}
              </Label>
              <Label
                x={fr.narrow ? X0 + 18 : X0 + 140}
                y={fr.narrow ? y + 13 : y}
                size={9}
                className="fill-ink-muted"
                mono
              >
                {c.kind === "out-of-domain" && run.verification?.outOfDomain
                  ? `ζ = ${run.verification.outOfDomain.zeta}: C(ζ) = ${run.verification.outOfDomain.composition}, Q(ζ)·(ζ¹⁶−1) = ${run.verification.outOfDomain.expected}`
                  : c.kind === "grinding"
                    ? `nonce ${run.prover?.grinding.nonce ?? ""}: ${c.pass ? "8 zero bits" : c.actual}`
                    : `${formatInteger(run.proof?.size ?? 0)} B, fixed layout`}
              </Label>
            </g>
          );
        })}
        {run.divergence && zeta ? (
          <Divergence run={run} y={CHECKS_Y + (fr.narrow ? 76 : 40)} p={p} fr={fr} />
        ) : null}
      </g>
    );
  }

  // Query batches and the final step: a grid of rows by query.
  const { rows, ys } = gridRows(s, fr);
  const colX = (q: number) => (fr.narrow ? X0 + 132 + q * 44 : X0 + 214 + q * 58);
  const order = s.checks;
  return (
    <g>
      {[0, 1, 2, 3].map((q) => {
        const at = run.verification?.queries[q]?.position ?? "";
        return fr.narrow ? (
          <g key={q}>
            <Label
              x={colX(q)}
              y={CHECKS_Y - 12}
              size={9}
              anchor="middle"
              className="fill-ink-faint"
              mono
            >
              {`q${SUB[q]}`}
            </Label>
            <Label
              x={colX(q)}
              y={CHECKS_Y}
              size={9}
              anchor="middle"
              className="fill-ink-faint"
              mono
            >
              {`@${at}`}
            </Label>
          </g>
        ) : (
          <Label
            key={q}
            x={colX(q)}
            y={CHECKS_Y}
            size={9}
            anchor="middle"
            className="fill-ink-faint"
            mono
          >
            {`q${SUB[q]} @ ${at}`}
          </Label>
        );
      })}
      {rows.map((row, r) => {
        const y = CHECKS_Y + 18 + (ys[r] ?? 0);
        // Narrow: a row that checks the whole step puts its mark first and its detail under it.
        const wholeX = fr.narrow ? X0 + 6 : colX(0);
        return (
          <g key={row.label}>
            <Label
              x={fr.narrow && row.whole ? X0 + 18 : X0}
              y={y}
              size={10}
              className="fill-ink-muted"
            >
              {row.label}
            </Label>
            {row.whole ? (
              <g>
                {row.whole.pass ? (
                  <CheckMark
                    x={wholeX}
                    y={y - 3.5}
                    s={9}
                    t={at(order.indexOf(row.whole), order.length) * 1.4}
                    className="stroke-success"
                  />
                ) : (
                  <CrossMark
                    x={wholeX}
                    y={y - 3.5}
                    s={8}
                    t={at(order.indexOf(row.whole), order.length) * 1.4}
                    className="stroke-danger"
                  />
                )}
                {fr.narrow ? (
                  <Para
                    x={X0 + 18}
                    y={y + 13}
                    width={fr.w - 18}
                    size={9}
                    className="fill-ink-muted"
                    mono
                  >
                    {wholeDetail(row.whole)}
                  </Para>
                ) : (
                  <Label x={colX(0) + 12} y={y} size={9} className="fill-ink-muted" mono>
                    {wholeDetail(row.whole)}
                  </Label>
                )}
              </g>
            ) : (
              row.byQuery.map((c, q) => {
                if (!c) return null;
                const k = order.indexOf(c);
                const t = at(k, order.length);
                if (!ran(k))
                  return (
                    <circle
                      key={c.id}
                      cx={colX(q)}
                      cy={y - 3.5}
                      r={2}
                      className="fill-line-strong"
                    />
                  );
                return c.pass ? (
                  <CheckMark
                    key={c.id}
                    x={colX(q)}
                    y={y - 3.5}
                    s={9}
                    t={t * 1.4}
                    className="stroke-success"
                  />
                ) : (
                  <CrossMark
                    key={c.id}
                    x={colX(q)}
                    y={y - 3.5}
                    s={8}
                    t={t * 1.4}
                    className="stroke-danger"
                  />
                );
              })
            )}
          </g>
        );
      })}
    </g>
  );
}

/** A whole-step check's detail, as its row shows it. */
function wholeDetail(c: StarkCheck): string {
  return c.detail.replace(/^The final layer's 4 values interpolate to /, "").replace(/\.$/, "");
}

/** A step's grid rows, by what they check, and each row's offset; narrow rows with a detail are taller. */
function gridRows(s: StarkVerifyStep, fr: Frame) {
  const rows: { label: string; byQuery: (StarkCheck | null)[]; whole: StarkCheck | null }[] = [];
  for (const c of s.checks) {
    const label = rowLabel(c);
    let row = rows.find((r) => r.label === label);
    if (!row) {
      row = { label, byQuery: [null, null, null, null], whole: null };
      rows.push(row);
    }
    if (c.query === null) row.whole = c;
    else row.byQuery[c.query] = c;
  }
  const ys: number[] = [];
  let y = 0;
  for (const row of rows) {
    ys.push(y);
    y +=
      fr.narrow && row.whole
        ? 20 + 13 * lineCount(wholeDetail(row.whole), fr.w - 18, 10, true)
        : 20;
  }
  return { rows, ys, height: y };
}

/** The copied proof's parting transcripts, in a box under step 1's checks. */
function Divergence({
  run,
  y,
  p,
  fr,
}: {
  run: NonNullable<StarkDrawingProps["run"]>;
  y: number;
  p: number;
  fr: Frame;
}) {
  const d = run.divergence;
  if (!d) return null;
  const pairs = d.challenges.slice(0, 4).map((c) => `${c.symbol} ${c.prover} vs ${c.verifier}`);
  const made = `Made for ${shortenAddress(run.statement.wallet.address, 4)}, checked with ${shortenAddress(run.statement.verifierWallet.address, 4)}: the transcripts part at the wallet.`;
  return (
    <g opacity={n2(span(p, 0.6, 0.8))}>
      <rect
        x={X0}
        y={y}
        width={fr.w}
        height={fr.narrow ? 84 : 42}
        rx={6}
        className="fill-danger-soft"
      />
      {fr.narrow ? (
        <g>
          <Para x={X0 + 10} y={y + 16} width={fr.w - 20} size={9.5} className="fill-ink">
            {made}
          </Para>
          <Label x={X0 + 10} y={y + 58} size={9.5} className="fill-ink-muted" mono>
            {pairs.slice(0, 2).join("   ")}
          </Label>
          <Label x={X0 + 10} y={y + 73} size={9.5} className="fill-ink-muted" mono>
            {pairs.slice(2).join("   ")}
          </Label>
        </g>
      ) : (
        <g>
          <Label x={X0 + 10} y={y + 16} size={9.5} className="fill-ink">
            {made}
          </Label>
          <Label x={X0 + 10} y={y + 33} size={9.5} className="fill-ink-muted" mono>
            {pairs.join("   ")}
          </Label>
        </g>
      )}
    </g>
  );
}

/** What the toy checks in each batch of queries, steps 2 to 7 of 8. */
const BATCH_CONTENT: readonly string[] = [
  "the extended trace's rows and paths",
  "the quotient's rows and paths",
  "D(x) against FRI round 0, with paths",
  "FRI round 1's pairs and paths; fold 0 → 1",
  "FRI round 2's pairs and paths; fold 1 → 2",
  "FRI round 3's pairs and paths; fold 2 → 3",
];

/** Where the overview of the batches takes over from the steps, in the group's progress. */
export const BATCHES_OVERVIEW_FROM = 0.86;

const LIVE_STAGE_WORDS: Readonly<Record<string, string>> = {
  pending: "not sent",
  sending: "sending",
  passed: "passed",
  confirmed: "confirmed",
  failed: "failed",
};

function totalOf(props: StarkDrawingProps): number {
  return props.run ? STUB_VERIFY_STEPS : (props.live?.verifyTotal ?? STUB_VERIFY_STEPS);
}

/** The query batches: steps 2 to `total` − 1, from 0. */
function batchSteps(total: number): number[] {
  return Array.from({ length: Math.max(1, total - 2) }, (_, k) => k + 1);
}

/** Whether every check of query `q` in step `s` passed; null when the step checks no such query. */
function queryPassed(s: StarkVerifyStep, q: number): boolean | null {
  const own = s.checks.filter((c) => c.query === q);
  return own.length === 0 ? null : own.every((c) => c.pass);
}

export function describeVerifyBatches(props: StarkDrawingProps): string {
  const { run, live } = props;
  const total = totalOf(props);
  const steps = batchSteps(total);
  const compute = run ? `, ${formatInteger(STEP_COMPUTE_UNITS)} units,` : "";
  const head = `Steps 2 to ${total - 1} of ${total}, one transaction each: the queries, in ${steps.length} batches. Each step's compute${compute} is the stub's placeholder, under the ${formatInteger(VERIFY_STEP_COMPUTE_LIMIT)} a step may use. The grouping and order are illustrative.`;
  if (!run) {
    const states = steps.map(
      (i) =>
        `step ${i + 1}, ${verifyStepTopic(i, total).toLowerCase()}: ${LIVE_STAGE_WORDS[live?.verifySteps[i]?.stage ?? "pending"]}`,
    );
    return `${head} The stub verifies nothing: the steps are real transactions, the checks are drawn, not computed. ${states.join("; ")}.`;
  }
  const v = run.verification;
  if (!v) return `${head} Not reached: there is no proof to verify.`;
  if (steps.every((i) => v.steps[i]?.outcome === "not-reached"))
    return `${head} Not reached: an earlier step failed, so these transactions are never sent.`;
  const rows = steps.map((i, k) => {
    const s = v.steps[i];
    const ok = s?.checks.every((c) => c.pass) ?? false;
    return `step ${i + 1}, ${verifyStepTopic(i, total).toLowerCase()}: ${BATCH_CONTENT[k] ?? "queries"}, ${ok ? "every check passes" : "a check fails"}`;
  });
  return `${head} ${rows.join("; ")}.`;
}

/** Steps 2 to 7 side by side: their transactions, what each checks, and how it went. */
export function VerifyBatchesDrawing(props: StarkDrawingProps) {
  const { run, live, frame } = props;
  const p = shownProgress(props);
  const fr = useFrame();
  const total = totalOf(props);
  const steps = batchSteps(total);
  const last = steps[steps.length - 1] ?? 1;
  const { states, cu } = cardStates({
    ...props,
    step: last,
    frame: { status: "done", progress: 1 },
  });
  const v = run?.verification ?? null;
  const reached = run
    ? steps.some((i) => (v?.steps[i]?.outcome ?? "not-reached") !== "not-reached")
    : true;
  const mode = run ? (reached ? "computed" : "not-reached") : "drawn";
  const show = span(p, BATCHES_OVERVIEW_FROM, 1);
  // Wide: one line per step with its marks and compute. Narrow: two lines, the marks on the first.
  const ROW_Y = fr.narrow ? PANEL_Y + 34 : 128;
  const PITCH = fr.narrow ? 34 : 26;
  const MARK_X = fr.narrow ? fr.right - 66 : 306;
  const footY = fr.narrow ? ROW_Y + steps.length * PITCH + 4 : HEIGHT - 8;
  const height = fr.narrow ? footY + 30 : HEIGHT;

  const body = (
    <g>
      <Eyebrow x={X0} y={30}>
        {`On-chain verification · steps 2 to ${total - 1} of ${total}`}
      </Eyebrow>
      <StepCards
        states={states}
        cu={cu}
        current={(i) => steps.includes(i)}
        bar={() => 1}
        mark={() => 1}
        pulse={1}
        w={fr.w}
      />
      <Label x={X0} y={PANEL_Y} size={12} className="fill-ink" weight="medium">
        {fr.narrow
          ? `Queries, in ${steps.length} batches`
          : `Queries, in ${steps.length} batches: one transaction each`}
      </Label>
      {run
        ? [0, 1, 2, 3].map((q) => (
            <Label
              key={q}
              x={MARK_X + q * 20}
              y={fr.narrow ? PANEL_Y + 16 : PANEL_Y}
              size={9}
              anchor="middle"
              className="fill-ink-faint"
              mono
            >
              {`q${SUB[q]}`}
            </Label>
          ))
        : null}
      {steps.map((i, k) => {
        const y = ROW_Y + k * PITCH;
        const s = v?.steps[i] ?? null;
        const t = span(show, k / (steps.length + 2), (k + 3) / (steps.length + 2));
        const liveStage = live?.verifySteps[i]?.stage ?? "pending";
        const units = run
          ? s && s.outcome !== "not-reached"
            ? s.computeUnits
            : null
          : (cu[i] ?? null);
        return (
          <g key={i} opacity={n2(0.25 + 0.75 * t)}>
            <Label x={X0} y={y} size={10} className="fill-ink-muted" mono>
              {`Step ${i + 1}`}
            </Label>
            <Label x={X0 + 50} y={y} size={10.5} className="fill-ink">
              {verifyStepTopic(i, total)}
            </Label>
            <Label x={X0 + 50} y={y + 12} size={9} className="fill-ink-faint">
              {total === STUB_VERIFY_STEPS ? (BATCH_CONTENT[k] ?? "") : "a batch of queries"}
            </Label>
            {run && s && s.outcome !== "not-reached"
              ? [0, 1, 2, 3].map((q) => {
                  const ok = queryPassed(s, q);
                  if (ok === null) return null;
                  return ok ? (
                    <CheckMark
                      key={q}
                      x={MARK_X + q * 20}
                      y={y - 3.5}
                      s={9}
                      t={t * 1.4}
                      className="stroke-success"
                    />
                  ) : (
                    <CrossMark
                      key={q}
                      x={MARK_X + q * 20}
                      y={y - 3.5}
                      s={8}
                      t={t * 1.4}
                      className="stroke-danger"
                    />
                  );
                })
              : null}
            {!run ? (
              <Label
                x={fr.narrow ? fr.right : MARK_X - 8}
                y={y}
                size={9.5}
                anchor={fr.narrow ? "end" : "start"}
                className={liveStage === "failed" ? "fill-danger" : "fill-ink-muted"}
              >
                {LIVE_STAGE_WORDS[liveStage] ?? liveStage}
              </Label>
            ) : null}
            <Label x={X1} y={y} size={9} anchor="end" className="fill-ink-faint" mono minor>
              {units !== null ? `${formatInteger(units)} CU` : "–"}
            </Label>
          </g>
        );
      })}
      {fr.narrow ? (
        <Para x={X0} y={footY} width={fr.w} size={9}>
          {FOOT}
        </Para>
      ) : (
        <Label x={X0} y={footY} size={9} className="fill-ink-faint">
          {FOOT}
        </Label>
      )}
    </g>
  );

  return (
    <StarkSvg
      stage="verify-queries"
      status={frame.status}
      title={queryStepsTitle(total)}
      desc={describeVerifyBatches(props)}
      mode={mode}
      height={height}
      tag={mode === "computed" ? "toy proof · placeholder compute" : undefined}
      reason={
        v ? "Not reached: an earlier step failed." : "Not reached: there is no proof to verify."
      }
      panels={[{ key: "steps", box: [16, 18, X0 + NARROW_W + 8, height - 4], node: body }]}
    >
      {body}
    </StarkSvg>
  );
}

const LIVE_PROGRESS: Readonly<Record<string, number>> = {
  pending: 0,
  sending: 0.35,
  passed: 0.7,
  confirmed: 1,
  failed: 1,
};

/**
 * Which step the group of query batches shows, and with what frame; null for
 * the overview. While a live run goes on: the step whose transaction was sent
 * last. Otherwise each step plays in turn, then the overview, which is also
 * what a finished stage and reduced motion show.
 */
export function batchStepFrame(
  props: StarkDrawingProps,
): { readonly step: number; readonly frame: StarkFrame } | null {
  const { run, live, frame } = props;
  const steps = batchSteps(totalOf(props));
  const first = steps[0] ?? 1;
  if (frame.status === "upcoming") return { step: first, frame };
  const following =
    !run &&
    live &&
    live.outcome === null &&
    frame.status !== "done" &&
    frame.status !== "not-reached";
  if (following) {
    const stages = steps.map((i) => live.verifySteps[i]?.stage ?? "pending");
    const k = Math.max(
      0,
      stages.findLastIndex((s) => s !== "pending"),
    );
    const stage = stages[k] ?? "pending";
    const progress = LIVE_PROGRESS[stage] ?? 0;
    return {
      step: steps[k] ?? first,
      frame: {
        status: stage === "failed" ? "failed" : progress >= 1 ? "done" : "active",
        progress,
      },
    };
  }
  const p = shownProgress(props);
  if (p >= BATCHES_OVERVIEW_FROM) return null;
  const sent =
    !run && live
      ? steps.filter((i) => (live.verifySteps[i]?.stage ?? "pending") !== "pending").length
      : steps.length;
  const count = Math.max(1, sent);
  const u = (p / BATCHES_OVERVIEW_FROM) * count;
  const k = Math.min(count - 1, Math.floor(u));
  return { step: steps[k] ?? first, frame: { status: "active", progress: Math.min(1, u - k) } };
}

/** Steps 2 to 7 as one stage: each step's own drawing in turn, then the overview. */
export function VerifyQueriesDrawing(props: StarkDrawingProps) {
  const pick = batchStepFrame(props);
  if (pick === null) return <VerifyBatchesDrawing {...props} />;
  return <VerifyDrawing {...props} step={pick.step} frame={pick.frame} />;
}

/** One drawing per verification step, with the shared props. */
export function VerifyStep1Drawing(props: StarkDrawingProps) {
  return <VerifyDrawing {...props} step={0} />;
}

export function VerifyStep2Drawing(props: StarkDrawingProps) {
  return <VerifyDrawing {...props} step={1} />;
}

export function VerifyStep3Drawing(props: StarkDrawingProps) {
  return <VerifyDrawing {...props} step={2} />;
}

export function VerifyStep4Drawing(props: StarkDrawingProps) {
  return <VerifyDrawing {...props} step={3} />;
}

export function VerifyStep5Drawing(props: StarkDrawingProps) {
  return <VerifyDrawing {...props} step={4} />;
}

export function VerifyStep6Drawing(props: StarkDrawingProps) {
  return <VerifyDrawing {...props} step={5} />;
}

export function VerifyStep7Drawing(props: StarkDrawingProps) {
  return <VerifyDrawing {...props} step={6} />;
}

export function VerifyStep8Drawing(props: StarkDrawingProps) {
  return <VerifyDrawing {...props} step={7} />;
}

/** The step drawings in order. */
export const VERIFY_STEP_DRAWINGS: readonly ComponentType<StarkDrawingProps>[] = [
  VerifyStep1Drawing,
  VerifyStep2Drawing,
  VerifyStep3Drawing,
  VerifyStep4Drawing,
  VerifyStep5Drawing,
  VerifyStep6Drawing,
  VerifyStep7Drawing,
  VerifyStep8Drawing,
];
