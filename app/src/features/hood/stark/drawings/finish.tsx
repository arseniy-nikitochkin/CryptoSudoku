/**
 * The end of the run: the final transaction, which records the winner and
 * pays (drawn only, in the lab), and the verdict.
 */

import { shortenAddress } from "../../../../lib/format.ts";
import { type HoodHint, Part } from "../../draw/hints.tsx";
import { STARK_TITLES } from "../titles.ts";
import { bezierPath, easeOut, n2, span, wire } from "./geometry.ts";
import {
  CheckMark,
  CrossMark,
  capital,
  DrawPath,
  Eyebrow,
  Label,
  Para,
  STARK,
  StarkSvg,
  textAt,
  textWidth,
  useNarrow,
  usePanelScale,
  wrapText,
  wrapWords,
  X0,
  X1,
} from "./kit.tsx";
import { type StarkDrawingProps, shownProgress } from "./props.ts";

function walletOf(props: StarkDrawingProps): string | null {
  return props.run?.statement.wallet.address ?? props.live?.wallet ?? null;
}

/** Whether the final transaction happens: in the lab, only after an accepted proof. */
function finalReached(props: StarkDrawingProps): boolean {
  if (props.run) return props.run.verdict.outcome === "accepted";
  return props.live?.outcome !== "rejected";
}

export function describeFinalTransaction(props: StarkDrawingProps): string {
  const wallet = walletOf(props);
  if (!finalReached(props))
    return "Not reached: the proof was not accepted, so no winner is recorded and nothing is paid.";
  const head = `After the last verification step, one more transaction records ${wallet ? shortenAddress(wallet, 4) : "the solver"} as a winner and pays the share from the bounty's vault.`;
  if (props.run) return `${head} The lab draws this transaction; nothing is sent.`;
  return `${head} Its state: ${props.live?.finish ?? "pending"}.`;
}

/** The final transaction's hints: the transaction, the winners' record and the solver's wallet. */
function finishHints(lab: boolean): HoodHint[] {
  return [
    {
      id: "finish",
      name: "Final transaction",
      text: lab
        ? "Sent once every verification step has passed, to read the buffer's result, record the winner and pay. Here it is drawn, not sent."
        : "Sent once every verification step has passed. It reads the buffer's result, records the winner and pays.",
      links: ["winners", "solver"],
    },
    {
      id: "winners",
      name: "Winners",
      text: "The bounty's record of its winners. This solver is added, so the same wallet cannot win twice.",
      links: ["finish"],
    },
    {
      id: "solver",
      name: "Solver's wallet",
      text: "Receives one winner's share of the prize pool, paid from the bounty's vault.",
      links: ["finish"],
    },
  ];
}

/** The drawing's one region, which a narrow drawing scales up. */
const FINISH_BOX = [16, 18, X0 + 298, 296] as const;

