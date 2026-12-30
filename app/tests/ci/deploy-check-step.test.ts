/**
 * The deploy job's check step (spec 10): the head of the branch that contains the
 * head of `main` deploys; a commit that is not the head is skipped (exit 0); one that is the
 * head but behind `main` fails the step, because both branches deploy to one Worker and
 * the failure is how it is noticed; and a failed API call, or an answer that is no number, fails the step
 * and never writes `current=true`. The step's `run` script is read out of
 * .github/workflows/ci.yml by its indentation (the app has no YAML parser) and run
 * with `bash -e` against a stub `gh`.
 */

import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Each case starts two or three bash processes, which is slow on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

const WORKFLOW = join(dirname(fileURLToPath(import.meta.url)), "../../../.github/workflows/ci.yml");
const indentOf = (line: string) => line.length - line.trimStart().length;

/** The lines of the step that has `id: head`, found by indentation. */
function stepLines(): string[] {
  const lines = readFileSync(WORKFLOW, "utf8").split("\n");
  const idAt = lines.findIndex((l) => /^\s+id:\s*head\s*$/.test(l));
  if (idAt < 0) throw new Error("ci.yml has no step with `id: head`");
  // The step starts at the nearest `- ` line above with less indentation than its keys.
  const keyIndent = indentOf(lines[idAt] as string);
  let start = idAt;
  while (
    start >= 0 &&
    !(lines[start]?.trimStart().startsWith("- ") && indentOf(lines[start] as string) < keyIndent)
  )
    start--;
  if (start < 0) throw new Error("the step with `id: head` has no `- ` line above it");
  const stepIndent = indentOf(lines[start] as string);
  let end = start + 1;
  while (end < lines.length) {
    const line = lines[end] as string;
    if (line.trim() !== "" && indentOf(line) <= stepIndent) break;
    end++;
  }
  return lines.slice(start, end);
}

/** The `run: |` block of a step, dedented. */
function runScript(): string {
  const step = stepLines();
  const runAt = step.findIndex((l) => /^\s+run:\s*\|\s*$/.test(l));
  if (runAt < 0) throw new Error("the step with `id: head` has no `run: |` block");
  const runIndent = indentOf(step[runAt] as string);
  const body: string[] = [];
  for (const line of step.slice(runAt + 1)) {
    if (line.trim() !== "" && indentOf(line) <= runIndent) break;
    body.push(line);
  }
  const first = body.find((l) => l.trim() !== "");
  if (first === undefined) throw new Error("the `run: |` block of the step is empty");
  const indent = indentOf(first);
  return `${body.map((l) => l.slice(Math.min(indent, indentOf(l)))).join("\n")}\n`;
}

const STUB = `#!/bin/bash
echo "$*" >> "$STUB_LOG"
case "$2" in
  */git/ref/heads/*)
    if [ -n "$STUB_REF_FAIL" ]; then echo "gh: HTTP 500" >&2; exit 1; fi
    printf '%s\\n' "$STUB_REF_SHA" ;;
  */compare/*)
    if [ -n "$STUB_COMPARE_FAIL" ]; then echo "gh: HTTP 500" >&2; exit 1; fi
    printf '%s\\n' "$STUB_BEHIND" ;;
  *) echo "unexpected gh call: $*" >&2; exit 99 ;;
esac
`;

const SHA = "a".repeat(40);
const NEWER = "b".repeat(40);

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "deploy-check-"));
  mkdirSync(join(dir, "bin"));
  writeFileSync(join(dir, "bin", "gh"), STUB);
  chmodSync(join(dir, "bin", "gh"), 0o755);
  writeFileSync(join(dir, "step.sh"), runScript());
  for (const f of ["output", "summary", "calls"]) writeFileSync(join(dir, f), "");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

