/**
 * The verifier on-chain, one drawing per group of its checks: the four groups
 * in the order in which the program makes them (spec 15.17), all inside one
 * transaction, and the current group's checks. The lab draws the toy's checks;
 * in a live run they are drawn, not computed.
 */

import { formatInteger, shortenAddress } from "../../../../lib/format.ts";
import { type HoodHint, Part } from "../../draw/hints.tsx";
import { CHECK_GROUPS, type CheckGroupIndex } from "../titles.ts";
import type { StarkCheck, StarkCheckGroup } from "../types.ts";
import { n2, span } from "./geometry.ts";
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
import { type StarkDrawingProps, shownProgress } from "./props.ts";

const CARD_Y = 42;
const CARD_H = 42;
const PANEL_Y = 108;
const CHECKS_Y = 160;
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
const LAB_FOOT =
  "The order is the program's. The checks here are the toy's, which are smaller than the real ones.";
const LIVE_FOOT = "The order is the program's. The checks are drawn, not computed.";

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

/** Whether a row that is not about one query puts its detail under its label: narrow, or when it does not fit beside. */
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

/** Props of a check group's drawing: which group, from 0. */
export interface VerifyDrawingProps extends StarkDrawingProps {
  readonly group: CheckGroupIndex;
}

type CardState = "upcoming" | "active" | "passed" | "failed" | "not-reached";

/** A check's row in its group's grid: what it checks, without the query. */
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

/** Each group's state while this drawing shows its own. */
function cardStates({ run, group, frame }: VerifyDrawingProps): CardState[] {
  const ended = frame.status === "done" || frame.status === "failed";
  return CHECK_GROUPS.map((_, i): CardState => {
    if (run) {
      const outcome = run.verification?.groups[i]?.outcome ?? "not-reached";
      if (outcome === "not-reached") return "not-reached";
      if (i > group) return "upcoming";
      if (i < group || ended) return outcome === "fail" ? "failed" : "passed";
      return "active";
    }
    if (i < group) return "passed";
    if (i > group) return frame.status === "failed" ? "not-reached" : "upcoming";
    if (frame.status === "failed") return "failed";
    if (frame.status === "done") return "passed";
    return frame.status === "active" ? "active" : "upcoming";
  });
}

/** What each group checks, in plain words. */
const GROUP_WORDS: readonly string[] = [
  "redraws every challenge from the public inputs and the proof's roots, then checks the values at ζ",
  "hashes the transcript with the proof's nonce once and counts the zero bits",
  "follows each query from the opened rows through every fold down to the final layer",
  "hashes each opened row and pair up its path and compares the result with the committed root",
];

const ONE_TRANSACTION =
  "All four groups run inside one transaction. If a check fails, the whole transaction fails.";

/** The hint of a check row of a group's grid, by what it checks. */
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

