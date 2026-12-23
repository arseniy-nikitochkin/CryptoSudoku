import { useHydrated } from "@tanstack/react-router";
import { type ThemePreference, useThemePreference } from "../lib/theme.ts";
import { IconButton } from "../ui/IconButton.tsx";
import { IconContrast, IconMoon, IconSun } from "../ui/icons.tsx";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";

const next: Record<ThemePreference, ThemePreference> = {
  system: "light",
  light: "dark",
  dark: "system",
};

const names: Record<ThemePreference, string> = {
  system: "System",
  light: "Light",
  dark: "Dark",
};

/**
 * One button that cycles the theme: system, light, dark. The icon follows the
 * `data-theme` attribute in CSS, so it is right before hydration too.
 */
export function ThemeSwitch() {
  const [preference, setPreference] = useThemePreference();
  const hydrated = useHydrated();
  const label = hydrated
    ? `Theme: ${names[preference]}. Switch to ${names[next[preference]].toLowerCase()}`
    : "Switch theme";
  return (
    <IconButton
      label={label}
      onClick={() => setPreference(next[preference])}
      icon={
        <>
          <IconContrast className="hidden [:root:not([data-theme])_&]:block" />
          <IconSun className="hidden [:root[data-theme=light]_&]:block" />
          <IconMoon className="hidden [:root[data-theme=dark]_&]:block" />
        </>
      }
    />
  );
}

/** The theme as three options, for the menu sheet. */
export function ThemeSegmented({ block = false }: { block?: boolean }) {
  const [preference, setPreference] = useThemePreference();
  return (
    <SegmentedControl<ThemePreference>
      aria-label="Theme"
      block={block}
      value={preference}
      onChange={setPreference}
      options={[
        { value: "system", label: "System", leading: <IconContrast size={15} /> },
        { value: "light", label: "Light", leading: <IconSun size={15} /> },
        { value: "dark", label: "Dark", leading: <IconMoon size={15} /> },
      ]}
    />
  );
}
