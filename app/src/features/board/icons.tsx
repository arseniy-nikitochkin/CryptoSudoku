import { Icon, type IconProps } from "../../ui/icons.tsx";

/** An arrow curving back: undo. */
export function IconUndo(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M8.5 13.5 4 9l4.5-4.5" />
      <path d="M4 9h10a5.5 5.5 0 0 1 0 11h-3" />
    </Icon>
  );
}

/** An arrow curving forward: redo. */
export function IconRedo(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M15.5 13.5 20 9l-4.5-4.5" />
      <path d="M20 9H10a5.5 5.5 0 0 0 0 11h3" />
    </Icon>
  );
}

/** A clipboard: paste. */
export function IconClipboard(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M8.75 5.25h-1.5a2 2 0 0 0-2 2v11.5a2 2 0 0 0 2 2h9.5a2 2 0 0 0 2-2V7.25a2 2 0 0 0-2-2h-1.5" />
      <rect x="8.75" y="3.25" width="6.5" height="4" rx="1.25" />
    </Icon>
  );
}

/** A delete key: erase a cell. */
export function IconErase(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M9.25 5.75h9.5a1.75 1.75 0 0 1 1.75 1.75v9a1.75 1.75 0 0 1-1.75 1.75h-9.5L3.5 12l5.75-6.25Z" />
      <path d="m12.25 9.5 5 5M17.25 9.5l-5 5" />
    </Icon>
  );
}

/** A pencil: notes. */
export function IconPencil(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M15.25 4.75a2.12 2.12 0 0 1 3 3L8.5 17.5l-4 1 1-4 9.75-9.75Z" />
      <path d="m13.5 6.5 3 3" />
    </Icon>
  );
}

/** A keyboard: shortcuts. */
export function IconKeyboard(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="2.75" y="6" width="18.5" height="12" rx="2" />
      <path
        d="M6.5 9.75h.01M9.5 9.75h.01M12.5 9.75h.01M15.5 9.75h.01M7.5 14.25h9"
        strokeWidth={1.75}
      />
    </Icon>
  );
}

/** A board with filled cells: auto-fill. */
export function IconFill(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="3.75" y="3.75" width="16.5" height="16.5" rx="2" />
      <path d="M9.25 3.75v16.5M14.75 3.75v16.5M3.75 9.25h16.5M3.75 14.75h16.5" />
      <path d="M4.5 4.5h4v4h-4zM10 10h4v4h-4z" fill="currentColor" stroke="none" />
    </Icon>
  );
}

/** An eye: show the solution. */
export function IconEye(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2.75 12s3.25-6.25 9.25-6.25S21.25 12 21.25 12 18 18.25 12 18.25 2.75 12 2.75 12Z" />
      <circle cx="12" cy="12" r="2.75" />
    </Icon>
  );
}

/** A struck-through eye: hide the solution. */
export function IconEyeOff(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M9.9 6.05A9.2 9.2 0 0 1 12 5.75C18 5.75 21.25 12 21.25 12a15.5 15.5 0 0 1-2.6 3.35M6.6 7.6A15.4 15.4 0 0 0 2.75 12S6 18.25 12 18.25a9 9 0 0 0 4.4-1.1" />
      <path d="M10.05 10.05a2.75 2.75 0 0 0 3.9 3.9M4 4l16 16" />
    </Icon>
  );
}