export function FinalTransactionDrawing(props: StarkDrawingProps) {
  const { run, frame, live } = props;
  const p = shownProgress(props);
  const reached = finalReached(props);
  const mode = reached ? "drawn" : "not-reached";
  const tag = !reached ? undefined : run ? "Drawn, not sent" : "Drawn";
  const wallet = walletOf(props);
  const card = easeOut(span(p, 0, 0.2));
  const record = span(p, 0.25, 0.55);
  const pay = span(p, 0.5, 0.85);
  const state = capital(run ? (p >= 1 ? "drawn" : "") : (live?.finish ?? "pending"));
  const failed = !run && live?.finish === "failed";

  // Narrow: the boxes come closer, so the drawing stacks as one panel scaled up.
  const narrow = useNarrow();
  const right = narrow ? X0 + 290 : X1;
  const tx: readonly [number, number] = [X0 + 70, 150];
  const boxX = narrow ? 200 : 330;
  const winners: readonly [number, number] = [boxX, 92];
  const solver: readonly [number, number] = [boxX, 206];
  // The card and the boxes are sized from their lines at the size those render:
  // the drawing's when it is wide, its stacked panel's when it is narrow.
  const scale = usePanelScale(FINISH_BOX);
  const txSize = textAt(9.5, scale);
  const statusSize = textAt(9, scale);
  const noteSize = textAt(9.5, scale);
  const titleSize = textAt(11.5, scale);
  const txLines = ["Proof verified in 8 steps", "Reads the buffer's result"];
  const status = run ? "Drawn, not sent" : state;
  const cardW = Math.max(
    140,
    28 +
      Math.max(
        textWidth("Finish", titleSize),
        ...txLines.map((l) => textWidth(l, txSize)),
        textWidth(status, statusSize, { mono: true }),
      ),
  );
  const shareLines = wrapText("The share, from the vault", noteSize, right - boxX - 24);
  const solverH = Math.max(52, 37 + (shareLines.length - 1) * noteSize * 1.25 + 0.4 * noteSize + 8);

  const body = (
    <g>
      <Eyebrow x={X0} y={30}>
        Final transaction
      </Eyebrow>
      <Label x={X0} y={48} size={9.5} className="fill-ink-muted">
        Records the winner and pays the share
      </Label>
      <Part hint="finish" shown={card > 0}>
        <g opacity={card < 1 ? n2(card) : undefined}>
          <rect
            x={X0}
            y={tx[1] - 40}
            width={n2(cardW)}
            height={80}
            rx={10}
            strokeWidth={1.2}
            className={failed ? "fill-danger-soft stroke-danger" : `${STARK.soft} ${STARK.stroke}`}
          />
          <Label x={X0 + 14} y={tx[1] - 18} size={11.5} className="fill-ink" weight="medium">
            Finish
          </Label>
          {txLines.map((line, k) => (
            <Label
              key={line}
              x={X0 + 14}
              y={tx[1] - 2 + k * 15}
              size={9.5}
              className="fill-ink-muted"
            >
              {line}
            </Label>
          ))}
          <Label x={X0 + 14} y={tx[1] + 30} size={9} className="fill-ink-faint" mono>
            {status}
          </Label>
        </g>
      </Part>
      <Part tags={["winners"]}>
        <DrawPath
          d={bezierPath(wire([X0 + cardW, tx[1] - 12], [winners[0] - 8, winners[1]], 0.5))}
          t={record}
          strokeWidth={1.1}
          className={STARK.stroke}
        />
      </Part>
      <Part tags={["solver"]}>
        <DrawPath
          d={bezierPath(wire([X0 + cardW, tx[1] + 12], [solver[0] - 8, solver[1]], 0.5))}
          t={pay}
          strokeWidth={1.1}
          className={STARK.stroke}
        />
      </Part>
      <Part hint="winners" shown={span(record, 0.6, 1) > 0}>
        <g opacity={n2(span(record, 0.6, 1))}>
          <rect
            x={winners[0]}
            y={winners[1] - 26}
            width={right - winners[0]}
            height={52}
            rx={8}
            strokeWidth={1}
            className="fill-surface stroke-line-strong"
          />
          <Label
            x={winners[0] + 12}
            y={winners[1] - 6}
            size={10.5}
            className="fill-ink"
            weight="medium"
          >
            Winners
          </Label>
          <Label x={winners[0] + 12} y={winners[1] + 11} size={9.5} className="fill-ink-muted" mono>
            {wallet ? `+ ${shortenAddress(wallet, 4)}` : "+ the solver"}
          </Label>
        </g>
      </Part>
      <Part hint="solver" shown={span(pay, 0.6, 1) > 0}>
        <g opacity={n2(span(pay, 0.6, 1))}>
          <rect
            x={solver[0]}
            y={solver[1] - 26}
            width={right - solver[0]}
            height={n2(solverH)}
            rx={8}
            strokeWidth={1}
            className="fill-surface stroke-line-strong"
          />
          <Label
            x={solver[0] + 12}
            y={solver[1] - 6}
            size={10.5}
            className="fill-ink"
            weight="medium"
          >
            Solver's wallet
          </Label>
          {shareLines.map((line, k) => (
            <Label
              key={line}
              x={solver[0] + 12}
              y={solver[1] + 11 + k * noteSize * 1.25}
              size={9.5}
              className="fill-ink-muted"
            >
              {line}
            </Label>
          ))}
        </g>
      </Part>
      {reached ? (
        <Part>
          <Para x={X0} y={272} width={right - X0} size={9.5}>
            {run
              ? "The lab draws this transaction; no bounty, no vault and no payment exist here."
              : "The amounts are the bounty's; this drawing shows the flow only."}
          </Para>
        </Part>
      ) : null}
    </g>
  );

  return (
    <StarkSvg
      stage="final-transaction"
      status={frame.status}
      title={STARK_TITLES["final-transaction"]}
      desc={describeFinalTransaction(props)}
      mode={mode}
      hints={finishHints(run !== null)}
      tag={tag}
      reason="Not reached: the proof was not accepted."
      panels={[{ key: "finish", box: FINISH_BOX, node: body }]}
    >
      {body}
    </StarkSvg>
  );
}

