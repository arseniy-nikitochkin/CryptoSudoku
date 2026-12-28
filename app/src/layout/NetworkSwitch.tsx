import type { NetworkName } from "../chain/types.ts";
import { NETWORK_OPTIONS, selectNetwork, useNetwork } from "../features/wallet/gateway.ts";
import { cn } from "../lib/cn.ts";
import { Dot } from "../ui/Badge.tsx";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";

const LABELS: Record<NetworkName, string> = { simulation: "Simulated chain", devnet: "Devnet" };

/**
 * The network switch (spec 8): the simulated chain and devnet, which says in
 * its tooltip that its SOL and tokens have no value. The choice is remembered
 * in this browser; the server renders the simulation.
 */
export function NetworkSwitch({
  size = "sm",
  block = false,
  className,
}: {
  size?: "sm" | "md";
  block?: boolean;
  className?: string;
}) {
  const network = useNetwork();
  return (
    <SegmentedControl<NetworkName>
      aria-label="Network"
      size={size}
      block={block}
      className={cn(className)}
      value={network}
      onChange={selectNetwork}
      options={NETWORK_OPTIONS.map((option) => ({
        value: option.network,
        label: option.tag ? (
          <span className="inline-flex items-baseline gap-1.5">
            {LABELS[option.network]}{" "}
            <span className="text-[0.625rem] text-ink-faint uppercase tracking-wider">
              {option.tag}
            </span>
          </span>
        ) : (
          LABELS[option.network]
        ),
        leading:
          option.network === network ? (
            <Dot className={option.network === "devnet" ? "bg-success" : "bg-accent"} live />
          ) : undefined,
        disabled: !option.available,
        reason: option.reason ?? undefined,
      }))}
    />
  );
}
