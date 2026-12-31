/**
 * The Worker's security rules (spec 8, threat model row 29): a content
 * security policy with a per-response nonce, the other security headers, the
 * request middleware that refuses server functions, and the absence of server
 * functions and API routes in the source.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RPC_ORIGINS } from "../../src/config.ts";
import {
  contentSecurityPolicy,
  createNonce,
  PERMISSIONS_POLICY,
  pageSecurityHeaders,
} from "../../src/lib/security.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const RPC = ["https://rpc.example.com", "wss://rpc.example.com"];

function directives(csp: string): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const part of csp.split(";")) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name) map.set(name, values);
  }
  return map;
}

describe("content security policy", () => {
  const nonce = "abc123NONCE==";
  const prod = directives(contentSecurityPolicy({ nonce, connect: RPC }));

  it("allows scripts from the app's origin and with the nonce only", () => {
    expect(prod.get("script-src")).toEqual(["'self'", `'nonce-${nonce}'`]);
  });

  it("allows no WebAssembly on a page, in production or in dev: 'wasm-unsafe-eval' is in no directive (spec 8 Proof mode)", () => {
    for (const dev of [false, true]) {
      const policy = contentSecurityPolicy({ nonce, connect: RPC, dev });
      expect(policy).not.toMatch(/wasm-unsafe-eval/);
      expect(policy).not.toMatch(/unsafe-eval/);
    }
    const pageHeaders = pageSecurityHeaders({ nonce, connect: RPC });
    expect(JSON.stringify(pageHeaders)).not.toMatch(/wasm/i);
  });

  it("never allows unsafe-inline or unsafe-eval for scripts, in production or in dev", () => {
    for (const dev of [false, true]) {
      const d = directives(contentSecurityPolicy({ nonce, connect: RPC, dev }));
      const script = d.get("script-src") ?? [];
      expect(script).not.toContain("'unsafe-inline'");
      expect(script).not.toContain("'unsafe-eval'");
      expect(script.some((v) => v.startsWith("'nonce-"))).toBe(true);
      expect(script.some((v) => v === "*" || v.startsWith("http"))).toBe(false);
    }
  });

  it("allows no inline styles in production: styles need the nonce", () => {
    const style = prod.get("style-src") ?? [];
    expect(style).not.toContain("'unsafe-inline'");
    expect(style).toEqual(["'self'", `'nonce-${nonce}'`]);
  });

  it("only the dev server relaxes styles, and the policy says so", () => {
    const dev = directives(contentSecurityPolicy({ nonce, connect: RPC, dev: true }));
    expect(dev.get("style-src")).toContain("'unsafe-inline'");
  });

  it("forbids framing", () => {
    expect(prod.get("frame-ancestors")).toEqual(["'none'"]);
    expect(prod.get("frame-src")).toEqual(["'none'"]);
  });

  it("limits connections to the app's origin and the RPC endpoint in production", () => {
    expect(prod.get("connect-src")).toEqual(["'self'", ...RPC]);
    expect(prod.get("connect-src")).not.toContain("*");
    expect(
      prod
        .get("connect-src")
        ?.some((v) => v === "ws:" || v === "wss:" || v === "http:" || v === "https:"),
    ).toBe(false);
  });

  it("closes the other doors: default-src, objects, base, forms, workers, images, fonts", () => {
    expect(prod.get("default-src")).toEqual(["'self'"]);
    expect(prod.get("object-src")).toEqual(["'none'"]);
    expect(prod.get("base-uri")).toEqual(["'self'"]);
    expect(prod.get("form-action")).toEqual(["'self'"]);
    expect(prod.get("worker-src")).toEqual(["'self'"]);
    expect(prod.get("font-src")).toEqual(["'self'"]);
    expect(prod.get("img-src")).toEqual(["'self'", "data:"]);
  });

  it("has no wildcard source in any directive", () => {
    for (const [, values] of prod) expect(values).not.toContain("*");
  });

  it("the configured RPC origins are https and wss only (devnet by default)", () => {
    expect(RPC_ORIGINS.length).toBe(2);
    expect(RPC_ORIGINS[0]).toMatch(/^https:\/\//);
    expect(RPC_ORIGINS[1]).toMatch(/^wss:\/\//);
  });
});

describe("nonce", () => {
  it("is 16 random bytes in base64 and differs per response", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const n = createNonce();
      expect(n).toMatch(/^[A-Za-z0-9+/]{22}==$/);
      expect(atob(n)).toHaveLength(16);
      seen.add(n);
    }
    expect(seen.size).toBe(50);
  });
});

describe("the other security headers", () => {
  const headers = pageSecurityHeaders({ nonce: "n", connect: RPC });

  it("sets nosniff, a referrer policy, X-Frame-Options and an opener policy", () => {
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
    expect(headers["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(headers["X-Frame-Options"]).toBe("DENY");
    expect(headers["Cross-Origin-Opener-Policy"]).toBe("same-origin-allow-popups");
  });

  it("switches off the browser features the app never uses", () => {
    for (const feature of [
      "camera",
      "microphone",
      "geolocation",
      "usb",
      "serial",
      "payment",
      "bluetooth",
    ])
      expect(PERMISSIONS_POLICY).toContain(`${feature}=()`);
    expect(headers["Permissions-Policy"]).toBe(PERMISSIONS_POLICY);
  });

  it("includes the content security policy", () => {
    expect(headers["Content-Security-Policy"]).toBe(
      contentSecurityPolicy({ nonce: "n", connect: RPC }),
    );
  });

  it("static files get nosniff, a referrer policy and same-origin resource policy from public/_headers", () => {
    const text = readFileSync(join(HERE, "../../public/_headers"), "utf8");
    const all = text.split(/\n(?=\S)/).find((block) => block.startsWith("/*")) ?? "";
    expect(all).toContain("X-Content-Type-Options: nosniff");
    expect(all).toContain("Referrer-Policy: strict-origin-when-cross-origin");
    expect(all).toContain("Cross-Origin-Resource-Policy: same-origin");
  });
});

describe("request middleware (src/start.ts)", () => {
  afterEach(() => vi.unstubAllEnvs());

  type Server = (args: {
    next: (opts?: { context?: Record<string, unknown> }) => Promise<{ response: Response }>;
    handlerType: string;
  }) => Promise<{ response: Response } | Response>;

  async function middleware(): Promise<Server> {
    const { startInstance } = await import("../../src/start.ts");
    const options = (await startInstance.getOptions()) as unknown as {
      requestMiddleware: Array<{ options: { server: Server } }>;
    };
    expect(options.requestMiddleware).toHaveLength(1);
    return options.requestMiddleware[0]?.options.server as Server;
  }

  function nextOf(calls: Array<Record<string, unknown> | undefined>) {
    return async (opts?: { context?: Record<string, unknown> }) => {
      calls.push(opts?.context);
      return { response: new Response("<html></html>", { status: 200 }) };
    };
  }

  it("answers server-function requests with 404, an empty body and never calls the handler", async () => {
    const server = await middleware();
    const calls: Array<Record<string, unknown> | undefined> = [];
    const result = await server({ next: nextOf(calls), handlerType: "serverFn" });
    expect(result).toBeInstanceOf(Response);
    const response = result as Response;
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("");
    expect(calls).toEqual([]);
  });

  it("puts a fresh nonce in the request context and the same nonce in the response's CSP", async () => {
    vi.stubEnv("DEV", false);
    const server = await middleware();
    const seen: string[] = [];
    for (let i = 0; i < 3; i++) {
      const calls: Array<Record<string, unknown> | undefined> = [];
      const result = (await server({ next: nextOf(calls), handlerType: "router" })) as {
        response: Response;
      };
      const nonce = calls[0]?.cspNonce;
      expect(typeof nonce).toBe("string");
      const csp = result.response.headers.get("Content-Security-Policy") ?? "";
      const d = directives(csp);
      expect(d.get("script-src")).toEqual(["'self'", `'nonce-${nonce}'`]);
      expect(d.get("style-src")).toEqual(["'self'", `'nonce-${nonce}'`]);
      expect(d.get("frame-ancestors")).toEqual(["'none'"]);
      expect(d.get("connect-src")).toEqual(["'self'", ...RPC_ORIGINS]);
      seen.push(String(nonce));
    }
    expect(new Set(seen).size).toBe(3);
  });

  it("sets every security header on a rendered response", async () => {
    vi.stubEnv("DEV", false);
    const server = await middleware();
    const result = (await server({ next: nextOf([]), handlerType: "router" })) as {
      response: Response;
    };
    const h = result.response.headers;
    expect(h.get("X-Content-Type-Options")).toBe("nosniff");
    expect(h.get("X-Frame-Options")).toBe("DENY");
    expect(h.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(h.get("Permissions-Policy")).toBe(PERMISSIONS_POLICY);
    expect(h.get("Cross-Origin-Opener-Policy")).toBe("same-origin-allow-popups");
    expect(h.get("Content-Security-Policy")).not.toContain("unsafe-inline");
    expect(h.get("Content-Security-Policy")).not.toContain("unsafe-eval");
  });
});

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(path);
  }
  return out;
}

describe("the Worker serves pages and files only (spec 8)", () => {
  const src = join(HERE, "../../src");
  const routes = walk(join(src, "routes"));

  it("scans the route files", () => {
    expect(routes.length).toBeGreaterThanOrEqual(6);
  });

  it("no route file uses createServerFn, a server route, or an API handler", () => {
    const offenders: string[] = [];
    for (const file of routes) {
      const text = readFileSync(file, "utf8");
      if (
        /\bcreateServerFn\b|\bcreateServerOnlyFn\b|\bcreateAPIFileRoute\b|\bcreateServerRoute\b|\bserver\s*:\s*\{|\bhandlers\s*:/.test(
          text,
        )
      )
        offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });

  it("no source file uses createServerFn", () => {
    const offenders = walk(src)
      .filter((f) => !f.endsWith("routeTree.gen.ts"))
      .filter((f) => /\bcreateServerFn\b/.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });

  it("the generated route tree declares no server routes", () => {
    const text = readFileSync(join(src, "routeTree.gen.ts"), "utf8");
    expect(text).not.toMatch(/createServerFileRoute|ServerRoute|createAPIFileRoute/);
    // Every route is a page: no /api path.
    expect(text).not.toMatch(/['"`]\/api[/'"`]/);
  });

  it("server-rendered markup has no style attribute and no raw HTML injection", () => {
    const offenders: string[] = [];
    for (const file of walk(src)) {
      const text = readFileSync(file, "utf8");
      if (/\bstyle=\{|\bstyle="|dangerouslySetInnerHTML/.test(text)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });

  it("the Worker holds no secret or binding in its configuration", () => {
    const text = readFileSync(join(HERE, "../../wrangler.jsonc"), "utf8");
    expect(text).not.toMatch(
      /"vars"|"kv_namespaces"|"d1_databases"|"r2_buckets"|"durable_objects"|"secrets"|"services"/,
    );
  });
});