interface Stub {
  branch?: string;
  refSha?: string;
  refFail?: boolean;
  behind?: string;
  compareFail?: boolean;
}
function run(stub: Stub) {
  const result = spawnSync("bash", ["-e", join(dir, "step.sh")], {
    encoding: "utf8",
    env: {
      PATH: `${join(dir, "bin")}:/usr/bin:/bin`,
      GITHUB_REPOSITORY: "owner/repo",
      GITHUB_SHA: SHA,
      BRANCH: stub.branch ?? "web-app",
      GH_TOKEN: "stub",
      GITHUB_OUTPUT: join(dir, "output"),
      GITHUB_STEP_SUMMARY: join(dir, "summary"),
      STUB_LOG: join(dir, "calls"),
      STUB_REF_SHA: stub.refSha ?? SHA,
      STUB_REF_FAIL: stub.refFail ? "1" : "",
      STUB_BEHIND: stub.behind ?? "0",
      STUB_COMPARE_FAIL: stub.compareFail ? "1" : "",
    },
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    output: readFileSync(join(dir, "output"), "utf8"),
    summary: readFileSync(join(dir, "summary"), "utf8"),
    calls: readFileSync(join(dir, "calls"), "utf8").split("\n").filter(Boolean),
  };
}

describe("the step is found", () => {
  it("is the step the later steps read as `steps.head`, with a non-empty script that calls gh", () => {
    const script = runScript();
    expect(script).toMatch(/gh api/);
    expect(script).toMatch(/GITHUB_OUTPUT/);
  });

  it("the deploy and the summary run only when it wrote current=true", () => {
    const lines = readFileSync(WORKFLOW, "utf8").split("\n");
    for (const needle of ["Deploy to Cloudflare Workers", "- name: Summary"]) {
      const at = lines.findIndex((l) => l.includes(needle));
      expect(at, `a step called ${needle}`).toBeGreaterThan(-1);
      const ifLine = lines.slice(at, at + 4).find((l) => /^\s+if:/.test(l));
      expect(ifLine?.replace(/\s+/g, " ")).toBe(" if: steps.head.outputs.current == 'true'");
    }
  });
});

describe("the head of the branch that contains main", () => {
  it("deploys: current=true, once, with the compare against main for this commit", () => {
    const r = run({ behind: "0" });
    expect(r.status).toBe(0);
    expect(r.output.trim().split("\n")).toEqual(["current=true"]);
    expect(r.calls.some((c) => c.includes(`compare/main...${SHA}`))).toBe(true);
    expect(r.calls.some((c) => c.includes("git/ref/heads/web-app"))).toBe(true);
  });
});

describe("not the head of its branch", () => {
  it("is skipped: current=false, a notice naming the newer commit, no compare, exit 0", () => {
    const r = run({ refSha: NEWER, behind: "0" });
    expect(r.status).toBe(0);
    expect(r.output).toContain("current=false");
    expect(r.output).not.toContain("current=true");
    expect(r.stdout).toMatch(/::notice/);
    expect(r.stdout).toContain(NEWER);
    expect(r.summary).toMatch(/skipped/i);
    expect(r.calls.some((c) => c.includes("/compare/"))).toBe(false);
  });
});

describe("the head, but behind main", () => {
  it.each(["1", "3", "120"])(
    "%s commits behind: the step fails, with an error and a summary line, and never writes current=true",
    (behind) => {
      const r = run({ behind });
      expect(r.status).toBe(1);
      expect(r.output).not.toContain("current=true");
      expect(r.stdout).toMatch(/::error/);
      expect(r.stdout).toContain(behind);
      expect(r.stdout).toMatch(/main/);
      expect(r.summary).toMatch(/behind/i);
      expect(r.summary).toContain(behind);
    },
  );
});

describe("on main itself", () => {
  it("a compare that says behind, after the call that said this commit is the head (main moved in between): skipped with a notice, exit 0, current=false, no error", () => {
    const r = run({ branch: "main", behind: "2" });
    expect(r.status).toBe(0);
    expect(r.output.trim().split("\n")).toEqual(["current=false"]);
    expect(r.stdout).toMatch(/::notice/);
    expect(r.stdout).not.toMatch(/::error/);
    expect(r.stdout).toContain("main");
    expect(r.summary).toMatch(/skipped/i);
  });

  it("is the head and not behind: deploys", () => {
    const r = run({ branch: "main", behind: "0" });
    expect(r.status).toBe(0);
    expect(r.output.trim().split("\n")).toEqual(["current=true"]);
  });

  it("a failed compare call still fails the step and never writes current=true", () => {
    const r = run({ branch: "main", compareFail: true });
    expect(r.status).not.toBe(0);
    expect(r.output).not.toContain("current=true");
  });

  it.each(["", "abc", "null", "-1", "1.5"])(
    "an answer that is no number (%j) still fails the step on main, with an error, and never writes current=true",
    (behind) => {
      const r = run({ branch: "main", behind });
      expect(r.status).not.toBe(0);
      expect(r.output).not.toContain("current=true");
      expect(r.output).not.toContain("current=false");
      expect(r.stdout).toMatch(/::error/);
    },
  );
});

describe("another branch behind main", () => {
  it("still fails the run, with an error", () => {
    const r = run({ branch: "web-app", behind: "2" });
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/::error/);
    expect(r.output).not.toContain("current=true");
  });
});

describe("a failure of the check", () => {
  it("the call for the head of the branch fails: the step fails and never writes current=true", () => {
    const r = run({ refFail: true });
    expect(r.status).not.toBe(0);
    expect(r.output).not.toContain("current=true");
    expect(r.calls.some((c) => c.includes("/compare/"))).toBe(false);
  });

  it("the compare call fails: the step fails and never writes current=true", () => {
    const r = run({ compareFail: true });
    expect(r.status).not.toBe(0);
    expect(r.output).not.toContain("current=true");
  });

  it.each(["", "null", "abc", "-1", "1.5", "0x0", "1 2", "{}"])(
    "an answer that is no number (%j) fails the step and never writes current=true",
    (behind) => {
      const r = run({ behind });
      expect(r.status).not.toBe(0);
      expect(r.output).not.toContain("current=true");
      expect(r.stdout).toMatch(/::error/);
    },
  );
});
