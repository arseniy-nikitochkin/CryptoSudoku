import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { cn } from "../../lib/cn.ts";
import { Dot } from "../../ui/Badge.tsx";
import { Button } from "../../ui/Button.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { IconChevronDown, IconCopy, IconInfo, IconShuffle } from "../../ui/icons.tsx";
import { Kbd } from "../../ui/Kbd.tsx";
import { Spinner } from "../../ui/Spinner.tsx";
import { Tooltip } from "../../ui/Tooltip.tsx";
import { IconClipboard, IconEye, IconEyeOff, IconFill, IconRedo, IconUndo } from "./icons.tsx";
import { useModKey } from "./platform.ts";
import type { AutofillStatus, Difficulty, GenerateStatus } from "./types.ts";
import type { BoardEditor } from "./useBoardEditor.ts";

/** Props of {@link TestingAid}. */
export type TestingAidProps = {
  /** Creator: generate a puzzle at this difficulty. Shows the generate control. */
  onGenerate?: ((difficulty: Difficulty) => void) | undefined;
  generateStatus?: GenerateStatus | undefined;
  /** Solver: fill in a solution found in the browser. Shows the auto-fill control. */
  onAutofill?: (() => void) | undefined;
  autofillStatus?: AutofillStatus | undefined;
  /**
   * Creator: show or hide the puzzle's solution in faint digits on the board. Shows the
   * control; `solutionShown` sets its pressed state and `solutionBusy` its spinner.
   */
  onToggleSolution?: (() => void) | undefined;
  solutionShown?: boolean | undefined;
  solutionBusy?: boolean | undefined;
  /** Creator: copy the puzzle's solution as text, to paste on the bounty's page. */
  onCopySolution?: (() => void) | undefined;
  /** Disables the solution controls, such as while the board is empty. */
  solutionDisabled?: boolean | undefined;
  defaultDifficulty?: Difficulty | undefined;
  readOnly?: boolean | undefined;
  className?: string | undefined;
};

/** Props of {@link BoardToolbar}. */
export type BoardToolbarProps = TestingAidProps & {
  /** The state from {@link useBoardEditor}. */
  editor: BoardEditor;
  /** Controls placed first in the row, such as the board size switch. */
  start?: ReactNode;
  /** Shows a Paste button; called with the clipboard's text. The caller parses it. */
  onPasteText?: ((text: string) => void) | undefined;
  /** A short message under the row, such as the result of a paste. */
  notice?: ReactNode;
};

const DIFFICULTIES: Array<[Difficulty, string]> = [
  ["easy", "Easy"],
  ["medium", "Medium"],
  ["hard", "Hard"],
];

const AID_NOTE =
  "For trying the chain actions without typing a board each time. It runs in this browser and adds nothing the program does not already allow.";

/** How long the toolbar's own messages stay, in ms. */
const NOTICE_MS = 6000;

function Shortcut({ keys }: { keys: string[] }) {
  return (
    <span className="ml-2 inline-flex gap-0.5">
      {keys.map((key) => (
        <Kbd key={key}>{key}</Kbd>
      ))}
    </span>
  );
}

function ToolButton({
  label,
  keys,
  shortcuts,
  icon,
  disabled,
  onClick,
}: {
  label: string;
  keys: string[];
  shortcuts: string;
  icon: ReactNode;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <Tooltip
      content={
        <span className="inline-flex items-center">
          {label}
          <Shortcut keys={keys} />
        </span>
      }
    >
      <IconButton
        label={label}
        tooltip={false}
        size="sm"
        icon={icon}
        disabled={disabled}
        aria-keyshortcuts={shortcuts}
        onClick={onClick}
      />
    </Tooltip>
  );
}

