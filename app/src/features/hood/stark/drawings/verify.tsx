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
import { type HoodHint, Part } from "../../draw/hints.tsx";
import { queryStepsTitle, verifyStepTitle } from "../titles.ts";
import type { StarkCheck, StarkVerifyStep } from "../types.ts";
import { STEP_COMPUTE_UNITS } from "../verifier.ts";
import { easeOut, n2, span } from "./geometry.ts";
import {
  CheckMark,
  CrossMark,
  capital,
  Eyebrow,
  Label,
  lineCount,
  Para,
  STARK,
  StarkSvg,
  textAt,
  textWidth,
  useNarrow,
  usePanelScale,
  wrapText,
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
/** The narrow drawing's one panel, for its scale: its width fixes it. */
const NARROW_PANEL = [16, 18, X0 + NARROW_W + 8, 300] as const;

/**
 * A size the text renders at, for a layout worked out at the top of a drawing:
 * the drawing's when it is wide, its panel's when narrow.
 */
function useSize(size: number): number {
  return textAt(size, usePanelScale(NARROW_PANEL));
}
const FOOT =
  "The grouping into 8 steps and their order are illustrative; the compute is the stub's placeholder.";

/** The foot's extra height past its first line, at the size it renders. */
function useFoot(fr: Frame): { extra: number } {
  const size = useSize(9);
  return { extra: (wrapText(FOOT, size, fr.w).length - 1) * size * 1.32 };
}

/** The drawing's width, wide or narrow. */
interface Frame {
  readonly narrow: boolean;
  readonly w: number;
  readonly right: number;
  /** The size a check's mono detail renders at. */
  readonly detail: number;
  /** The size of the divergence box's text. */
  readonly body: number;
}

function useFrame(): Frame {
  const narrow = useNarrow();
  const detail = useSize(9);
  const body = useSize(9.5);
  const w = narrow ? NARROW_W : X1 - X0;
  return { narrow, w, right: X0 + w, detail, body };
}

/** The grid's query columns. */
function colX(q: number, fr: Frame): number {
  return fr.narrow ? X0 + 132 + q * 44 : X0 + 214 + q * 58;
}

/** Whether a row that checks the whole step puts its detail under its label: narrow, or when it does not fit beside. */
function wholeStacks(c: StarkCheck, fr: Frame): boolean {
  return (
    fr.narrow || colX(0, fr) + 12 + textWidth(wholeDetail(c), fr.detail, { mono: true }) > fr.right
  );
}

/** The copied proof's box: its lines, stacked when one line cannot hold them, and its height. */
function divergenceLayout(run: NonNullable<StarkDrawingProps["run"]>, fr: Frame) {
  const d = run.divergence;
  const pairs = (d?.challenges ?? [])
    .slice(0, 4)
    .map((c) => `${c.symbol} ${c.prover} vs ${c.verifier}`);
  const made = `Made for ${shortenAddress(run.statement.wallet.address, 4)}, checked with ${shortenAddress(run.statement.verifierWallet.address, 4)}: the transcripts split at the wallet.`;
  const inner = fr.w - 20;
  const oneLine =
    !fr.narrow &&
    textWidth(made, fr.body) <= inner &&
    textWidth(pairs.join("   "), fr.body, { mono: true }) <= inner;
  const madeLines = oneLine ? [made] : wrapText(made, fr.body, inner);
  const pairLines = oneLine
    ? [pairs.join("   ")]
    : [pairs.slice(0, 2), pairs.slice(2)].map((p) => p.join("   "));
  const pitch = fr.body * 1.4;
  const pairsY = 16 + madeLines.length * pitch + 2;
  const h = oneLine ? 42 : pairsY + (pairLines.length - 1) * pitch + 0.4 * fr.body + 8;
  return { madeLines, pairLines, pitch, pairsY: oneLine ? 33 : pairsY, h };
}

/** Props of a verification step's drawing: which step, from 0. */
export interface VerifyDrawingProps extends StarkDrawingProps {
  readonly step: number;
}

type CardState = "upcoming" | "active" | "passed" | "failed" | "not-reached";

/** A check's row in the step's grid: what it checks, without the query. */
function rowLabel(c: StarkCheck): string {
  switch (c.kind) {
    case "trace-path":
      return "Trace row and path";
    case "quotient-path":
      return "Quotient row and path";
    case "fri-path":
      return `FRI ${c.round} pair and path`;
    case "deep":
      return "D(x) = FRI 0 value";
    case "fold":
      return `Fold ${(c.round ?? 1) - 1} → ${c.round}`;
    case "final-value":
      return "Fold 3 → final";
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

/** The hint of the step cards other than this drawing's own. */
const STEPS_HINT: HoodHint = {
  id: "steps",
  name: "Verification transactions",
  text: "One card per verification step, each sent as its own transaction. The bar under a card is that step's compute, a placeholder.",
};

/** What a step checks, in plain words, for its topic's hint. */
function stepWords(step: number, total: number): string {
  if (step === 0)
    return "redraws every challenge from the public inputs and the proof's roots, then checks the values at ζ and the grinding";
  if (step === total - 1)
    return "folds the last FRI round into the final layer at each query and checks that the final layer is one constant";
  const content = total === STUB_VERIFY_STEPS ? BATCH_CONTENT[step - 1] : undefined;
  return content
    ? `checks ${content} at every query`
    : "checks a batch of the query openings: rows, paths and folds";
}

/** The hint of a check row of a step's grid, by what it checks. */
function rowHint(c: StarkCheck): HoodHint {
  const id = `row-${c.kind}`;
  const name = rowLabel(c);
  switch (c.kind) {
    case "trace-path":
      return {
        id,
        name,
        text: "At each query, the salted extended row is hashed up its path of siblings and must give the trace root.",
      };
    case "quotient-path":
      return {
        id,
        name,
        text: "At each query, the salted quotient row is hashed up its path of siblings and must give the quotient root.",
      };
    case "fri-path":
      return {
        id,
        name,
        text: `At each query, the salted pair (f(x), f(−x)) is hashed up its path and must give round ${c.round}'s root.`,
      };
    case "deep":
      return {
        id,
        name,
        text: "D is recomputed at the query point from the opened rows and the out-of-domain values. It must equal round 0's value there.",
      };
    case "fold":
      return {
        id,
        name,
        text: `Round ${(c.round ?? 1) - 1}'s pair, folded with its β, must equal the value opened in round ${c.round} at the folded point.`,
      };
    case "final-value":
      return {
        id,
        name,
        text: "Round 3's pair, folded with β₃, must equal the final layer's value at the query's point.",
      };
    case "final-degree":
      return {
        id,
        name,
        text: "The final layer's values must fit one constant. They do only if D has a low degree.",
      };
    default:
      return { id, name, text: c.detail };
  }
}

/** A verification step's hints: the cards, the step, its compute, and its checks. */
function verifyHints(
  props: VerifyDrawingProps,
  total: number,
  s: StarkVerifyStep | null,
  ran: (c: StarkCheck) => boolean,
): HoodHint[] {
  const { run, step } = props;
  const topic = verifyStepTopic(step, total);
  const words = stepWords(step, total);
  const out: HoodHint[] = [
    STEPS_HINT,
    {
      id: "this-step",
      name: `Step ${step + 1}`,
      text:
        step === total - 1
          ? "This step's own transaction. The final transaction is sent only once it has passed."
          : "This step's own transaction. The next step is sent only once it has passed.",
      links: ["topic", "compute"],
    },
    {
      id: "topic",
      name: topic,
      text: run
        ? `This step ${words}.`
        : "Drawn, not computed. A real verifier runs these checks here, but the stub's transaction runs none of them.",
      links: ["this-step"],
    },
    {
      id: "compute",
      name: "Compute",
      text: run
        ? "The step's compute in compute units (CU), the stub's placeholder, against the 1.2 million a step may use and the 1.4 million a transaction (tx) allows."
        : "The compute the stub's transaction reported, in compute units (CU), a placeholder, against 1.2 million per step and 1.4 million per transaction (tx).",
    },
  ];
  if (!run || !s) return out;
  if (s.index === 0) {
    for (const c of s.checks) {
      const id = `check-${c.kind}`;
      if (!ran(c)) {
        out.push({
          id,
          name: c.label,
          text: "Not run. The transaction stops at the first failed check.",
        });
        continue;
      }
      if (c.kind === "out-of-domain")
        out.push({
          id,
          name: c.label,
          text: c.pass
            ? "With ζ redrawn from the replayed transcript, C(ζ) from the opened values equals Q(ζ)·(ζ¹⁶ − 1)."
            : "The signer's wallet gives a different ζ than the browser drew, so the opened values fail C(ζ) = Q(ζ)·(ζ¹⁶ − 1).",
          links: c.pass ? [] : ["divergence"],
        });
      else if (c.kind === "grinding")
        out.push({
          id,
          name: c.label,
          text: "One hash of the transcript state and the nonce. It must start with the required zero bits.",
        });
      else
        out.push({
          id,
          name: c.label,
          text: "The proof's bytes split into the fixed layout with every number in range, so each part is read where it belongs.",
        });
    }
    if (run.divergence)
      out.push({
        id: "divergence",
        name: "Transcripts split",
        text: "The proof was made for another wallet. Hashing in the signer's wallet instead changes every challenge drawn after it.",
        links: ["check-out-of-domain"],
      });
    return out;
  }
  const seen = new Set<string>();
  for (const c of s.checks) {
    const hint = rowHint(c);
    if (seen.has(hint.id)) continue;
    seen.add(hint.id);
    out.push(hint);
  }
  for (let q = 0; q < 4; q++)
    out.push({
      id: `col-${q}`,
      name: `Query q${SUB[q]}`,
      text: "The checks at one query position, drawn from the transcript.",
    });
  return out;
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
  // The summary wraps at the size it renders; wide, the rows below move down when it
  // takes more lines than they leave room for. Narrow: each part under the one before.
  const summarySize = useSize(9.5);
  const summaryPitch = summarySize * 1.25;
  const lines = wrapText(summary, summarySize, fr.w);
  const summaryBottom = PANEL_Y + 16 + (lines.length - 1) * summaryPitch;
  const barY = fr.narrow ? summaryBottom + 38 : Math.max(BAR_Y, summaryBottom + 24);
  const shift = fr.narrow ? 0 : barY - BAR_Y;
  const checksY = fr.narrow ? barY + 48 : CHECKS_Y + shift;
  const checksH = run && s && reached ? checksHeight(run, s, fr) : fr.narrow ? 30 : 0;
  const foot = useFoot(fr);
  // Wide, the foot keeps its place unless the checks reach it.
  const footY = fr.narrow
    ? checksY + checksH + 14
    : Math.max(HEIGHT - 8 + shift, checksY + checksH + 14);
  const height = footY + foot.extra + (fr.narrow ? 30 : 8);
  const firstFail = s ? s.checks.findIndex((c) => !c.pass) : -1;
  const ran = (c: StarkCheck) => firstFail < 0 || (s?.checks.indexOf(c) ?? 0) <= firstFail;

  // The transaction limit in full where it fits beside the step's compute at its final figure.
  const computeWords = `compute units${fr.narrow ? "" : " · placeholder"}`;
  const limitFull = "1.4M per transaction";
  const computeFinal =
    units > 0 ? `${formatInteger(units)} ${computeWords}` : "Compute not reported";
  const limitFits =
    X0 +
      textWidth(computeFinal, fr.detail, { mono: true }) +
      10 +
      textWidth(limitFull, fr.detail, { mono: true }) <=
    fr.right;

  const body = (
    <g>
      <Eyebrow x={X0} y={30}>
        {`On-chain verification · step ${step + 1} of ${total}`}
      </Eyebrow>

      {/* The transactions. */}
      <StepCards
        hintOf={(i) => (i === step ? "this-step" : "steps")}
        states={states}
        cu={cu}
        current={(i) => i === step}
        bar={(i) => (i === step ? bar : 1)}
        mark={(i) => (i === step ? span(p, 0.85, 1) : 1)}
        pulse={n2(0.4 + 0.6 * Math.abs(Math.sin(p * Math.PI * 3)))}
        w={fr.w}
      />

      {/* The current step. */}
      <Part hint="topic">
        <Label x={X0} y={PANEL_Y} size={12} className="fill-ink" weight="medium">
          {verifyStepTopic(step, total)}
        </Label>
        {lines.map((line, k) => (
          <Label
            key={line}
            x={X0}
            y={PANEL_Y + 16 + k * summaryPitch}
            size={9.5}
            className="fill-ink-faint"
          >
            {line}
          </Label>
        ))}
      </Part>

      {/* Compute against the limits. */}
      <Part hint="compute">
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
              ? `${formatInteger(Math.round(units * bar))} ${computeWords}`
              : "Compute not reported"}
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
            {limitFits ? limitFull : "1.4M per tx"}
          </Label>
        </g>
      </Part>

      {run && s && reached ? <Checks run={run} s={s} p={p} y0={checksY} fr={fr} /> : null}
      {!run ? (
        <Part>
          <Para x={X0} y={checksY + 10} width={fr.w}>
            The checks are drawn, not computed: the stub's verifier counts placeholder compute.
          </Para>
        </Part>
      ) : null}
      <Part>
        <Para x={X0} y={footY} width={fr.w} size={9}>
          {FOOT}
        </Para>
      </Part>
    </g>
  );

  return (
    <StarkSvg
      stage={`verify-${step + 1}`}
      status={frame.status}
      title={verifyStepTitle(step, total)}
      desc={describeVerifyStep(props)}
      mode={mode}
      hints={verifyHints(props, total, s, ran)}
      height={height}
      tag={mode === "computed" ? "Toy proof · placeholder compute" : undefined}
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
    const box = run.divergence ? divergenceLayout(run, fr).h : 0;
    if (!fr.narrow) return run.divergence ? 40 + box : 40;
    const divergence = run.divergence ? box + 12 : 0;
    return s.checks.length * 30 + divergence - 30 + 20;
  }
  return 18 + gridRows(s, fr).height;
}

/** The row of transaction cards, one per step, each with its compute. */
function StepCards({
  hintOf,
  states,
  cu,
  current,
  bar,
  mark,
  pulse,
  w,
}: {
  /** The hint each card shows, by step. */
  hintOf: (i: number) => string;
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
          <Part key={i} hint={hintOf(i)}>
            <g opacity={state === "not-reached" ? 0.5 : undefined}>
              <rect
                x={n2(x)}
                y={CARD_Y}
                width={n2(cardW)}
                height={CARD_H}
                rx={6}
                strokeWidth={here ? 1.4 : 1}
                strokeDasharray={
                  state === "not-reached" || state === "upcoming" ? "2 3" : undefined
                }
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
          </Part>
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
            return (
              <Part key={c.id} hint={`check-${c.kind}`}>
                {fr.narrow ? (
                  <Para x={X0 + 18} y={y} width={fr.w - 18} size={9.5}>
                    {`${c.label}: not run, the transaction stops at the first failure`}
                  </Para>
                ) : (
                  <Label x={X0 + 18} y={y} size={9.5} className="fill-ink-faint">
                    {`${c.label}: not run, the transaction stops at the first failure`}
                  </Label>
                )}
              </Part>
            );
          }
          return (
            <Part key={c.id} hint={`check-${c.kind}`}>
              <g opacity={t > 0 ? undefined : 0.35}>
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
                      ? `Nonce ${run.prover?.grinding.nonce ?? ""}: ${c.pass ? "8 zero bits" : c.actual}`
                      : `${formatInteger(run.proof?.size ?? 0)} B, fixed layout`}
                </Label>
              </g>
            </Part>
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
  const col = (q: number) => colX(q, fr);
  const order = s.checks;
  return (
    <g>
      {[0, 1, 2, 3].map((q) => {
        const at = run.verification?.queries[q]?.position ?? "";
        return fr.narrow ? (
          <Part key={q} hint={`col-${q}`}>
            <Label
              x={col(q)}
              y={CHECKS_Y - 12}
              size={9}
              anchor="middle"
              className="fill-ink-faint"
              mono
            >
              {`q${SUB[q]}`}
            </Label>
            <Label x={col(q)} y={CHECKS_Y} size={9} anchor="middle" className="fill-ink-faint" mono>
              {`@${at}`}
            </Label>
          </Part>
        ) : (
          <Part key={q} hint={`col-${q}`}>
            <Label x={col(q)} y={CHECKS_Y} size={9} anchor="middle" className="fill-ink-faint" mono>
              {`q${SUB[q]} @ ${at}`}
            </Label>
          </Part>
        );
      })}
      {rows.map((row, r) => {
        const y = CHECKS_Y + 18 + (ys[r] ?? 0);
        // Narrow: a row that checks the whole step puts its mark first and its detail under it.
        const stacks = row.whole !== null && wholeStacks(row.whole, fr);
        const wholeX = stacks ? X0 + 6 : col(0);
        const rowHintId = `row-${(row.whole ?? row.byQuery.find((c) => c !== null))?.kind ?? ""}`;
        return (
          <g key={row.label}>
            <Part hint={rowHintId}>
              <Label x={stacks ? X0 + 18 : X0} y={y} size={10} className="fill-ink-muted">
                {row.label}
              </Label>
            </Part>
            {row.whole ? (
              <Part hint={rowHintId}>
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
                {stacks ? (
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
                  <Label x={col(0) + 12} y={y} size={9} className="fill-ink-muted" mono>
                    {wholeDetail(row.whole)}
                  </Label>
                )}
              </Part>
            ) : (
              row.byQuery.map((c, q) => {
                if (!c) return null;
                const k = order.indexOf(c);
                const t = at(k, order.length);
                return (
                  <Part
                    key={c.id}
                    hint={rowHintId}
                    tags={[`col-${q}`]}
                    hit={{ x: col(q) - 8, y: y - 11, width: 16, height: 15 }}
                  >
                    {!ran(k) ? (
                      <circle cx={col(q)} cy={y - 3.5} r={2} className="fill-line-strong" />
                    ) : c.pass ? (
                      <CheckMark
                        x={col(q)}
                        y={y - 3.5}
                        s={9}
                        t={t * 1.4}
                        className="stroke-success"
                      />
                    ) : (
                      <CrossMark
                        x={col(q)}
                        y={y - 3.5}
                        s={8}
                        t={t * 1.4}
                        className="stroke-danger"
                      />
                    )}
                  </Part>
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
  return capital(
    c.detail.replace(/^The final layer's 4 values interpolate to /, "").replace(/\.$/, ""),
  );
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
      row.whole && wholeStacks(row.whole, fr)
        ? 20 + fr.detail * 1.32 * lineCount(wholeDetail(row.whole), fr.w - 18, fr.detail, true)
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
  if (!run.divergence) return null;
  const box = divergenceLayout(run, fr);
  return (
    <Part hint="divergence" shown={span(p, 0.6, 0.8) > 0}>
      <g opacity={n2(span(p, 0.6, 0.8))}>
        <rect x={X0} y={y} width={fr.w} height={n2(box.h)} rx={6} className="fill-danger-soft" />
        {box.madeLines.map((line, k) => (
          <Label key={line} x={X0 + 10} y={y + 16 + k * box.pitch} size={9.5} className="fill-ink">
            {line}
          </Label>
        ))}
        {box.pairLines.map((line, k) => (
          <Label
            key={line}
            x={X0 + 10}
            y={y + box.pairsY + k * box.pitch}
            size={9.5}
            className="fill-ink-muted"
            mono
          >
            {line}
          </Label>
        ))}
      </g>
    </Part>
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

/** The batches' hints: the cards, the batches as a whole, the query columns and each batch. */
function batchesHints(
  props: StarkDrawingProps,
  total: number,
  steps: readonly number[],
): HoodHint[] {
  const lab = props.run !== null;
  return [
    STEPS_HINT,
    {
      id: "batch-steps",
      name: "Query batches",
      text: "The steps that check the query openings. Each is its own transaction, so no step goes over its compute.",
      links: ["batch-rows"],
    },
    ...(lab
      ? [
          {
            id: "batch-queries",
            name: "Queries",
            text: "One mark per query in each batch. It shows whether every check of that query passed in that step.",
          },
        ]
      : []),
    ...steps.map((i, k): HoodHint => {
      const content = total === STUB_VERIFY_STEPS ? BATCH_CONTENT[k] : undefined;
      const words = content ? `checks ${content} at every query` : "checks a batch of the queries";
      return {
        id: `batch-${i}`,
        name: `Step ${i + 1}`,
        text: lab
          ? `One transaction that ${words}.`
          : `One transaction in which a real verifier ${words}. The stub checks none of it.`,
      };
    }),
  ];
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
  const foot = useFoot(fr);
  const footY = fr.narrow ? ROW_Y + steps.length * PITCH + 4 : HEIGHT - 8;
  const height = footY + foot.extra + (fr.narrow ? 30 : 8);

  const body = (
    <g>
      <Eyebrow x={X0} y={30}>
        {`On-chain verification · steps 2 to ${total - 1} of ${total}`}
      </Eyebrow>
      <StepCards
        hintOf={(i) => (steps.includes(i) ? "batch-steps" : "steps")}
        states={states}
        cu={cu}
        current={(i) => steps.includes(i)}
        bar={() => 1}
        mark={() => 1}
        pulse={1}
        w={fr.w}
      />
      <Part hint="batch-steps">
        <Label x={X0} y={PANEL_Y} size={12} className="fill-ink" weight="medium">
          {fr.narrow
            ? `Queries, in ${steps.length} batches`
            : `Queries, in ${steps.length} batches: one transaction each`}
        </Label>
      </Part>
      {run
        ? [0, 1, 2, 3].map((q) => (
            <Part key={q} hint="batch-queries">
              <Label
                x={MARK_X + q * 20}
                y={fr.narrow ? PANEL_Y + 16 : PANEL_Y}
                size={9}
                anchor="middle"
                className="fill-ink-faint"
                mono
              >
                {`q${SUB[q]}`}
              </Label>
            </Part>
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
          <Part key={i} hint={`batch-${i}`} tags={["batch-rows"]}>
            <g opacity={n2(0.25 + 0.75 * t)}>
              <Label x={X0} y={y} size={10} className="fill-ink-muted" mono>
                {`Step ${i + 1}`}
              </Label>
              <Label x={X0 + 50} y={y} size={10.5} className="fill-ink">
                {verifyStepTopic(i, total)}
              </Label>
              <Label x={X0 + 50} y={y + 12} size={9} className="fill-ink-faint">
                {total === STUB_VERIFY_STEPS
                  ? capital(BATCH_CONTENT[k] ?? "")
                  : "A batch of queries"}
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
                  {capital(LIVE_STAGE_WORDS[liveStage] ?? liveStage)}
                </Label>
              ) : null}
              <Label x={X1} y={y} size={9} anchor="end" className="fill-ink-faint" mono minor>
                {units !== null ? `${formatInteger(units)} CU` : "–"}
              </Label>
            </g>
          </Part>
        );
      })}
      <Part>
        <Para x={X0} y={footY} width={fr.w} size={9}>
          {FOOT}
        </Para>
      </Part>
    </g>
  );

  return (
    <StarkSvg
      stage="verify-queries"
      status={frame.status}
      title={queryStepsTitle(total)}
      desc={describeVerifyBatches(props)}
      mode={mode}
      hints={batchesHints(props, total, steps)}
      height={height}
      tag={mode === "computed" ? "Toy proof · placeholder compute" : undefined}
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
