import { Dot } from "../ui/Badge.tsx";

/**
 * The persistent marker that the chain is simulated (spec 8): every screen
 * carries it until the SDK and the devnet deployment are wired.
 */
export function SimulatedBanner() {
  return (
    <div
      role="note"
      aria-label="Simulated chain"
      className="border-line border-b bg-sunken px-5 text-ink-muted text-xs sm:px-8 lg:px-10"
    >
      <p className="flex h-8 items-center gap-2.5 overflow-hidden whitespace-nowrap">
        <Dot className="bg-accent" live />
        <span className="font-medium text-ink">Simulated chain</span>
        <span className="text-ink-faint" aria-hidden="true">
          /
        </span>
        <span className="truncate">
          <span className="sm:hidden">nothing here is sent to a network</span>
          <span className="hidden sm:inline">
            Every transaction runs against a model of the program in this browser. Nothing is sent
            to a network.
          </span>
        </span>
      </p>
    </div>
  );
}
