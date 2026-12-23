import { Link } from "@tanstack/react-router";
import { NavIcon } from "./Header.tsx";
import { mainNav } from "./nav.ts";

/** Bottom navigation below 1024 px. Each target is at least 44 px tall. */
export function TabBar() {
  return (
    <nav
      aria-label="Main"
      className="safe-bottom fixed inset-x-0 bottom-0 z-30 border-line border-t bg-canvas lg:hidden"
    >
      <ul className="mx-auto grid h-(--tabbar-h) max-w-md grid-cols-4">
        {mainNav.map((item) => (
          <li key={item.to} className="flex">
            <Link
              to={item.to}
              className="group flex flex-1 flex-col items-center justify-center gap-1 text-[0.6875rem] text-ink-faint transition-quiet data-[status=active]:text-ink"
            >
              <span className="relative">
                <NavIcon icon={item.icon} size={21} />
                <span
                  aria-hidden="true"
                  className="-bottom-1.5 -translate-x-1/2 absolute left-1/2 size-1 scale-0 rounded-full bg-accent transition-transform duration-(--dur-gentle) ease-out group-data-[status=active]:scale-100"
                />
              </span>
              <span className="mt-1">{item.short}</span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
