import { useEffect, useRef, useState } from "react";
import { cn } from "../lib/cn.ts";
import { shortenAddress } from "../lib/format.ts";
import { IconButton } from "./IconButton.tsx";
import { IconCheck, IconCopy } from "./icons.tsx";

/** Props of {@link Address}. */
export type AddressProps = {
  /** A base58 address, a signature or a hex hash. */
  value: string;
  /** Characters kept at each end. */
  chars?: number;
  /** What the value is, for screen readers and the copy button: "Bounty", "Signature". */
  kind?: string;
  /** Show a copy button. */
  copy?: boolean;
  /** "sm" for data rows; "inherit" takes the surrounding text size, as in a heading. */
  size?: "sm" | "inherit";
  className?: string;
};

/**
 * A shortened address or hash in monospace, with the full value on hover and a copy button.
 * When the clipboard is refused it shows the full value, to select and copy by hand.
 */
export function Address({
  value,
  chars = 4,
  kind = "Address",
  copy = true,
  size = "sm",
  className,
}: AddressProps) {
  const [copied, setCopied] = useState(false);
  const [refused, setRefused] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setRefused(false);
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setRefused(true);
    }
  };

  return (
    <span className={cn("inline-flex items-center gap-1", className)}>
      <span className="sr-only">{kind} </span>
      <span
        title={value}
        className={cn(
          "tabular select-all font-mono text-ink",
          size === "sm" && "text-sm",
          refused && "break-all",
        )}
      >
        {refused ? value : shortenAddress(value, chars)}
      </span>
      {copy ? (
        <IconButton
          size="sm"
          label={copied ? "Copied" : `Copy ${kind.toLowerCase()}`}
          icon={copied ? <IconCheck size={15} className="text-success" /> : <IconCopy size={15} />}
          onClick={onCopy}
        />
      ) : null}
      <span className="sr-only" aria-live="polite">
        {copied ? "Copied" : refused ? "Not copied. The full text is shown, to copy by hand." : ""}
      </span>
    </span>
  );
}