function StatusLine({
  tone,
  busy,
  children,
}: {
  tone?: "success" | "warning" | "danger";
  busy?: boolean;
  children: ReactNode;
}) {
  return (
    <span className="inline-flex animate-fade items-center gap-2">
      {busy ? (
        <Spinner className="size-3.5 text-ink-faint" />
      ) : tone ? (
        <Dot
          className={
            tone === "success" ? "bg-success" : tone === "warning" ? "bg-warning" : "bg-danger"
          }
        />
      ) : (
        <IconInfo size={14} className="text-ink-faint" />
      )}
      {children}
    </span>
  );
}

function aidStatus(generate: GenerateStatus, autofill: AutofillStatus): ReactNode {
  switch (generate.state) {
    case "working":
      return <StatusLine busy>Generating a puzzle…</StatusLine>;
    case "done":
      return generate.unique ? (
        <StatusLine tone="success">Unique solution</StatusLine>
      ) : (
        <StatusLine tone="warning">Uniqueness not proved</StatusLine>
      );
    case "failed":
      return <StatusLine>{generate.message}</StatusLine>;
  }
  switch (autofill.state) {
    case "working":
      return <StatusLine busy>Solving…</StatusLine>;
    case "done":
      return <StatusLine tone="success">Solution filled in</StatusLine>;
    case "no-solution":
      return <StatusLine tone="danger">This puzzle has no solution</StatusLine>;
    case "gave-up":
      return <StatusLine tone="warning">The solver gave up after 10 seconds</StatusLine>;
    case "failed":
      return <StatusLine>{autofill.message}</StatusLine>;
  }
  return null;
}

/**
 * The testing aid: generate a puzzle (creator) or fill in a solution (solver).
 * Drawn in a dashed outline, so it reads as a tool for testing rather than a
 * step of the product. It only reports what the page tells it.
 */
export function TestingAid({
  onGenerate,
  generateStatus = { state: "idle" },
  onAutofill,
  autofillStatus = { state: "idle" },
  onToggleSolution,
  solutionShown = false,
  solutionBusy = false,
  onCopySolution,
  solutionDisabled = false,
  defaultDifficulty = "medium",
  readOnly = false,
  className,
}: TestingAidProps) {
  const [difficulty, setDifficulty] = useState<Difficulty>(defaultDifficulty);
  const selectId = useId();
  if (!onGenerate && !onAutofill && !onToggleSolution && !onCopySolution) return null;
  const generating = generateStatus.state === "working";
  const filling = autofillStatus.state === "working";

  return (
    <div
      data-testing-aid=""
      className={cn("flex flex-wrap items-center gap-x-4 gap-y-2", className)}
    >
      <fieldset
        aria-label="Testing aid"
        className="min-w-0 rounded-md border border-line-strong border-dashed py-1 pr-1 pl-2.5"
      >
        <div className="inline-flex flex-wrap items-center gap-1">
          <span className="eyebrow">Testing aid</span>
          <Tooltip content={AID_NOTE}>
            <IconButton
              label="About the testing aid"
              tooltip={false}
              size="sm"
              icon={<IconInfo size={14} className="text-ink-faint" />}
            />
          </Tooltip>
          {onGenerate ? (
            <>
              <label htmlFor={selectId} className="sr-only">
                Difficulty
              </label>
              <span className="relative inline-flex items-center">
                <select
                  id={selectId}
                  value={difficulty}
                  disabled={readOnly || generating}
                  onChange={(e) => setDifficulty(e.target.value as Difficulty)}
                  className="h-8 cursor-pointer appearance-none rounded-sm bg-transparent pr-7 pl-2 text-ink-muted text-sm transition-quiet hover:bg-sunken hover:text-ink disabled:cursor-not-allowed pointer-coarse:h-11"
                >
                  {DIFFICULTIES.map(([value, name]) => (
                    <option key={value} value={value}>
                      {name}
                    </option>
                  ))}
                </select>
                <IconChevronDown
                  size={14}
                  className="pointer-events-none absolute right-2 text-ink-faint"
                />
              </span>
              <Button
                variant="ghost"
                size="sm"
                icon={<IconShuffle size={16} />}
                loading={generating}
                disabled={readOnly}
                onClick={() => onGenerate(difficulty)}
              >
                Generate
              </Button>
            </>
          ) : null}
          {onAutofill ? (
            <Button
              variant="ghost"
              size="sm"
              icon={<IconFill size={16} />}
              loading={filling}
              disabled={readOnly}
              onClick={onAutofill}
            >
              Auto-fill solution
            </Button>
          ) : null}
          {onToggleSolution ? (
            <Button
              variant="ghost"
              size="sm"
              aria-pressed={solutionShown}
              icon={solutionShown ? <IconEyeOff size={16} /> : <IconEye size={16} />}
              loading={solutionBusy}
              disabled={solutionDisabled}
              onClick={onToggleSolution}
            >
              {solutionShown ? "Hide solution" : "Show solution"}
            </Button>
          ) : null}
          {onCopySolution ? (
            <IconButton
              label="Copy solution"
              size="sm"
              icon={<IconCopy size={16} />}
              disabled={solutionDisabled || solutionBusy}
              onClick={onCopySolution}
            />
          ) : null}
        </div>
      </fieldset>
      <p role="status" className="min-w-0 text-ink-muted text-xs">
        {aidStatus(generateStatus, autofillStatus)}
      </p>
    </div>
  );
}

