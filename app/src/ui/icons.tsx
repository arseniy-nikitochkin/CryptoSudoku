import type { ReactNode, SVGProps } from "react";

/** Props shared by every icon. Icons are decorative unless given a `title`. */
export type IconProps = Omit<SVGProps<SVGSVGElement>, "children"> & {
  /** Rendered width and height in px. */
  size?: number;
  /** Accessible name. Without it the icon is hidden from assistive technology. */
  title?: string;
};

/** Base for the icon set: a 24-unit grid, 1.5 stroke, round joins, current colour. */
export function Icon({
  size = 18,
  title,
  children,
  strokeWidth = 1.5,
  ...rest
}: IconProps & { children: ReactNode }) {
  return (
    // Decorative by default (aria-hidden); with a title it is an image named by <title>.
    // biome-ignore lint/a11y/noSvgWithoutTitle: the title is conditional on purpose
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={title ? undefined : true}
      role={title ? "img" : undefined}
      focusable="false"
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      {children}
    </svg>
  );
}

/** A 3x3 grid: the board, "Solve". */
export function IconGrid(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3.75" y="3.75" width="16.5" height="16.5" rx="2" />
      <path d="M9.25 3.75v16.5M14.75 3.75v16.5M3.75 9.25h16.5M3.75 14.75h16.5" />
    </Icon>
  );
}

/** A plus: "Create". */
export function IconPlus(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M12 5v14M5 12h14" />
    </Icon>
  );
}

/** A person: the dashboard. */
export function IconUser(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="8.5" r="3.75" />
      <path d="M4.75 20c.9-3.4 3.8-5.5 7.25-5.5s6.35 2.1 7.25 5.5" />
    </Icon>
  );
}

/** Three connected steps: "How it works", flows and pipelines. */
export function IconFlow(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="5.5" cy="12" r="2" />
      <circle cx="12" cy="12" r="2" />
      <circle cx="18.5" cy="12" r="2" />
      <path d="M7.5 12h2.5M14 12h2.5" />
    </Icon>
  );
}

/** Arrow pointing right. */
export function IconArrowRight(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M5 12h14M13 6l6 6-6 6" />
    </Icon>
  );
}

/** Arrow pointing up and right: an outbound link. */
export function IconArrowUpRight(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M7 17 17 7M8.5 7H17v8.5" />
    </Icon>
  );
}

/** A check mark. */
export function IconCheck(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m5 12.5 4.5 4.5L19 7.5" />
    </Icon>
  );
}

/** Two overlapping sheets: copy. */
export function IconCopy(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="8.75" y="8.75" width="11.5" height="11.5" rx="2" />
      <path d="M15.25 8.75V5.75a2 2 0 0 0-2-2h-7.5a2 2 0 0 0-2 2v7.5a2 2 0 0 0 2 2h3" />
    </Icon>
  );
}

/** A cross: close or dismiss. */
export function IconClose(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M6 6l12 12M18 6 6 18" />
    </Icon>
  );
}

/** Chevron pointing down. */
export function IconChevronDown(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m6 9.5 6 6 6-6" />
    </Icon>
  );
}

/** Chevron pointing right. */
export function IconChevronRight(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m9.5 6 6 6-6 6" />
    </Icon>
  );
}

/** Chevron pointing left. */
export function IconChevronLeft(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m14.5 6-6 6 6 6" />
    </Icon>
  );
}

/** The sun: light theme. */
export function IconSun(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="3.75" />
      <path d="M12 2.75v1.5M12 19.75v1.5M2.75 12h1.5M19.75 12h1.5M5.46 5.46l1.06 1.06M17.48 17.48l1.06 1.06M5.46 18.54l1.06-1.06M17.48 6.52l1.06-1.06" />
    </Icon>
  );
}

/** A crescent: dark theme. */
export function IconMoon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M19.5 14.6A7.75 7.75 0 0 1 9.4 4.5a7.75 7.75 0 1 0 10.1 10.1Z" />
    </Icon>
  );
}

/** A half-filled circle: theme follows the system. */
export function IconContrast(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="8.25" />
      <path d="M12 3.75v16.5a8.25 8.25 0 0 0 0-16.5Z" fill="currentColor" stroke="none" />
    </Icon>
  );
}

/** A wallet. */
export function IconWallet(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 7.25A2.25 2.25 0 0 1 6.25 5h10.5a1.5 1.5 0 0 1 1.5 1.5V8" />
      <rect x="4" y="8" width="16" height="11" rx="2" />
      <path d="M16 13.5h.01" strokeWidth={2.25} />
    </Icon>
  );
}

/** A pulse line: activity and the narrator. */
export function IconActivity(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3 12h4l2.5-6 5 12 2.5-6h4" />
    </Icon>
  );
}

/** Three lines: a menu. */
export function IconMenu(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 7h16M4 12h16M4 17h10" />
    </Icon>
  );
}

/** A padlock: a sealed commitment. */
export function IconLock(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="5" y="10.5" width="14" height="9.75" rx="2" />
      <path d="M8.25 10.5V8a3.75 3.75 0 0 1 7.5 0v2.5" />
    </Icon>
  );
}

/** A clock: deadlines and time left. */
export function IconClock(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="8.25" />
      <path d="M12 7.5V12l3 2" />
    </Icon>
  );
}

/** A hash sign: hashes and commitments. */
export function IconHash(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M9.5 4 7.5 20M16.5 4l-2 16M4.5 9h15M4 15h15" />
    </Icon>
  );
}

/** Stacked layers: chunks of an upload. */
export function IconLayers(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m12 4 8.25 4.25L12 12.5 3.75 8.25 12 4Z" />
      <path d="m3.75 12.25 8.25 4.25 8.25-4.25M3.75 16.25 12 20.5l8.25-4.25" />
    </Icon>
  );
}

/** A shield: a proof. */
export function IconShield(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M12 3.5 5 6.25v5.5c0 4.1 2.9 7.35 7 8.75 4.1-1.4 7-4.65 7-8.75v-5.5L12 3.5Z" />
      <path d="m9 12 2 2 4-4.25" />
    </Icon>
  );
}

/** An "i" in a circle: information. */
export function IconInfo(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="8.25" />
      <path d="M12 11v5.25M12 7.75h.01" />
    </Icon>
  );
}

/** A triangle with an exclamation mark: a warning. */
export function IconAlert(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M10.3 4.6 3.4 16.75A2 2 0 0 0 5.1 19.75h13.8a2 2 0 0 0 1.7-3L13.7 4.6a1.95 1.95 0 0 0-3.4 0Z" />
      <path d="M12 9.5v3.75M12 16.25h.01" />
    </Icon>
  );
}

/** A panel docked at the right edge: the activity dock. */
export function IconPanelRight(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3.75" y="4.75" width="16.5" height="14.5" rx="2" />
      <path d="M14.75 4.75v14.5" />
    </Icon>
  );
}

/** Two crossing arrows: generate or shuffle. */
export function IconShuffle(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 7h3.5c2 0 3.2 1 4.25 2.75l.5.85C13.3 12.4 14.5 13.5 16.5 13.5H20M17 10.5l3 3-3 3" />
      <path d="M4 17h3.5c1.1 0 1.95-.3 2.65-.85M13.85 7.85C14.55 7.3 15.4 7 16.5 7H20M17 4l3 3-3 3" />
    </Icon>
  );
}
