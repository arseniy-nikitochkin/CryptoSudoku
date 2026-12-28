import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { cn } from "../lib/cn.ts";
import { IconButton } from "../ui/IconButton.tsx";
import { IconActivity, IconFlow, IconGrid, IconMenu, IconPlus, IconUser } from "../ui/icons.tsx";
import { IconLab } from "../ui/icons-extra.tsx";
import { useActivityDock } from "./activityDock.ts";
import { MobileMenu } from "./MobileMenu.tsx";
import { NetworkSwitch } from "./NetworkSwitch.tsx";
import { type MainNavItem, mainNav } from "./nav.ts";
import { ThemeSwitch } from "./ThemeSwitch.tsx";
import { WalletButton } from "./WalletButton.tsx";
import { Wordmark } from "./Wordmark.tsx";

/** The icon for a navigation entry. */
export function NavIcon({ icon, size = 20 }: { icon: MainNavItem["icon"]; size?: number }) {
  switch (icon) {
    case "grid":
      return <IconGrid size={size} />;
    case "plus":
      return <IconPlus size={size} />;
    case "user":
      return <IconUser size={size} />;
    case "flow":
      return <IconFlow size={size} />;
    case "lab":
      return <IconLab size={size} />;
  }
}

/**
 * The sticky header: wordmark, main navigation, network switch, theme and
 * wallet. What it shows follows its own width, not the window's, because the
 * open activity dock narrows it: from 67rem everything; from 54rem, on a
 * window of 1024 px or more, the navigation, theme and wallet, and the menu
 * sheet for the network switch; otherwise the wordmark, the network switch
 * where it fits, and the menu, with the tab bar under 1024 px.
 */
export function Header() {
  const [menuOpen, setMenuOpen] = useState(false);
  const dock = useActivityDock();
  return (
    <header className="@container/header sticky top-0 z-30 border-line border-b bg-canvas">
      <div className="flex h-(--header-h) items-center gap-8 px-5 sm:px-8 lg:px-10">
        <Wordmark />
        <nav aria-label="Main" className="hidden h-full lg:@[54rem]/header:block">
          <ul className="flex h-full items-stretch gap-1">
            {mainNav.map((item) => (
              <li key={item.to} className="flex">
                <Link
                  to={item.to}
                  className={cn(
                    "relative inline-flex items-center whitespace-nowrap px-3 text-ink-muted text-sm transition-quiet hover:text-ink",
                    "after:absolute after:inset-x-3 after:bottom-[-1px] after:h-px after:origin-left after:scale-x-0 after:bg-ink after:transition-transform after:duration-(--dur-gentle) after:ease-out",
                    "data-[status=active]:text-ink data-[status=active]:after:scale-x-100",
                  )}
                >
                  {item.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <NetworkSwitch className="hidden @3xl/header:grid lg:@[54rem]/header:hidden @[67rem]/header:grid" />
          <span className="mx-1 hidden h-5 w-px bg-line @[67rem]/header:block" aria-hidden="true" />
          <span className="hidden lg:@[54rem]/header:inline-flex">
            <ThemeSwitch />
          </span>
          <span className="hidden @[36rem]/header:inline-flex">
            <WalletButton />
          </span>
          <span className="lg:hidden">
            <IconButton
              label={dock.state === "open" ? "Hide activity" : "Show activity"}
              tooltip={false}
              aria-expanded={dock.state === "open"}
              icon={<IconActivity />}
              onClick={dock.toggle}
            />
          </span>
          <span className="@[67rem]/header:hidden">
            <IconButton
              label="Menu"
              tooltip={false}
              aria-haspopup="dialog"
              aria-expanded={menuOpen}
              icon={<IconMenu />}
              onClick={() => setMenuOpen(true)}
            />
          </span>
        </div>
      </div>
      <MobileMenu open={menuOpen} onOpenChange={setMenuOpen} />
    </header>
  );
}
