/**
 * `EmptyState` and `ErrorState` (spec 8: failures in plain words with one next
 * step). A page that outlived a deploy fails to fetch a module in each
 * browser's own words; that, and only that, gets "A newer version is out"
 * with a reload; anything else gets its plain sentence and "Try again".
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChainError } from "../../src/chain/errors.ts";
import { ErrorState } from "../../src/features/bounty/ErrorState.tsx";
import { describeError, isStaleBuildError } from "../../src/features/bounty/errors.ts";
import { EmptyState } from "../../src/ui/EmptyState.tsx";

const STALE_MESSAGES = {
  chrome: "Failed to fetch dynamically imported module: https://app.example/assets/route-abc123.js",
  firefox: "error loading dynamically imported module: https://app.example/assets/route-abc123.js",
  safari: "Importing a module script failed.",
};

let reload: ReturnType<typeof vi.fn>;
beforeEach(() => {
  reload = vi.fn();
  Object.defineProperty(window.location, "reload", { configurable: true, value: reload });
});
afterEach(() => cleanup());

describe("isStaleBuildError", () => {
  it.each(Object.entries(STALE_MESSAGES))("is true for the %s message", (_, message) => {
    expect(isStaleBuildError(new Error(message))).toBe(true);
    expect(isStaleBuildError(new TypeError(message))).toBe(true);
  });

  it("is false for a plain network failure, another message, a message that only contains the words, and a non-Error", () => {
    expect(isStaleBuildError(new TypeError("Failed to fetch"))).toBe(false);
    expect(isStaleBuildError(new Error("boom"))).toBe(false);
    expect(
      isStaleBuildError(new Error("Wrapped: Failed to fetch dynamically imported module: x")),
    ).toBe(false);
    expect(isStaleBuildError(STALE_MESSAGES.chrome)).toBe(false);
    expect(isStaleBuildError(null)).toBe(false);
  });
});

describe("ErrorState: a stale build", () => {
  it.each(Object.entries(STALE_MESSAGES))(
    "%s: says a newer version is out and offers a reload, not a retry",
    (_, message) => {
      const onRetry = vi.fn();
      render(<ErrorState error={new Error(message)} onRetry={onRetry} />);
      expect(screen.getByRole("alert").getAttribute("aria-label")).toBe("A newer version is out");
      expect(screen.getByRole("heading", { name: "A newer version is out" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: /Try again/ })).toBeNull();
      // The raw message and error name are not shown to the person.
      expect(document.body.textContent).not.toContain("dynamically imported");
      fireEvent.click(screen.getByRole("button", { name: "Reload the page" }));
      expect(reload).toHaveBeenCalledTimes(1);
      expect(onRetry).not.toHaveBeenCalled();
    },
  );
});

describe("ErrorState: any other error", () => {
  it("shows the plain sentence and its name, and Try again calls onRetry once", () => {
    const onRetry = vi.fn();
    render(<ErrorState error={new Error("socket closed")} onRetry={onRetry} />);
    expect(screen.getByRole("heading", { name: "This could not be loaded" })).toBeTruthy();
    expect(document.body.textContent).toContain("Something went wrong: socket closed");
    expect(document.querySelector("code")?.textContent).toBe("Error");
    expect(screen.queryByRole("button", { name: "Reload the page" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Try again/ }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
  });

  it("a program error is told in the words of the table, with the error's name", () => {
    const error = new ChainError({
      kind: "precheck",
      error: "CommitClosed",
      instruction: "commit",
      checkId: "open",
    });
    render(<ErrorState error={error} onRetry={() => {}} title="The bounty could not be read" />);
    expect(screen.getByRole("heading", { name: "The bounty could not be read" })).toBeTruthy();
    // A screen's own read never says that nothing was sent (spec 8 "Refreshing").
    expect(document.body.textContent).toContain("Commits for this bounty have closed.");
    expect(document.body.textContent).not.toMatch(/nothing was sent/i);
    expect(document.querySelector("code")?.textContent).toBe("CommitClosed");
    expect(screen.getByRole("button", { name: /Try again/ })).toBeTruthy();
  });

  it("names the failing list in its data attribute", () => {
    render(<ErrorState error={new Error("x")} onRetry={() => {}} name="open-bounties" />);
    expect(document.querySelector('[data-empty="open-bounties-error"]')).not.toBeNull();
  });

  it("describeError and ErrorState agree on the sentence", () => {
    const error = new Error("agreement");
    render(<ErrorState error={error} onRetry={() => {}} />);
    expect(document.body.textContent).toContain(describeError(error).summary);
  });
});

describe("EmptyState", () => {
  it("shows the title, the reason and the actions, and is a status unless told it is an alert", () => {
    render(
      <EmptyState
        name="list"
        title="Nothing here yet"
        actions={<button type="button">Create one</button>}
      >
        <p>Bounties you create appear here.</p>
      </EmptyState>,
    );
    const section = screen.getByRole("status");
    expect(section.getAttribute("aria-label")).toBe("Nothing here yet");
    expect(section.getAttribute("data-empty")).toBe("list");
    expect(section.getAttribute("data-tone")).toBe("quiet");
    expect(screen.getByRole("heading", { name: "Nothing here yet" })).toBeTruthy();
    expect(screen.getByText("Bounties you create appear here.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create one" })).toBeTruthy();
  });

  it("a danger tone with role alert is announced as an alert", () => {
    render(<EmptyState title="Failed" tone="danger" role="alert" figure="fault" />);
    const alert = screen.getByRole("alert");
    expect(alert.getAttribute("data-tone")).toBe("danger");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("leaves out the reason and the actions when none are given", () => {
    const { container } = render(<EmptyState title="Empty" />);
    expect(container.querySelectorAll("button")).toHaveLength(0);
    expect(container.querySelectorAll("h2")).toHaveLength(1);
    expect(container.querySelector(".measure")).toBeNull();
  });
});