/** A group's hints: the cards, the group, and its checks. */
function verifyHints(
  props: VerifyDrawingProps,
  s: StarkCheckGroup | null,
  ran: (c: StarkCheck) => boolean,
): HoodHint[] {
  const { run, group } = props;
  const out: HoodHint[] = [
    { id: "groups", name: "The verifier's checks", text: ONE_TRANSACTION },
    {
      id: "this-group",
      name: CHECK_GROUPS[group].title,
      text: `This group ${GROUP_WORDS[group]}.`,
      links: ["topic"],
    },
    {
      id: "topic",
      name: CHECK_GROUPS[group].title,
      text: `This group ${GROUP_WORDS[group]}.`,
      links: ["this-group"],
    },
  ];
  if (!run || !s) return out;
  if (isList(s)) {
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
    if (group === 0 && run.divergence)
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

export function describeVerify(props: VerifyDrawingProps): string {
  const { run, group } = props;
  const { title } = CHECK_GROUPS[group];
  const head = `${title}: group ${group + 1} of ${CHECK_GROUPS.length} of the verifier's checks. This group ${GROUP_WORDS[group]}. ${ONE_TRANSACTION} The order is the program's.`;
  if (!run) return `${head} The checks are drawn, not computed.`;
  const s = run.verification?.groups[group];
  if (!s) return `${head} Not reached: there is no proof to verify.`;
  if (s.outcome === "not-reached")
    return `${head} Not reached: an earlier check failed, and the program stopped there.`;
  const checks = s.checks.map((c) => `${c.label}: ${c.pass ? "passes" : "fails"}`).join("; ");
  const zeta = run.divergence?.challenges.find((c) => c.symbol === "ζ");
  const div =
    group === 0 && run.divergence
      ? ` The proof was made for ${run.statement.wallet.address} and is checked with ${run.statement.verifierWallet.address}: the transcripts diverge at event ${run.divergence.index}, the ${run.divergence.label}, so ζ is ${zeta?.verifier} instead of ${zeta?.prover}.`
      : "";
  return `${head} ${s.summary} ${checks}.${div}`;
}

export function VerifyDrawing(props: VerifyDrawingProps) {
  const { run, frame, group } = props;
  const p = shownProgress(props);
  const fr = useFrame();
  const states = cardStates(props);
  const s = run?.verification?.groups[group] ?? null;
  const reached = run ? s !== null && s.outcome !== "not-reached" : true;
  const mode = run ? (reached ? "computed" : "not-reached") : "drawn";
  // The summary wraps at the size it renders, and the checks start under it.
  const summarySize = useSize(9.5);
  const summaryPitch = summarySize * 1.25;
  const lines = wrapText(capital(`${GROUP_WORDS[group]}.`), summarySize, fr.w);
  const summaryBottom = PANEL_Y + 16 + (lines.length - 1) * summaryPitch;
  const checksY = fr.narrow ? summaryBottom + 34 : Math.max(CHECKS_Y, summaryBottom + 30);
  const liveH = ((LIVE_ROWS[group]?.length ?? 1) - 1) * 34 + 18;
  const checksH = run ? (s && reached ? checksHeight(run, s, fr) : 0) : liveH;
  const foot = run ? LAB_FOOT : LIVE_FOOT;
  const footSize = useSize(9);
  const footExtra = (wrapText(foot, footSize, fr.w).length - 1) * footSize * 1.32;
  // Wide, the foot keeps its place unless the checks reach it.
  const footY = fr.narrow ? checksY + checksH + 14 : Math.max(HEIGHT - 8, checksY + checksH + 14);
  const height = footY + footExtra + (fr.narrow ? 30 : 8);
  const firstFail = s ? s.checks.findIndex((c) => !c.pass) : -1;
  const ran = (c: StarkCheck) => firstFail < 0 || (s?.checks.indexOf(c) ?? 0) <= firstFail;

  const body = (
    <g>
      <Eyebrow x={X0} y={30}>
        {`One transaction · checks ${group + 1} of ${CHECK_GROUPS.length}`}
      </Eyebrow>
      <GroupCards
        states={states}
        current={group}
        mark={span(p, 0.85, 1)}
        pulse={n2(0.4 + 0.6 * Math.abs(Math.sin(p * Math.PI * 3)))}
        w={fr.w}
      />
      <Part hint="topic">
        <Label x={X0} y={PANEL_Y} size={12} className="fill-ink" weight="medium">
          {CHECK_GROUPS[group].title}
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
      {run && s && reached ? <Checks run={run} s={s} p={p} y0={checksY} fr={fr} /> : null}
      {!run ? <LiveChecks group={group} p={p} y0={checksY} w={fr.w} /> : null}
      <Part>
        <Para x={X0} y={footY} width={fr.w} size={9}>
          {foot}
        </Para>
      </Part>
    </g>
  );

  return (
    <StarkSvg
      stage={CHECK_GROUPS[group].id}
      status={frame.status}
      title={CHECK_GROUPS[group].title}
      desc={describeVerify(props)}
      mode={mode}
      hints={verifyHints(props, s, ran)}
      height={height}
      tag={mode === "computed" ? "Toy proof" : undefined}
      reason={
        s ? "Not reached: an earlier check failed." : "Not reached: there is no proof to verify."
      }
      panels={[{ key: "group", box: [16, 18, X0 + NARROW_W + 8, height - 4], node: body }]}
    >
      {body}
    </StarkSvg>
  );
}

/** Whether a group's checks are a list, each about the whole proof, rather than a grid by query. */
const isList = (s: StarkCheckGroup) => s.checks.every((c) => c.query === null);

/** Where the copied proof's box starts under a list of `n` checks. */
const divergenceY = (n: number, fr: Frame) => (fr.narrow ? (n - 1) * 30 + 16 : (n - 1) * 16 + 12);

/** Height of a group's checks below their first line. */
function checksHeight(
  run: NonNullable<StarkDrawingProps["run"]>,
  s: StarkCheckGroup,
  fr: Frame,
): number {
  if (!isList(s)) return 18 + gridRows(s, fr).height;
  const under = divergenceY(s.checks.length, fr);
  return s.index === 0 && run.divergence ? under + divergenceLayout(run, fr).h : under;
}

/** The four groups of checks as cards inside one transaction. */
function GroupCards({
  states,
  current,
  mark,
  pulse,
  w,
}: {
  states: readonly CardState[];
  /** The group this drawing is about. */
  current: number;
  /** How much of its cross is drawn when it failed. */
  mark: number;
  /** The opacity of its dot while it runs. */
  pulse: number | string;
  /** The row's width. */
  w: number;
}) {
  const inset = 5;
  const pitch = (w - 2 * inset + 4) / states.length;
  const cardW = pitch - 4;
  return (
    <g>
      <Part hint="groups">
        <rect
          x={X0}
          y={CARD_Y - inset}
          width={w}
          height={CARD_H + 2 * inset}
          rx={9}
          strokeWidth={1}
          className="fill-sunken stroke-line"
        />
      </Part>
      {states.map((state, i) => {
        const x = X0 + inset + i * pitch;
        const here = i === current;
        const box =
          state === "failed"
            ? "fill-danger-soft stroke-danger"
            : here && state !== "not-reached"
              ? `${STARK.soft} ${STARK.stroke}`
              : state === "passed"
                ? "fill-surface stroke-line-strong"
                : "fill-canvas stroke-line";
        return (
          <Part key={CHECK_GROUPS[i]?.id} hint={here ? "this-group" : "groups"}>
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
              <Label
                x={x + 7}
                y={CARD_Y + 32}
                size={9}
                className={here ? "fill-ink" : "fill-ink-muted"}
              >
                {CHECK_GROUPS[i]?.short ?? ""}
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
                  t={here ? mark : 1}
                  className="stroke-danger"
                />
              ) : null}
              {state === "active" ? (
                <circle
                  cx={n2(x + cardW - 10)}
                  cy={CARD_Y + 11}
                  r={2.5}
                  className={STARK.fill}
                  opacity={pulse}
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
  s: StarkCheckGroup;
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

  if (isList(s)) {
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
        {s.index === 0 && run.divergence && zeta ? (
          <Divergence run={run} y={CHECKS_Y + divergenceY(s.checks.length, fr)} p={p} fr={fr} />
        ) : null}
      </g>
    );
  }

  // The folds and the paths: a grid of rows by query.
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
        // Narrow: a row that is not about one query puts its mark first and its detail under it.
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

/** The detail of a check that is not about one query, as its row shows it. */
function wholeDetail(c: StarkCheck): string {
  return capital(
    c.detail.replace(/^The final layer's 4 values interpolate to /, "").replace(/\.$/, ""),
  );
}

/** A group's grid rows, by what they check, and each row's offset; narrow rows with a detail are taller. */
function gridRows(s: StarkCheckGroup, fr: Frame) {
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

/** The copied proof's parting transcripts, in a box under the first group's checks. */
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

/** What a real verifier compares in each group, drawn as left = right. */
const LIVE_ROWS: readonly (readonly (readonly [string, string])[])[] = [
  [
    ["Challenges", "drawn again from the givens, the wallet and the roots"],
    ["Values at ζ", "C(ζ) = Q(ζ) · the curve that is zero on the trace"],
  ],
  [["One hash", "gives enough zero bits"]],
  [
    ["Opened rows", "give the first value of the fold"],
    ["Each fold", "gives a value of the next round"],
    ["Last fold", "lies on the final polynomial"],
  ],
  [
    ["Trace rows", "hash up to the trace's root"],
    ["Quotient rows", "hash up to the quotient's root"],
    ["FRI rounds", "hash up to each round's root"],
  ],
];

/** A live run's checks, in words: what the program compares, with none of its values. */
function LiveChecks({ group, p, y0, w }: { group: number; p: number; y0: number; w: number }) {
  const rows = LIVE_ROWS[group] ?? [];
  const size = useSize(9.5);
  const nameSize = useSize(10);
  const nameW = Math.max(...rows.map(([name]) => textWidth(name, nameSize))) + 14;
  return (
    <Part hint="topic">
      {rows.map(([name, words], k) => {
        const t = span(p, 0.15 + (0.7 * k) / rows.length, 0.15 + (0.7 * (k + 1)) / rows.length);
        const stacked = nameW + textWidth(words, size) > w;
        const y = y0 + k * (stacked ? 34 : 24);
        return (
          <g key={name} opacity={n2(0.3 + 0.7 * t)}>
            <Label x={X0} y={y} size={10} className="fill-ink" weight="medium">
              {name}
            </Label>
            <Label
              x={stacked ? X0 : X0 + nameW}
              y={stacked ? y + 14 : y}
              size={9.5}
              className="fill-ink-muted"
            >
              {words}
            </Label>
          </g>
        );
      })}
    </Part>
  );
}
