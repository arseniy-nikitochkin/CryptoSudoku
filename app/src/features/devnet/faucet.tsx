import { cn } from "../../lib/cn.ts";
import { type ButtonSize, type ButtonVariant, buttonClasses } from "../../ui/Button.tsx";
import { IconArrowUpRight } from "../../ui/icons.tsx";

/** The Solana Foundation's devnet faucet (spec 8, the no-SOL warning). */
export const DEVNET_FAUCET_URL = "https://faucet.solana.com";

/**
 * A link to the devnet faucet, opened in a new tab with no opener and no
 * referrer. Show it only when the endpoint's genesis hash is devnet's (spec
 * 8): SOL sent to a devnet key's address on another cluster is exposed.
 */
export function FaucetLink({
  variant = "primary",
  size = "md",
  className,
  children = "Get devnet SOL",
}: {
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
  children?: string;
}) {
  return (
    <a
      href={DEVNET_FAUCET_URL}
      target="_blank"
      rel="noopener noreferrer"
      data-faucet=""
      className={cn(buttonClasses({ variant, size }), className)}
    >
      {children}
      <IconArrowUpRight size={16} />
      <span className="sr-only"> (opens faucet.solana.com in a new tab)</span>
    </a>
  );
}
