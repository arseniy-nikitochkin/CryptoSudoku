import { useId, useState, useSyncExternalStore } from "react";
import type { FaultSettings, SimulationControls, Unsubscribe } from "../../chain/index.ts";
import { cn } from "../../lib/cn.ts";
import { Button } from "../../ui/Button.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { IconChevronDown } from "../../ui/icons.tsx";
import { IconPause, IconPlay } from "../../ui/icons-extra.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { Switch } from "../../ui/Switch.tsx";
import { useClock } from "./context.ts";
import type { ActivityStore } from "./store.ts";

const SPEEDS = [
  { value: "0.5", label: "½×" },
  { value: "1", label: "1×" },
  { value: "2", label: "2×" },
  { value: "4", label: "4×" },
  { value: "16", label: "16×" },
] as const;
type SpeedValue = (typeof SPEEDS)[number]["value"];

const DROP_RATES = [
  { value: "0", label: "Off" },
  { value: "0.1", label: "10%" },
  { value: "0.3", label: "30%" },
] as const;
type DropRateValue = (typeof DROP_RATES)[number]["value"];

const CONGESTION = [
  { value: "none", label: "Calm" },
  { value: "busy", label: "Busy" },
  { value: "congested", label: "Congested" },
] as const;

const JUMPS = [
  { seconds: 60, label: "+1 min" },
  { seconds: 600, label: "+10 min" },
  { seconds: 3_600, label: "+1 h" },
] as const;

/**
 * The simulation's settings as an external store. They change through these
 * controls, and the simulation changes them itself (a dropped transaction
 * clears "drop next"), so they are read again after every event.
 */
interface SettingsStore {
  subscribe(listener: () => void): Unsubscribe;
  getFaults(): FaultSettings;
  getBots(): boolean;
  /** Tells subscribers about a change made here. */
  changed(): void;
}

const settingsStores = new WeakMap<SimulationControls, SettingsStore>();

function settingsStore(sim: SimulationControls, activity: ActivityStore): SettingsStore {
  let store = settingsStores.get(sim);
  if (!store) {
    const listeners = new Set<() => void>();
    store = {
      subscribe(listener) {
        listeners.add(listener);
        const off = activity.subscribe(listener);
        return () => {
          listeners.delete(listener);
          off();
        };
      },
      getFaults: () => sim.getFaults(),
      getBots: () => sim.botsEnabled(),
      changed() {
        for (const listener of [...listeners]) listener();
      },
    };
    settingsStores.set(sim, store);
  }
  return store;
}

const NO_FAULTS: FaultSettings = { dropNext: false, dropRate: 0, congestion: "none" };
const noSubscribe = () => () => {};

function speedValue(speed: number | undefined): SpeedValue | "" {
  const match = SPEEDS.find((s) => Number(s.value) === speed);
  return match ? match.value : "";
}

function dropRateValue(rate: number): DropRateValue | "" {
  const match = DROP_RATES.find((r) => Number(r.value) === rate);
  return match ? match.value : "";
}

/** Props of {@link SimControls}. */
export type SimControlsProps = {
  sim: SimulationControls;
  activity: ActivityStore;
  /** Show the simulated creators and solvers switch (the app's world has them; the walkthrough's does not). */
  showBots?: boolean;
  className?: string;
};

/**
 * A compact strip of the simulation's testing aids (spec 8): pause, speed,
 * and, folded away, the clock jumps and the faults that make a transaction
 * expire and be resent, or the network slow.
 */
