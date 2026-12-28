import { useEffect, useRef, useState } from "react";
import { cn } from "../../lib/cn.ts";
import { type ButtonSize, type ButtonVariant, buttonClasses } from "../../ui/Button.tsx";
import { IconArrowUpRight, IconCheck } from "../../ui/icons.tsx";

/** The Solana Foundation's devnet faucet (spec 8, the no-SOL warning). */
export const DEVNET_FAUCET_URL = "https://faucet.solana.com";

/** How long the line beside the link stays once the page is visible again, in ms (spec 8). */
const NOTE_VISIBLE_MS = 10_000;

type Note = { readonly kind: "idle" | "copied" | "refused"; readonly seq: number };

/**
 * A link to the devnet faucet, opened in a new tab with no opener and no
 * referrer. Show it only when the endpoint's genesis hash is devnet's (spec
 * 8): SOL sent to a devnet key's address on another cluster is exposed.
 *
 * With `address`, following the link also copies it (spec 8): the faucet page
 * takes no address from the link. The copy starts in the click itself, while
 * this page still has focus, and the link opens whether or not it succeeds. A
 * polite line beside the link then says the address was copied and to paste
 * it there, or, when the clipboard is refused or missing, shows the full
 * address to copy by hand. The faucet opens in front, so the copied line
 * counts down only while this page is visible: it stays until the page has
 * been visible for 10 seconds in a row after the click. The refused line
 * stays while the link is shown.
 */
export function FaucetLink({
  variant = "primary",
  size = "md",
  className,
  children = "Get devnet SOL",
  address,
}: {
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
  children?: string;
  /** The address to copy when the link is followed. */
  address?: string;
}) {
  const [note, setNote] = useState<Note>({ kind: "idle", seq: 0 });
  const seq = useRef(0);

  // A copied line gets its own countdown, which runs only while the page is visible. A refused line
  // stays while the link is shown: it holds the only full copy of the address in the wallet menu.
  useEffect(() => {
    if (note.kind !== "copied") return;
    let timer: number | undefined;
    const arm = () => {
      window.clearTimeout(timer);
      timer = undefined;
      if (document.visibilityState === "visible") {
        timer = window.setTimeout(
          () =>
            setNote((current) =>
              current.seq === note.seq ? { ...current, kind: "idle" } : current,
            ),
          NOTE_VISIBLE_MS,
        );
      }
    };
    arm();
    document.addEventListener("visibilitychange", arm);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", arm);
    };
  }, [note.kind, note.seq]);

  const show = (kind: "copied" | "refused") => {
    seq.current += 1;
    setNote({ kind, seq: seq.current });
  };

  const onClick = () => {
    if (!address) return;
    // Not awaited and no preventDefault: the link opens as usual, and the copy was asked for while focused.
    const write = navigator.clipboard?.writeText(address);
    if (!write) {
      show("refused");
      return;
    }
    write.then(
      () => show("copied"),
      () => show("refused"),
    );
  };

  const link = (
    <a
      href={DEVNET_FAUCET_URL}
      target="_blank"
      rel="noopener noreferrer"
      data-faucet=""
      className={cn(buttonClasses({ variant, size }), className)}
      onClick={onClick}
    >
      {children}
      <IconArrowUpRight size={16} />
      <span className="sr-only">
        {address
          ? " (opens faucet.solana.com in a new tab and copies the address)"
          : " (opens faucet.solana.com in a new tab)"}
      </span>
    </a>
  );
  if (!address) return link;
  return (
    <>
      {link}
      <span
        role="status"
        data-faucet-note={note.kind}
        className={cn(
          "basis-full text-xs",
          note.kind === "idle" ? "sr-only" : "animate-enter",
          note.kind === "copied" ? "text-ink" : "text-ink-muted",
        )}
      >
        {note.kind === "copied" ? (
          <>
            {/* Inline, so it wraps with the words in a right-aligned column. */}
            <IconCheck size={13} className="mr-1.5 inline-block align-[-2px] text-success" />
            Address copied. Paste it on the faucet page and choose devnet.
          </>
        ) : note.kind === "refused" ? (
          <span className="flex flex-col gap-1.5">
            <span>
              The address could not be copied. Copy it from here, paste it on the faucet page and
              choose devnet:
            </span>
            <code
              className="tabular select-all break-all rounded-sm border border-line bg-surface px-2 py-1 text-left font-mono text-ink"
              data-faucet-address=""
            >
              {address}
            </code>
          </span>
        ) : null}
      </span>
    </>
  );
}
