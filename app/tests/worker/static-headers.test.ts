/**
 * The headers of the static files (spec 8 "Worker", threat row 29): public/_headers
 * is read by Workers Static Assets. Files under /assets/ include the engine's Web
 * Worker script, which takes its content security policy from its own response:
 * it may load scripts from the app itself and connect nowhere. Every file gets
 * the plain security headers of `/*`. The test reads the file itself, so a
 * deleted or loosened policy line fails it.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const FILE = join(dirname(fileURLToPath(import.meta.url)), "../../public/_headers");

type Blocks = Map<string, Map<string, string[]>>;

/** `_headers` syntax: an unindented path line, then indented `Name: value` lines; `#` starts a comment. */
function parse(source: string): Blocks {
  const blocks: Blocks = new Map();
  let current: Map<string, string[]> | null = null;
  for (const raw of source.split("\n")) {
    if (raw.trim() === "" || raw.trimStart().startsWith("#")) continue;
    if (!/^\s/.test(raw)) {
      current = blocks.get(raw.trim()) ?? new Map();
      blocks.set(raw.trim(), current);
      continue;
    }
    if (current === null) throw new Error(`a header line before any path: ${raw}`);
    const at = raw.indexOf(":");
    if (at < 0) throw new Error(`not a header line: ${raw}`);
    const name = raw.slice(0, at).trim().toLowerCase();
    const list = current.get(name) ?? [];
    list.push(raw.slice(at + 1).trim());
    current.set(name, list);
  }
  return blocks;
}

function block(path: string): Map<string, string[]> {
  const found = parse(readFileSync(FILE, "utf8")).get(path);
  if (!found) throw new Error(`public/_headers has no block for ${path}`);
  return found;
}

function directives(policy: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const part of policy.split(";")) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name) map.set(name.toLowerCase(), values);
  }
  return map;
}

describe("/assets/*: the policy of the engine's Web Worker script", () => {
  const policyLines = () => block("/assets/*").get("content-security-policy") ?? [];
  const policy = () => {
    const lines = policyLines();
    expect(lines, "exactly one Content-Security-Policy line in the /assets/* block").toHaveLength(
      1,
    );
    return directives(lines[0] as string);
  };

  it("has a policy at all", () => {
    expect(policyLines().length).toBeGreaterThan(0);
  });

  it("allows no connection anywhere", () => {
    const d = policy();
    expect(d.get("connect-src")).toEqual(["'none'"]);
    // What connect-src does not name falls back to default-src: that must be closed too.
    expect(d.get("default-src")).toEqual(["'none'"]);
  });

  it("allows scripts only from the app itself", () => {
    expect(policy().get("script-src")).toEqual(["'self'"]);
  });

  it("names no host, wildcard, scheme or unsafe keyword in any directive", () => {
    for (const [name, values] of policy()) {
      for (const value of values) {
        expect(["'none'", "'self'"], `${name} ${value}`).toContain(value);
      }
    }
  });

  it("opens no other way to load or send: no other source directive widens it", () => {
    const d = policy();
    for (const name of ["worker-src", "child-src", "frame-src", "img-src", "object-src"]) {
      const values = d.get(name);
      if (values !== undefined) expect(values, name).toEqual(["'none'"]);
    }
  });
});

describe("/*: the plain security headers of every static file", () => {
  const all = () => block("/*");
  it("X-Content-Type-Options: nosniff", () => {
    expect(all().get("x-content-type-options")).toEqual(["nosniff"]);
  });
  it("Referrer-Policy: strict-origin-when-cross-origin", () => {
    expect(all().get("referrer-policy")).toEqual(["strict-origin-when-cross-origin"]);
  });
  it("Cross-Origin-Resource-Policy: same-origin", () => {
    expect(all().get("cross-origin-resource-policy")).toEqual(["same-origin"]);
  });
});
