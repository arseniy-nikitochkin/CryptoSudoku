import type { ReactNode } from "react";
import {
  type DevnetEndpoint,
  endpointProblem,
  useDevnetEndpoint,
} from "../features/devnet/endpoint.ts";
import { useNetwork } from "../features/wallet/gateway.ts";
import { Sheet } from "../ui/Sheet.tsx";
import { NetworkSwitch } from "./NetworkSwitch.tsx";
import { ThemeSegmented } from "./ThemeSwitch.tsx";
import { WalletButton } from "./WalletButton.tsx";

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2.5 border-line border-b py-5 first:pt-0 last:border-b-0">
      <h3 className="eyebrow">{label}</h3>
      {children}
    </section>
  );
}

/** The devnet preview's line: what is real only once the endpoint is confirmed as devnet. */
function devnetNote(endpoint: DevnetEndpoint): string {
  const sent = "This version of the app does not act on devnet yet, so nothing is sent.";
  switch (endpoint.status) {
    case "devnet":
      return `The devnet preview: your wallet, its SOL balance and the chain's clock are real. ${sent}`;
    case "other":
    case "failed":
      return `The devnet preview: ${endpointProblem(endpoint)} ${sent}`;
    default:
      return `The devnet preview: checking that the RPC endpoint is devnet. ${sent}`;
  }
}

/** Settings for small screens: network, theme and wallet, in a bottom sheet. */
export function MobileMenu({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const network = useNetwork();
  const endpoint = useDevnetEndpoint();
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Settings" side="auto">
      <Row label="Network">
        <NetworkSwitch size="md" block />
        <p className="text-ink-muted text-xs">
          {network === "devnet"
            ? devnetNote(endpoint)
            : "Every action runs on a simulation of the program in this browser. Nothing is sent to a network."}
        </p>
      </Row>
      <Row label="Theme">
        <ThemeSegmented block />
      </Row>
      <Row label="Wallet">
        <WalletButton block />
      </Row>
    </Sheet>
  );
}