/**
 * Undo, redo, paste and clear, with an optional slot first in the row and the
 * testing aid when its callbacks are given. It takes callbacks and status and
 * computes nothing. A message under the row sits in the space above the board,
 * so it never moves the board.
 */
export function BoardToolbar({
  editor,
  start,
  onPasteText,
  notice,
  readOnly = false,
  className,
  ...aid
}: BoardToolbarProps) {
  const mod = useModKey();
  const [ownNotice, setOwnNotice] = useState<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const { cells, notes, givens } = editor;
  let hasEntries = false;
  for (let i = 0; i < cells.length && !hasEntries; i++) {
    hasEntries = (cells[i] !== 0 && !givens?.[i]) || notes[i] !== 0;
  }

  const say = (message: string) => {
    setOwnNotice(message);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOwnNotice(null), NOTICE_MS);
  };

  const paste = async () => {
    if (!onPasteText || readOnly) return;
    try {
      const text = await navigator.clipboard.readText();
      setOwnNotice(null);
      onPasteText(text);
    } catch {
      say(`The clipboard could not be read here. Select the board and press ${mod} V.`);
    }
  };

  const shown = notice ?? ownNotice;

  return (
    <div className={cn("relative flex flex-wrap items-center gap-x-4 gap-y-3", className)}>
      {start}
      <fieldset aria-label="Edit the board" className="ml-auto min-w-0">
        <div className="flex items-center gap-0.5">
          <ToolButton
            label="Undo"
            keys={[mod, "Z"]}
            shortcuts="Control+Z Meta+Z"
            icon={<IconUndo size={17} />}
            disabled={readOnly || !editor.canUndo}
            onClick={editor.undo}
          />
          <ToolButton
            label="Redo"
            keys={[mod, "⇧", "Z"]}
            shortcuts="Control+Shift+Z Meta+Shift+Z Control+Y"
            icon={<IconRedo size={17} />}
            disabled={readOnly || !editor.canRedo}
            onClick={editor.redo}
          />
          <span aria-hidden="true" className="mx-1.5 h-5 w-px bg-line" />
          {onPasteText ? (
            <Button
              variant="ghost"
              size="sm"
              icon={<IconClipboard size={16} />}
              disabled={readOnly}
              onClick={paste}
            >
              Paste
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            disabled={readOnly || !hasEntries}
            onClick={editor.clear}
          >
            {givens ? "Clear entries" : "Clear"}
          </Button>
        </div>
      </fieldset>
      {aid.onGenerate || aid.onAutofill ? <TestingAid readOnly={readOnly} {...aid} /> : null}
      <p
        role="status"
        className="pointer-events-none absolute top-full right-0 left-0 mt-0.5 truncate text-right text-ink-muted text-xs"
      >
        {shown ? <span className="animate-fade">{shown}</span> : null}
      </p>
    </div>
  );
}
