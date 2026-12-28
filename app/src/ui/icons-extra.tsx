import { Icon, type IconProps } from "./icons.tsx";

/** Two bars: pause. */
export function IconPause(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M9 6.5v11M15 6.5v11" />
    </Icon>
  );
}

/** A bar and a triangle pointing at it: back to the start. */
export function IconSkipBack(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M6.5 6v12" />
      <path d="M17.5 6.25v11.5L9 12l8.5-5.75Z" />
    </Icon>
  );
}

/** A triangle: play or resume. */
export function IconPlay(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M8 6.25v11.5L17.5 12 8 6.25Z" />
    </Icon>
  );
}

/** A clock with an arrow: move time forward. */
export function IconClockForward(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M19.5 12A7.5 7.5 0 1 1 17 6.4" />
      <path d="M17.5 3.5V7H14M12 8v4l2.5 1.5" />
    </Icon>
  );
}

/** A cross: a failed check. */
export function IconX(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="m7 7 10 10M17 7 7 17" />
    </Icon>
  );
}

/** A dash: a check that does not apply. */
export function IconDash(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M7 12h10" />
    </Icon>
  );
}

/** A dashed ring: a check the simulation does not evaluate. */
export function IconDashedRing(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="12" cy="12" r="7" strokeDasharray="2.5 2.75" />
    </Icon>
  );
}

/** A circular arrow: replay. */
export function IconReplay(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3" />
      <path d="M4.5 4v4h4" />
    </Icon>
  );
}

/** An arrow from left to right with a tail: a movement of money. */
export function IconFlowArrow(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 12h15M14.5 7.5 19 12l-4.5 4.5" />
    </Icon>
  );
}

/** A flask: the Proof lab. */
export function IconLab(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M9.5 3.5h5M10.25 3.5v5.25L5.6 17.2a2.2 2.2 0 0 0 1.95 3.3h8.9a2.2 2.2 0 0 0 1.95-3.3l-4.65-8.45V3.5" />
      <path d="M7.4 14h9.2" />
    </Icon>
  );
}
