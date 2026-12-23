import type { ReactNode } from "react";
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

/** Settings for small screens: network, theme and wallet, in a bottom sheet. */
export function MobileMenu({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Settings" side="auto">
      <Row label="Network">
        <NetworkSwitch size="md" block />
        <p className="text-ink-muted text-xs">
          Every action runs on a simulation of the program in this browser. Nothing is sent to a
          network.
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
