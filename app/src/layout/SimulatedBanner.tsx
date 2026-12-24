import type { ReactNode } from "react";
import { checkDevnetEndpoint, useDevnetEndpoint } from "../features/devnet/endpoint.ts";
import { selectNetwork, useNetwork } from "../features/wallet/gateway.ts";
import { Dot } from "../ui/Badge.tsx";

function Strip({
  label,
  dot,
  title,
  short,
  long,
  action,
  animate = false,
}: {
  label: string;
  dot: ReactNode;
  title: string;
  short: string;
  long: string;
  action?: ReactNode;
  animate?: boolean;
}) {
  return (
    <div
      role="note"
      aria-label={label}
      data-network-note={label}
      className="border-line border-b bg-sunken px-5 text-ink-muted text-xs sm:px-8 lg:px-10"
    >
      <p
        className={
          animate
            ? "flex h-8 animate-fade items-center gap-2.5 overflow-hidden whitespace-nowrap"
            : "flex h-8 items-center gap-2.5 overflow-hidden whitespace-nowrap"
        }
      >
        {dot}
        <span className="font-medium text-ink">{title}</span>
        <span className="text-ink-faint" aria-hidden="true">
          /
        </span>
        <span className="min-w-0 truncate">
          <span className="sm:hidden">{short}</span>
          <span className="hidden sm:inline">{long}</span>
        </span>
        {action ? <span className="ml-auto shrink-0 pl-3">{action}</span> : null}
      </p>
    </div>
  );
}

function StripAction({ onClick, children }: { onClick: () => void; children: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded-xs font-medium text-ink underline decoration-line-strong underline-offset-2 transition-quiet hover:decoration-ink"
    >
      {children}
    </button>
  );
}

/** The devnet preview's note, which also says when the endpoint is not devnet and the preview is off. */
function DevnetNote() {
  const endpoint = useDevnetEndpoint();
  switch (endpoint.status) {
    case "other":
      return (
        <Strip
          animate
          label="Devnet preview"
          dot={<Dot className="bg-ink-faint" />}
          title="Devnet preview off"
          short="the RPC endpoint is not devnet"
          long="The configured RPC endpoint is not devnet, so the preview reads nothing and offers no account."
          action={
            <StripAction onClick={() => selectNetwork("simulation")}>
              Use the simulated chain
            </StripAction>
          }
        />
      );
    case "failed":
      return (
        <Strip
          animate
          label="Devnet preview"
          dot={<Dot className="bg-ink-faint" />}
          title="Devnet preview"
          short="the RPC endpoint did not answer"
          long="The RPC endpoint did not answer, so it is not yet confirmed as devnet. Nothing is read until it is."
          action={<StripAction onClick={() => void checkDevnetEndpoint()}>Try again</StripAction>}
        />
      );
    case "devnet":
      return (
        <Strip
          animate
          label="Devnet preview"
          dot={<Dot className="bg-success" live />}
          title="Devnet preview"
          short="real balance and clock, nothing is sent"
          long="Your wallet, its SOL balance and the chain's clock are real. This version of the app does not act on devnet yet, so nothing is sent."
        />
      );
    default:
      // What is real is said only once the endpoint is confirmed as devnet.
      return (
        <Strip
          animate
          label="Devnet preview"
          dot={<Dot className="bg-ink-faint" />}
          title="Devnet preview"
          short="checking the endpoint, nothing is sent"
          long="Checking that the RPC endpoint is devnet. This version of the app does not act on devnet yet, so nothing is sent."
        />
      );
  }
}

/**
 * The persistent marker of where chain actions run (spec 8): every screen of
 * the simulation says it is simulated, and every screen of the devnet preview
 * says it is a preview that reads devnet and sends nothing. The server renders
 * the simulation's note; a browser that remembers devnet swaps it in after
 * hydration.
 */
export function SimulatedBanner() {
  const network = useNetwork();
  if (network === "devnet") return <DevnetNote />;
  return (
    <Strip
      label="Simulated chain"
      dot={<Dot className="bg-accent" live />}
      title="Simulated chain"
      short="nothing here is sent to a network"
      long="Every transaction runs against a model of the program in this browser. Nothing is sent to a network."
    />
  );
}
