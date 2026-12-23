import { cn } from "../lib/cn.ts";
import { Dot } from "../ui/Badge.tsx";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";

/** Where chain actions run. Only the simulation exists until M7 and M8 (spec 8). */
export type Network = "simulated" | "devnet";

const DEVNET_REASON =
  "Coming. Devnet waits for the TypeScript SDK and the program's devnet deployment. Until then every action runs on a simulation in this browser.";

/** The network switch: "Simulated chain" is live; devnet is shown as coming and cannot be chosen. */
export function NetworkSwitch({
  size = "sm",
  block = false,
  className,
}: {
  size?: "sm" | "md";
  block?: boolean;
  className?: string;
}) {
  return (
    <SegmentedControl<Network>
      aria-label="Network"
      size={size}
      block={block}
      className={cn(className)}
      value="simulated"
      onChange={() => {
        // Devnet is disabled until the SDK and the deployment exist.
      }}
      options={[
        {
          value: "simulated",
          label: "Simulated chain",
          leading: <Dot className="bg-accent" live />,
        },
        {
          value: "devnet",
          label: (
            <span className="inline-flex items-baseline gap-1.5">
              Devnet{" "}
              <span className="text-[0.625rem] text-ink-faint uppercase tracking-wider">soon</span>
            </span>
          ),
          disabled: true,
          reason: DEVNET_REASON,
        },
      ]}
    />
  );
}