export function SimControls({ sim, activity, showBots = true, className }: SimControlsProps) {
  const clock = useClock();
  const store = settingsStore(sim, activity);
  const faults = useSyncExternalStore(store.subscribe, store.getFaults, () => NO_FAULTS);
  const bots = useSyncExternalStore(
    showBots ? store.subscribe : noSubscribe,
    store.getBots,
    () => false,
  );
  const [moving, setMoving] = useState<number | null>(null);
  const paused = clock?.paused ?? false;
  const id = useId();

  const setFaults = (next: Partial<FaultSettings>) => {
    sim.setFaults(next);
    store.changed();
  };
  const jump = (seconds: number) => {
    setMoving(seconds);
    sim.advanceClock(seconds).then(
      () => setMoving(null),
      () => setMoving(null),
    );
  };

  return (
    <section
      aria-label="Simulation controls"
      className={cn("flex flex-col gap-2 rounded-lg border border-line bg-sunken p-2", className)}
    >
      <div className="flex items-center gap-2">
        <IconButton
          label={paused ? "Resume the clock" : "Pause the clock"}
          aria-pressed={paused}
          size="sm"
          variant="quiet"
          icon={paused ? <IconPlay size={15} /> : <IconPause size={15} />}
          onClick={() => sim.setPaused(!paused)}
        />
        <SegmentedControl
          aria-label="Simulation speed"
          size="sm"
          block
          options={SPEEDS}
          value={speedValue(clock?.speed) as SpeedValue}
          onChange={(value) => sim.setSpeed(Number(value))}
        />
      </div>
      <details className="group/sim">
        <summary
          className={cn(
            "flex cursor-pointer list-none items-center justify-between gap-2 rounded-md px-2 py-1.5 text-xs",
            "text-ink-muted transition-quiet hover:text-ink pointer-coarse:min-h-11",
            "focus-visible:outline-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden",
          )}
        >
          <span className="flex items-center gap-2">
            Clock and faults
            {faults.dropNext || faults.dropRate > 0 || faults.congestion !== "none" ? (
              <span className="rounded-full bg-warning-soft px-1.5 py-0.5 text-[0.625rem] text-warning">
                faults on
              </span>
            ) : null}
            {paused ? (
              <span className="rounded-full bg-surface px-1.5 py-0.5 text-[0.625rem] text-ink-muted">
                paused
              </span>
            ) : null}
          </span>
          <IconChevronDown
            size={14}
            className="motion-fade transition-transform duration-(--dur-base) group-open/sim:rotate-180"
          />
        </summary>
        <div className="flex flex-col gap-3 px-2 pt-2 pb-1">
          <div className="flex flex-col gap-1.5">
            <span className="eyebrow">Move the clock forward</span>
            <div className="flex flex-wrap gap-1.5">
              {JUMPS.map((j) => (
                <Button
                  key={j.seconds}
                  size="sm"
                  variant="quiet"
                  loading={moving === j.seconds}
                  disabled={moving !== null && moving !== j.seconds}
                  onClick={() => jump(j.seconds)}
                  className="tabular font-mono"
                >
                  {j.label}
                </Button>
              ))}
            </div>
          </div>
          <Switch
            label="Drop the next transaction"
            description="Its blockhash expires; it is signed again and resent with a higher fee."
            checked={faults.dropNext}
            onCheckedChange={(on) => setFaults({ dropNext: on })}
          />
          <div className="flex flex-col gap-1.5">
            <span id={`${id}-drop`} className="eyebrow">
              Drop first attempts
            </span>
            <SegmentedControl
              aria-labelledby={`${id}-drop`}
              size="sm"
              block
              options={DROP_RATES}
              value={dropRateValue(faults.dropRate) as DropRateValue}
              onChange={(value) => setFaults({ dropRate: Number(value) })}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <span id={`${id}-net`} className="eyebrow">
              Network
            </span>
            <SegmentedControl
              aria-labelledby={`${id}-net`}
              size="sm"
              block
              options={CONGESTION}
              value={faults.congestion}
              onChange={(value) => setFaults({ congestion: value })}
            />
          </div>
          {showBots ? (
            <Switch
              label="Simulated creators and solvers"
              description="They post and solve bounties every 7 to 20 seconds."
              checked={bots}
              onCheckedChange={(on) => {
                sim.setBotsEnabled(on);
                store.changed();
              }}
            />
          ) : null}
        </div>
      </details>
    </section>
  );
}