export function describeVerdict(props: StarkDrawingProps): string {
  const { run, live } = props;
  if (run) {
    const v = run.verdict;
    if (v.outcome === "accepted") return `${v.message} The toy proof passed all 8 steps.`;
    if (v.outcome === "refused") return v.message;
    const zeta = run.divergence?.challenges.find((c) => c.symbol === "ζ");
    return `${v.message}${zeta ? ` The proof was made for ${run.statement.wallet.address} and checked with ${run.statement.verifierWallet.address}: with another wallet the transcript draws ζ = ${zeta.verifier} instead of ${zeta.prover}, so the opened values no longer satisfy the constraints there.` : ""}`;
  }
  if (live?.outcome === "accepted") return live.outcomeText ?? "Accepted.";
  if (live?.outcome === "rejected") return live.outcomeText ?? "Rejected.";
  return "The verdict is not known yet.";
}

export function VerdictDrawing(props: StarkDrawingProps) {
  const { run, frame, live } = props;
  const p = shownProgress(props);
  const narrow = useNarrow();
  const outcome = run ? run.verdict.outcome : (live?.outcome ?? null);
  const t = easeOut(span(p, 0, 0.5));
  const mark = span(p, 0.2, 0.7);
  const words = span(p, 0.45, 0.8);
  const detail = span(p, 0.7, 1);
  const good = outcome === "accepted";
  const cx = 240;
  const cy = 112;
  const heading =
    outcome === "accepted"
      ? "Accepted"
      : outcome === "rejected"
        ? run?.verification?.firstFailure
          ? `Rejected at step ${run.verification.firstFailure.step}`
          : "Rejected"
        : outcome === "refused"
          ? "No proof"
          : "Waiting for the verdict";
  const zeta = run?.divergence?.challenges.find((c) => c.symbol === "ζ");
  const lines: string[] = run
    ? outcome === "accepted"
      ? [
          "Every check passed: the transcript, the out-of-domain equation,",
          "the grinding, every path and fold, and the constant final layer.",
        ]
      : outcome === "refused"
        ? [
            `The prover stopped at trace row ${run.refusal?.row ?? ""}: “${run.refusal?.constraint.label ?? ""}” fails.`,
            "A wrong solution has no valid trace, so no valid proof can exist.",
          ]
        : [
            `${run.verification?.firstFailure?.label ?? "A check"} failed. The proof was made for ${shortenAddress(run.statement.wallet.address, 4)};`,
            zeta
              ? `with ${shortenAddress(run.statement.verifierWallet.address, 4)}, the transcript draws ζ = ${zeta.verifier}, not ${zeta.prover}.`
              : "",
          ]
    : [live?.outcomeText ?? ""];

  const hints: HoodHint[] = outcome
    ? [
        {
          id: "verdict",
          name: heading,
          text: good
            ? "The verifier accepted the proof, so the program records the winner and pays."
            : "Nothing is recorded and nobody is paid.",
        },
      ]
    : [];
  return (
    <StarkSvg
      stage="verdict"
      status={frame.status}
      title={STARK_TITLES.verdict}
      desc={describeVerdict(props)}
      mode={run ? "computed" : "drawn"}
      tag={run ? "Toy proof" : "Live run"}
      hints={hints}
    >
      <Eyebrow x={X0} y={30}>
        Verdict
      </Eyebrow>
      {outcome ? (
        <Part hint="verdict" shown={t > 0}>
          <circle
            cx={cx}
            cy={cy}
            r={n2(34 * t)}
            className={good ? "fill-success-soft" : "fill-danger-soft"}
          />
          <circle
            cx={cx}
            cy={cy}
            r={34}
            fill="none"
            strokeWidth={1.4}
            className={good ? "stroke-success" : "stroke-danger"}
            opacity={n2(t)}
          />
          {good ? (
            <CheckMark x={cx} y={cy} s={30} t={mark} className="stroke-success" />
          ) : (
            <CrossMark x={cx} y={cy} s={24} t={mark} className="stroke-danger" />
          )}
          <Label
            x={cx}
            y={cy + 66}
            size={17}
            anchor="middle"
            className={good ? "fill-ink" : "fill-danger"}
            weight="medium"
            opacity={words}
          >
            {heading}
          </Label>
          {(narrow
            ? lines.filter(Boolean).flatMap((l) => wrapWords(l, 44))
            : lines.filter(Boolean)
          ).map((line, k) => (
            <Label
              key={line}
              x={cx}
              y={cy + 92 + k * 16}
              size={10.5}
              anchor="middle"
              className="fill-ink-muted"
              opacity={detail}
            >
              {line}
            </Label>
          ))}
        </Part>
      ) : (
        <Label x={cx} y={cy} size={11} anchor="middle" className="fill-ink-faint">
          {heading}
        </Label>
      )}
    </StarkSvg>
  );
}
